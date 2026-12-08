-- Billing lifecycle on the G1.5 decider: two-way cache convergence, per-run
-- audit, and an overdue alert that a run can only pass when every customer
-- club's stored public_access agrees with the decider.
-- Design: plans/grace-by-clock-2026-12-03.md sections 7 and 10 (step 7).
-- Stacked on 20261203140000_grace_by_clock_decider.sql, which added
-- onzio_private.club_access_at and deferred this step to here. This migration
-- redefines onzio_private.run_billing_lifecycle once; signature, grants, the
-- empty search_path and the onzio wrapper are unchanged. No schema change:
-- onzio.audit_events has no operation constraint and a nullable club_id.
--
-- p_suspension_enabled is IGNORED (a dead parameter). It stays in the
-- signature so the onzio wrapper, the generated types and the cron caller are
-- unchanged, and the cron still passes LIFECYCLE_SUSPENSION_ENABLED, but
-- convergence runs whatever its value. Retiring the parameter and the env var
-- is a later, separate step that needs Christian's go.
--
-- What a run does, for each non-archived customer club (row-locked, by id):
-- 1. Day-7 and day-17 grace warnings: unchanged, idempotent per paid_through.
--    These are the ONLY thing p_now drives; it is still recorded in every
--    audit payload below.
-- 2. Asks onzio_private.club_access_at(club_id, now()), the real current
--    instant, never p_now: the stored public_access is a cache of the decider
--    as the site resolves it right now, so a caller's p_now (a test's future
--    instant, say) must not move it. In production the cron passes
--    p_now = now(), so behavior there is unchanged. The run does no grace
--    math of its own; the decider is the only place the rules live. The write
--    target comes only from club_access_at(club_id, now()):
--      open, basis clock_open        -> the decider's reason (grace or live)
--      open and paid (basis stored)  -> live (already cached, no write)
--      closed by clock or unresolved -> suspended
--    so the cron never writes 'suspended' for a club the decider has open.
-- 3. Convergence, both ways, only among the billing cache states live, grace
--    and suspended. A cache 'preview' is never written, and nothing is ever
--    written to 'preview'.
--    a. Close: decider public_site 'closed' with basis 'clock' or 'unresolved',
--       cache 'live'/'grace' -> public_access =
--       'suspended' and one 'billing_suspended' audit row (old_public_access,
--       new_public_access, grace_ends_at, basis, p_now). Counted in
--       suspensions (= converged). Basis 'hold' is never closed here.
--    b. Reopen: decider basis 'clock_open' (public_site 'open' over a stored
--       'suspended'), cache 'suspended' -> public_access
--       = the decider's reason if it is 'live' or 'grace', else 'grace', and
--       one 'billing_access_cache_reopened' audit row (old_public_access,
--       new_public_access, basis, p_now). Counted in reopened. clock_open is
--       a lapsed club still within paid_through, grace_ends_at or a valid
--       extension (reason 'grace'), or a non-lapsed club (reason 'live').
--    Operator holds: a held club has basis 'hold' (closed), so neither branch
--    matches it, so a held club's cache is left as it is. This function never
--    reads or writes onzio_private.club_operator_holds.
--    eligible = clubs that needed a write (a or b) or are unresolved. A second
--    run finds the cache already agreeing, converges nothing and writes no
--    second per-club row.
-- 4. Reconciliation: unchanged.
-- 5. Overdue clubs: only a club that is publicly reachable while it should be
--    closed, each with one reason:
--    'not converged': the cache, re-read after the write, still disagrees
--       with the decider among the billing states (still 'live'/'grace' after
--       a close, or still 'suspended' after a reopen).
--    'decider open past deadline': the decider says public_site 'open' for a
--       lapsed club (past_due, canceled, unpaid, incomplete_expired) that is
--       lifecycle 'active' and whose closes_at (greatest of paid_through,
--       grace_ends_at and the matching extensions' granted_until) is non-null
--       and before now(). That is a decider bug.
--    A club the decider has closed is never overdue, including an 'unresolved'
--    lapsed club with no deadline: its cache is closed as in 3a and it is only
--    counted in unresolved in the run audit row.
--    Any overdue club makes the cron return 500 and ping /fail.
-- 6. One 'billing_lifecycle_run' audit row per run (club_id null) with eligible,
--    suspended, converged (= suspended), reopened, unresolved, warnings,
--    divergences and p_now, plus jsonb arrays of club uuids: converged_club_ids,
--    reopened_club_ids and overdue_club_ids.
--
-- Cache only: the stored public_access is a cache of the decider, not a gate.
-- Convergence writes public_access (and updated_at) and nothing else. It never
-- writes or clears the operator hold (onzio_private.club_operator_holds); only
-- onzio_private.set_club_operator_hold, audited and service_role only, does.
--
-- Behavior narrowed versus the previous body: the old run suspended any
-- customer club with a past grace_ends_at and a latch other than 'suspended',
-- whatever its status (including 'preview' and non-lapsed statuses). Now only
-- what the decider closed by 'clock' or 'unresolved' is closed, which requires
-- a lapsed status and a 'live'/'grace' cache.

create or replace function onzio_private.run_billing_lifecycle(
  p_now timestamptz,
  -- Ignored: dead parameter, kept for signature compatibility (see header).
  p_suspension_enabled boolean,
  p_reconciliation_enabled boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  candidate record;
  warning_count integer := 0;
  suspension_count integer := 0;
  reopened_count integer := 0;
  divergence_count integer := 0;
  divergence_reason text;
  eligible_count integer := 0;
  unresolved_count integer := 0;
  overdue_clubs jsonb := '[]'::jsonb;
  converged_ids jsonb := '[]'::jsonb;
  reopened_ids jsonb := '[]'::jsonb;
  overdue_ids jsonb := '[]'::jsonb;
  decision_site text;
  decision_reason text;
  decision_basis text;
  target_access text;
  stored_after text;
  overdue_reason text;
  deadline_at timestamptz;
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;

  for candidate in
    select
      club.id as club_id,
      club.lifecycle,
      club.public_access,
      club.stripe_price_id,
      subscription.price_id,
      subscription.status,
      subscription.paid_through,
      subscription.grace_ends_at
    from onzio.clubs club
    left join onzio.club_subscriptions subscription
      on subscription.club_id = club.id
    where club.kind = 'customer'
      and club.lifecycle <> 'archived'
    order by club.id
    for update of club
  loop
    if candidate.status = 'past_due' and candidate.paid_through is not null then
      if p_now >= candidate.paid_through + interval '7 days'
        and not exists (
          select 1 from onzio.audit_events audit
          where audit.club_id = candidate.club_id
            and audit.operation = 'billing_grace_warning_day_7'
            and audit.payload ->> 'paid_through'
              = (to_jsonb(candidate.paid_through) #>> '{}')
        )
      then
        insert into onzio.audit_events (
          club_id, actor_type, operation, resource_type, resource_id, payload
        ) values (
          candidate.club_id, 'system', 'billing_grace_warning_day_7',
          'club_subscription', candidate.club_id::text,
          jsonb_build_object('day', 7, 'paid_through', candidate.paid_through)
        );
        warning_count := warning_count + 1;
      end if;

      if p_now >= candidate.paid_through + interval '17 days'
        and not exists (
          select 1 from onzio.audit_events audit
          where audit.club_id = candidate.club_id
            and audit.operation = 'billing_grace_warning_day_17'
            and audit.payload ->> 'paid_through'
              = (to_jsonb(candidate.paid_through) #>> '{}')
        )
      then
        insert into onzio.audit_events (
          club_id, actor_type, operation, resource_type, resource_id, payload
        ) values (
          candidate.club_id, 'system', 'billing_grace_warning_day_17',
          'club_subscription', candidate.club_id::text,
          jsonb_build_object('day', 17, 'paid_through', candidate.paid_through)
        );
        warning_count := warning_count + 1;
      end if;
    end if;

    -- The decider at the real now(), never p_now: the cache must match what
    -- the site resolves right now. p_now only drives the warnings above and
    -- is recorded in the audit payloads. Exactly one row per existing club.
    select access.public_site, access.reason, access.basis
    into decision_site, decision_reason, decision_basis
    from onzio_private.club_access_at(candidate.club_id, now()) access;

    overdue_reason := null;

    -- Neither write branch touches a club with an operator hold: the decider
    -- returns public_site 'closed' with basis 'hold' for it, which matches
    -- neither the close branch (basis clock/unresolved) nor the reopen branch
    -- (basis clock_open). This function never reads or writes operator holds.
    if decision_site = 'closed'
      and decision_basis in ('clock', 'unresolved')
      and candidate.public_access in ('live', 'grace')
    then
      -- 3a. Close the cache.
      eligible_count := eligible_count + 1;

      update onzio.clubs
      set public_access = 'suspended', updated_at = now()
      where id = candidate.club_id
        and public_access in ('live', 'grace');

      select club.public_access into stored_after
      from onzio.clubs club
      where club.id = candidate.club_id;

      if stored_after = 'suspended' then
        insert into onzio.audit_events (
          club_id, actor_type, operation, resource_type, resource_id, payload
        ) values (
          candidate.club_id, 'system', 'billing_suspended',
          'club', candidate.club_id::text,
          jsonb_build_object(
            'old_public_access', candidate.public_access,
            'new_public_access', 'suspended',
            'grace_ends_at', candidate.grace_ends_at,
            'basis', decision_basis,
            'p_now', p_now
          )
        );
        suspension_count := suspension_count + 1;
        converged_ids := converged_ids || to_jsonb(candidate.club_id);
      elsif stored_after in ('live', 'grace') then
        overdue_reason := 'not converged';
      end if;
    elsif decision_site = 'open'
      and decision_basis = 'clock_open'
      and candidate.public_access = 'suspended'
    then
      -- 3b. Reopen the cache to the decider's live/grace.
      eligible_count := eligible_count + 1;
      target_access := case
        when decision_reason in ('live', 'grace') then decision_reason
        else 'grace'
      end;

      update onzio.clubs
      set public_access = target_access, updated_at = now()
      where id = candidate.club_id
        and public_access = 'suspended';

      select club.public_access into stored_after
      from onzio.clubs club
      where club.id = candidate.club_id;

      if stored_after = target_access then
        insert into onzio.audit_events (
          club_id, actor_type, operation, resource_type, resource_id, payload
        ) values (
          candidate.club_id, 'system', 'billing_access_cache_reopened',
          'club', candidate.club_id::text,
          jsonb_build_object(
            'old_public_access', candidate.public_access,
            'new_public_access', target_access,
            'basis', decision_basis,
            'p_now', p_now
          )
        );
        reopened_count := reopened_count + 1;
        reopened_ids := reopened_ids || to_jsonb(candidate.club_id);
      elsif stored_after = 'suspended' then
        overdue_reason := 'not converged';
      end if;
    elsif decision_basis = 'unresolved' then
      -- Unresolved with a cache that needs no write (already 'suspended'):
      -- still eligible, because it is reported below on every run.
      eligible_count := eligible_count + 1;
    end if;

    if decision_basis = 'unresolved' then
      -- No deadline at all: counted in the run audit row on every run, but not
      -- overdue: the decider has the club closed, so it is not publicly reachable.
      unresolved_count := unresolved_count + 1;
    end if;

    -- Decider bug check: the decider says open for a lapsed, active club that is
    -- past its deadline (closes_at as the decider computes it), at the real now().
    if overdue_reason is null
      and decision_site = 'open'
      and candidate.lifecycle = 'active'
      and candidate.status in ('past_due', 'canceled', 'unpaid', 'incomplete_expired')
    then
      select greatest(
        candidate.paid_through,
        candidate.grace_ends_at,
        (
          select max(grace.granted_until)
          from onzio_private.club_grace_extensions grace
          where grace.club_id = candidate.club_id
            and grace.paid_through_at_grant is not distinct from candidate.paid_through
        )
      ) into deadline_at;

      if deadline_at is not null and now() > deadline_at then
        overdue_reason := 'decider open past deadline';
      end if;
    end if;

    if overdue_reason is not null then
      overdue_clubs := overdue_clubs || jsonb_build_array(
        jsonb_build_object(
          'club_id', candidate.club_id,
          'reason', overdue_reason
        )
      );
      overdue_ids := overdue_ids || to_jsonb(candidate.club_id);
    end if;

    if p_reconciliation_enabled and candidate.lifecycle = 'active' then
      divergence_reason := case
        when candidate.stripe_price_id is null then 'BILLING_INTENT_MISSING'
        when candidate.price_id is null then 'SUBSCRIPTION_MISSING'
        when candidate.stripe_price_id <> candidate.price_id then 'PRICE_MISMATCH'
        else null
      end;
      if divergence_reason is not null then
        divergence_count := divergence_count + 1;
        if not exists (
          select 1 from onzio.audit_events audit
          where audit.club_id = candidate.club_id
            and audit.operation = 'billing_reconciliation_divergence'
            and audit.payload ->> 'reason' = divergence_reason
            and audit.payload ->> 'intended_price_id'
              is not distinct from candidate.stripe_price_id
            and audit.payload ->> 'actual_price_id'
              is not distinct from candidate.price_id
        )
        then
          insert into onzio.audit_events (
            club_id, actor_type, operation, resource_type, resource_id, payload
          ) values (
            candidate.club_id, 'system', 'billing_reconciliation_divergence',
            'club_subscription', candidate.club_id::text,
            jsonb_build_object(
              'reason', divergence_reason,
              'intended_price_id', candidate.stripe_price_id,
              'actual_price_id', candidate.price_id
            )
          );
        end if;
      end if;
    end if;
  end loop;

  insert into onzio.audit_events (
    club_id, actor_type, operation, resource_type, resource_id, payload
  ) values (
    null, 'system', 'billing_lifecycle_run', 'billing_lifecycle', null,
    jsonb_build_object(
      'eligible', eligible_count,
      'suspended', suspension_count,
      'converged', suspension_count,
      'reopened', reopened_count,
      'unresolved', unresolved_count,
      'warnings', warning_count,
      'divergences', divergence_count,
      'p_now', p_now,
      'converged_club_ids', converged_ids,
      'reopened_club_ids', reopened_ids,
      'overdue_club_ids', overdue_ids
    )
  );

  return jsonb_build_object(
    'warnings', warning_count,
    'suspensions', suspension_count,
    'reopened', reopened_count,
    'divergences', divergence_count,
    'eligible', eligible_count,
    'overdue', overdue_clubs
  );
end;
$$;

revoke all on function onzio_private.run_billing_lifecycle(
  timestamptz, boolean, boolean
) from public, anon, authenticated;
grant execute on function onzio_private.run_billing_lifecycle(
  timestamptz, boolean, boolean
) to service_role;

-- The onzio.run_billing_lifecycle wrapper is unchanged: same signature, same
-- jsonb return, delegating to the private function above.

notify pgrst, 'reload schema';
