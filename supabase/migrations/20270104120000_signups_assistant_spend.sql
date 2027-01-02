-- SIGNUPS C2: what the Onzio assistant's AI may spend (docs/specs/onzio-assistant-chat.md).
--
-- WHAT IT DOES
--   1. onzio_private.assistant_ai_calls: one row per message sent to the AI. Before the call it holds the most the
--      call can cost. Once the real cost is known it is added next to that, once. It holds no words from staff.
--   2. begin_assistant_ai_call (service role): adds the row, or says why the AI must not be asked: this message is
--      already being worked on, or its highest cost could go over the club's or everyone's limit for the month.
--      One lock for all clubs, held only for this short call, so two messages can never both take the last of a limit.
--   3. settle_assistant_ai_call (service role): adds the real cost. A call that is never settled keeps its highest cost.
--
-- Months are UTC, as Anthropic's are. The month's total is added up from the rows each time, so there is no second
-- number that could drift. The limits themselves bound how many rows a month can have.
--
-- SAFE WHILE THE PREVIOUS BUILD IS LIVE: it only adds a table and functions that build does not know. Apply this
-- before deploying the matching build. Without it, that build's chat never asks the AI.
--
-- PURGE: onzio_private tables cascade with the club, and the purge counts them, so it does not change.
--
-- ROLLBACK (nothing runs automatically). Put the older build back first. That is enough: it ignores all of this.
-- To remove it, in one new migration: drop the onzio and then the onzio_private versions of begin_assistant_ai_call and
-- settle_assistant_ai_call, then onzio_private.assistant_ai_calls, then notify pgrst, 'reload schema'. This loses the
-- record of what was spent, and a chat that is then put back starts the month at zero.

-- The foreign key takes a short lock on onzio.clubs, which every request reads. Give up rather than queue behind live
-- traffic: a timeout rolls everything back.
do $$ begin perform pg_catalog.set_config('lock_timeout', '5s', true); end $$;

create table onzio_private.assistant_ai_calls (
  club_id uuid not null,
  id uuid not null default gen_random_uuid(),
  -- The browser's id for the message. The same message sent again after a failure is a new call.
  message_id uuid not null,
  actor_id uuid not null,
  -- The first day of the month it counts for.
  month date not null,
  -- Millionths of a US dollar.
  most_microusd bigint not null,
  cost_microusd bigint,
  created_at timestamptz not null,
  settled_at timestamptz,
  constraint assistant_ai_calls_pkey primary key (club_id, id),
  constraint assistant_ai_calls_club_id_fkey foreign key (club_id) references onzio.clubs(id) on delete cascade,
  constraint assistant_ai_calls_month_check check (extract(day from month) = 1),
  constraint assistant_ai_calls_most_microusd_check check (most_microusd > 0),
  constraint assistant_ai_calls_cost_microusd_check check (cost_microusd >= 0),
  constraint assistant_ai_calls_settled_check check ((cost_microusd is null) = (settled_at is null))
);
create index assistant_ai_calls_month_idx on onzio_private.assistant_ai_calls (month, club_id)
  include (most_microusd, cost_microusd);
create index assistant_ai_calls_club_id_message_id_idx on onzio_private.assistant_ai_calls (club_id, message_id);

comment on table onzio_private.assistant_ai_calls is
  'Onzio assistant: what each call to the AI can cost at most, and what it did cost. No words from staff.';

alter table onzio_private.assistant_ai_calls enable row level security;
revoke all on table onzio_private.assistant_ai_calls from public, anon, authenticated, service_role;

-- status: started (with call_id), in_progress, club_limit or total_limit. half: this call took the club or everyone
-- past half of the limit.
create function onzio_private.begin_assistant_ai_call(
  p_club_id uuid,
  p_message_id uuid,
  p_actor_id uuid,
  p_most_microusd bigint,
  p_club_limit_microusd bigint,
  p_total_limit_microusd bigint,
  p_give_up_after interval
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz;
  v_month date;
  v_club bigint;
  v_total bigint;
  v_id uuid;
begin
  if p_club_id is null or p_message_id is null or p_actor_id is null
     or coalesce(p_most_microusd, 0) <= 0 or p_club_limit_microusd is null or p_total_limit_microusd is null
     or p_give_up_after is null then
    raise exception 'INVALID_ASSISTANT_REQUEST' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('onzio.assistant_ai_calls', 0));
  -- After the lock, so that a call that waited for it counts for the month it is in now.
  v_now := pg_catalog.clock_timestamp();
  v_month := pg_catalog.date_trunc('month', v_now at time zone 'UTC')::date;

  if exists (
    select 1 from onzio_private.assistant_ai_calls c
    where c.club_id = p_club_id and c.message_id = p_message_id
      and c.settled_at is null and c.created_at > v_now - p_give_up_after
  ) then
    return pg_catalog.jsonb_build_object('status', 'in_progress');
  end if;

  select coalesce(pg_catalog.sum(coalesce(c.cost_microusd, c.most_microusd)) filter (where c.club_id = p_club_id), 0),
         coalesce(pg_catalog.sum(coalesce(c.cost_microusd, c.most_microusd)), 0)
  into v_club, v_total
  from onzio_private.assistant_ai_calls c
  where c.month = v_month;
  if v_total + p_most_microusd > p_total_limit_microusd then
    return pg_catalog.jsonb_build_object('status', 'total_limit');
  end if;
  if v_club + p_most_microusd > p_club_limit_microusd then
    return pg_catalog.jsonb_build_object('status', 'club_limit');
  end if;

  insert into onzio_private.assistant_ai_calls (club_id, message_id, actor_id, month, most_microusd, created_at)
  values (p_club_id, p_message_id, p_actor_id, v_month, p_most_microusd, v_now)
  returning id into v_id;
  return pg_catalog.jsonb_build_object(
    'status', 'started',
    'call_id', v_id,
    'half', case
      when v_total * 2 < p_total_limit_microusd and (v_total + p_most_microusd) * 2 >= p_total_limit_microusd then 'total'
      when v_club * 2 < p_club_limit_microusd and (v_club + p_most_microusd) * 2 >= p_club_limit_microusd then 'club'
    end
  );
end;
$$;

-- Null cost: it is over and nobody knows what it cost, so it keeps its highest cost. Settling again changes nothing.
create function onzio_private.settle_assistant_ai_call(p_club_id uuid, p_call_id uuid, p_cost_microusd bigint)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update onzio_private.assistant_ai_calls c
  set cost_microusd = coalesce(p_cost_microusd, c.most_microusd), settled_at = pg_catalog.clock_timestamp()
  where c.club_id = p_club_id and c.id = p_call_id and c.settled_at is null;
  return found;
end;
$$;

create function onzio.begin_assistant_ai_call(
  p_club_id uuid,
  p_message_id uuid,
  p_actor_id uuid,
  p_most_microusd bigint,
  p_club_limit_microusd bigint,
  p_total_limit_microusd bigint,
  p_give_up_after interval
) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select onzio_private.begin_assistant_ai_call(
    p_club_id, p_message_id, p_actor_id, p_most_microusd, p_club_limit_microusd, p_total_limit_microusd, p_give_up_after
  )
$$;

create function onzio.settle_assistant_ai_call(p_club_id uuid, p_call_id uuid, p_cost_microusd bigint) returns boolean
language sql
security invoker
set search_path = ''
as $$
  select onzio_private.settle_assistant_ai_call(p_club_id, p_call_id, p_cost_microusd)
$$;

revoke all on function
  onzio_private.begin_assistant_ai_call(uuid, uuid, uuid, bigint, bigint, bigint, interval),
  onzio_private.settle_assistant_ai_call(uuid, uuid, bigint),
  onzio.begin_assistant_ai_call(uuid, uuid, uuid, bigint, bigint, bigint, interval),
  onzio.settle_assistant_ai_call(uuid, uuid, bigint)
  from public, anon, authenticated, service_role;
grant execute on function
  onzio_private.begin_assistant_ai_call(uuid, uuid, uuid, bigint, bigint, bigint, interval),
  onzio_private.settle_assistant_ai_call(uuid, uuid, bigint),
  onzio.begin_assistant_ai_call(uuid, uuid, uuid, bigint, bigint, bigint, interval),
  onzio.settle_assistant_ai_call(uuid, uuid, bigint)
  to service_role;

notify pgrst, 'reload schema';
