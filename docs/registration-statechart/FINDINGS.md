# P2 — Registration / payment / retry statechart: findings

Status: **TLC 2.19 ran on `Registration.tla`** (Java 17 JRE, constants
`MaxAttempts=2, MaxEvents=4, AllowLate/AllowDupSamePI/AllowDupDiffPI=TRUE`;
full state space 7,863,517 states generated, 1,257,878 distinct, depth 19, no
error for `TypeOK`). Results per property are in §3 and are machine-checked
within those bounds. The "hand-traced expectation" column was written from
code reading before TLC ran; where TLC disagreed it is called out in §3a.
Counterexample traces in §3a are TLC's shortest (BFS) for safety properties;
liveness traces are TLC's, not necessarily shortest.

The model was written from the code alone; the planning docs were not
consulted by the model author. The pstack `statechart` wrapper was not run;
the TLA+ spec, config and Mermaid diagram are hand-written and TLC was
invoked directly.

Files:

- `Registration.tla`: the model. Every action cites the code it implements.
- `Registration.cfg`: default constants, all environment behaviours on,
  `TypeOK` only.
- `registration-statechart.mmd`: state diagram with file:line on each edge.

Abbreviations: **R** = `app/api/register/route.ts`, **W** =
`app/api/stripe/connect-webhook/route.ts`, **S** = `lib/registration-service.ts`,
**C** = `lib/registration-checkout.ts`, **M1** =
`supabase/migrations/20260820041635_registrations.sql`, **M2** =
`supabase/migrations/20260820224337_registration_participant_modes.sql`
(its `create_pending_registration` replaces M1's), **M3** =
`supabase/migrations/20260827001051_registration_live_mode_environment.sql`
(its `apply_registration_checkout_event` and `apply_registration_refund_event`
replace M1's).

## 1. Transition table (as implemented)

| # | Event | From → To | Code |
|---|-------|-----------|------|
| T1 | submit / retry / double submit | ∅ → pending (new row every time) | R:40-46 (no idempotency field), R:132-144 (fresh status token per request), M2:308-332 (unconditional insert), M1:120-185 (no submission uniqueness) |
| T2 | Checkout Session created | pending (no session) → pending + Stripe session | S:177-191 (must still be pending), C:64-75 (Session expires 5 min before row), R:187-192; idempotency key is per row id, C:147 |
| T3 | attach ok | pending → pending + `stripe_checkout_session_id` | M1:723-743 (pending ∧ unexpired), M1:752-755; URL returned R:211-215 |
| T4 | attach failure | pending → expired (best effort) | R:194-210 (Session expire `.catch`), R:216-219 (row expire `.catch`), M1:805-809 |
| T5 | pre-session failure | pending → expired (best effort) | R:216-219 |
| T6 | checkout complete on time | pending → paid, PI recorded | W:131-176, M3:117-123 |
| T7 | complete on time, delivered after cron | **expired → paid** | M3:71 allows `expired`; M3:102 only short-circuits paid/refunded; M3:117-123 |
| T8 | complete late (> expires_at + 15 min) | any status → same status, **flag := TRUE**; PI not recorded | M3:84-99 |
| T9 | expiry cron | pending ∧ expires_at < now → expired (flag untouched) | app/api/cron/registration-expiry/route.ts:24-25, S:234-255, M1:805-809 |
| T10 | duplicate delivery, same event id | no change | W:111-113; M3:50-60 / M3:166-176 (`on conflict do nothing`) |
| T11 | duplicate completion, new id, same PI, row paid/refunded | no change (`ALREADY_PAID`), unless late → T8 | M3:84 runs before M3:102-114 |
| T12 | completion, other PI, row paid/refunded | no change (`PAYMENT_INTENT_MISMATCH`), unless late → T8 | M3:102-110 |
| T13 | refund, full or partial | paid → refunded; refunded → refunded with larger cumulative amount | W:183-211, M3:184-204 |
| T14 | refund for a PI no row holds | rejected and recorded permanently | W:190-202, W:235-255, phase6 `record_stripe_rejection` (supabase/migrations/20260726000700_phase6_stripe_billing.sql:126-150) |
| T15 | completion whose session id isn't stored | rejected and recorded permanently | W:151-166, W:235-255 |
| — | clear `payment_recovery_required` | **no transition exists** | only writer is M3:85-91 (and the M1:1012-1016 body it replaced); `UPDATE` revoked from `authenticated` at M1:494-495; no app writer (grep: only reads in `components/admin/registrations/*`) |

## 2. Known holes

### Hole 1: POST /api/register has no idempotency key, so a double submit leaves 2 pending rows. **CONFIRMED from code.** TLC: violated, see §3a/§3 table.

- The request schema is `formSlug, priceOptionId, participantType, answers,
  waiverAccepted` with `.strict()`. It has no idempotency field (R:40-46).
- Each request makes a new random status token (R:132) and calls
  `createPendingRegistration` (R:134-144). That calls
  `create_pending_registration`, which always `insert`s (M2:308-332).
- The table's unique constraints are `id`, `status_token_hash`,
  `stripe_checkout_session_id`, and a partial unique on PI (M1:120-189).
  Nothing is unique per form + registrant or per submission.
- The Stripe idempotency key is
  `registration_checkout_${registrationId}_…` (C:147). It's scoped to one
  row, so it doesn't dedupe across attempts.
- Model property: `AtMostOnePendingPerSubmission`. Hand-traced expectation:
  violated after two steps, `Submit, Submit`.

### Hole 2: `payment_recovery_required` is never cleared. **CONFIRMED from code.** TLC: violated, see §3a/§3 table.

- Only one statement writes the column: `set payment_recovery_required = true`
  at M3:85-91 (M1:1012-1016 before it was replaced). No migration, RPC, route
  or lib function sets it to `false`.
- `authenticated` has no `UPDATE` on `onzio.registrations` (M1:494-495). The
  admin UI only reads and displays the flag
  (`components/admin/registrations/ClassicRegistrationsEditor.tsx:114`,
  `useRegistrationsEditor.ts:173,215,520-537`, `RegistrationRegistrants.tsx:141,240-253`).
- The row check constraint (M1:162-173) allows only one non-false reason,
  `checkout_completed_after_expiry`.
- Model properties: `RecoveryNeverCleared` should hold (a positive proof that
  no exit exists). `RecoveryHasExit` should be violated (lasso: `PayLate`,
  then the delivery sets the flag, then it stutters forever).
- What makes it worse: the late branch never records
  `stripe_payment_intent_id` (M3:85-91 sets only the flag columns). If the
  club refunds that charge in Stripe, `charge.refunded` looks the row up by
  PI (W:190-194), finds nothing, and the rejection is recorded permanently
  (W:195-202, W:240-248). So even a Stripe-side refund can't move a flagged
  row.

## 3. Invariants: TLC command and result per property

Common setup. Run from a scratch copy, not inside the repo:

```bash
JAVA=/home/box/tla/jdk-17.0.21.1+2-jre/bin/java
JAR=/home/box/tla/tla2tools.jar
mkdir -p /tmp/p2-statechart && cp docs/registration-statechart/Registration.{tla,cfg} /tmp/p2-statechart/
cd /tmp/p2-statechart
# one config per property: same constants as Registration.cfg, one check each
mk() {  # mk <name> <INVARIANT|PROPERTY> <formula>
  sed '/^INVARIANT TypeOK/d' Registration.cfg > "$1.cfg"
  printf 'INVARIANT TypeOK\n%s %s\n' "$2" "$3" >> "$1.cfg"
}
run() { "$JAVA" -XX:+UseParallelGC -cp "$JAR" tlc2.TLC -workers auto -deadlock \
          -config "$1.cfg" Registration.tla 2>&1 | tee "$1.out"; }
```

Constants for every run: `MaxAttempts=2, MaxEvents=4, AllowLate=TRUE,
AllowDupSamePI=TRUE, AllowDupDiffPI=TRUE`. Safety properties run under BFS,
so each counterexample is the shortest one. Liveness runs use `Spec`
fairness: weak fairness on route completion, `Tick`, `Cron`, and delivery of
each event id. Customer and club choices (pay, refund, retry) get no fairness.

| Property | Kind | Command | Hand-traced expectation | TLC result |
|---|---|---|---|---|
| `TypeOK` | invariant | `run Registration` (default cfg) | holds | TLC: holds (no error) |
| Inv 1 `EveryChargeResolves` | liveness | `mk inv1 PROPERTY EveryChargeResolves && run inv1` | **violated**: late payment (§4.1); refund delivered before completion (§4.3); other-PI charge (§4.4) | TLC: **VIOLATED**, temporal counterexample, 11 states |
| Inv 1b `RecoveryHasExit` | liveness | `mk inv1b PROPERTY RecoveryHasExit && run inv1b` | **violated** (Hole 2) | TLC: **VIOLATED**, 11 states |
| Inv 1c `NoFlaggedCharge` | invariant | `mk inv1c INVARIANT NoFlaggedCharge && run inv1c` | **violated**: `Submit, CreateSession(1), AttachOk(1,url), PayLate(1), Deliver(e1)` | TLC: **VIOLATED**, 7 states |
| Inv 2 `AtMostOnePaidPerSubmission` | invariant | `mk inv2 INVARIANT AtMostOnePaidPerSubmission && run inv2` | **violated** (§4.2) | TLC: **VIOLATED**, 11 states |
| Inv 2′ `AtMostOneChargePerSubmission` | invariant | `mk inv2b INVARIANT AtMostOneChargePerSubmission && run inv2b` | **violated** (two rows each paid once) | TLC: **VIOLATED**, 6 states |
| Inv 3 `RefundedTerminal` | action property | `mk inv3 PROPERTY RefundedTerminal && run inv3` | holds: nothing moves status off `refunded` (M3:102 catches late or duplicate completions before M3:117) | TLC: holds (no error, 1,257,878 distinct states) |
| Inv 3′ `RefundedFrozen` | action property | `mk inv3b PROPERTY RefundedFrozen && run inv3b` | **violated**: a late completion under a new event id sets the flag on a refunded row (M3:84 runs before M3:102). Needs `AllowLate ∧ AllowDupSamePI` | TLC: holds (no error). Hand-traced expectation REFUTED |
| Inv 4a `DuplicateDeliveryIdempotent` | action property | `mk inv4a PROPERTY DuplicateDeliveryIdempotent && run inv4a` | holds (W:111-113, M3:50-60) | TLC: holds (no error) |
| Inv 4b `DuplicateChargeIdempotent` | action property | `mk inv4b PROPERTY DuplicateChargeIdempotent && run inv4b` | **violated** only through the late-before-paid ordering (a new-id late duplicate on a paid row sets the flag). Holds with `AllowLate=FALSE` | TLC: holds (no error). Hand-traced expectation REFUTED |
| Hole 1 `AtMostOnePendingPerSubmission` | invariant | `mk hole1 INVARIANT AtMostOnePendingPerSubmission && run hole1` | **violated**: `Submit, Submit` | TLC: **VIOLATED**, 3 states |
| Hole 2 `RecoveryNeverCleared` | action property | `mk hole2 PROPERTY RecoveryNeverCleared && run hole2` | holds, which confirms the hole | TLC: holds (no error) = flag never cleared, confirmed |
| Probe `NoExpiredToPaid` | action property | `mk probeA PROPERTY NoExpiredToPaid && run probeA` | **violated** (witness for T7) | TLC: **VIOLATED**, 9 states |
| Probe `RefundedMeansFull` | invariant | `mk probeB INVARIANT RefundedMeansFull && run probeB` | **violated** (a partial refund gives `refunded`) | TLC: **VIOLATED**, 8 states |
| Probe `ChargeOnlyOnAttachedRow` | invariant | `mk probeC INVARIANT ChargeOnlyOnAttachedRow && run probeC` | holds: attach failure never returns a URL (R:194-210) | TLC: holds (no error) |

Paste each `.out` tail (states generated, distinct states, and the
`Error:` / trace or "No error has been found") into the TLC result column.

## 3a. TLC counterexamples (actual output, action sequences)

Action names are the TLA+ actions in `Registration.tla`; `Next` = event delivery (`Deliver`).

| Property | TLC shortest/violating behavior |
|---|---|
| Hole 1 `AtMostOnePendingPerSubmission` | `Submit, Submit` (3 states): two pending rows, no dedupe. |
| Inv 2 `AtMostOnePaidPerSubmission` | `Submit, Submit, CreateSession, AttachOk, Pay, CreateSession, AttachOk, Pay, Deliver, Deliver` (11 states): both rows paid. Consequence of Hole 1. |
| Inv 2' `AtMostOneChargePerSubmission` | `Submit, CreateSession, AttachOk, Pay, Deliver` (6 states): `Pay` makes charge (row 1, PI 1); a `Deliver` of a different-PI completion event for the same row adds charge (1, PI 3). Depends on `AllowDupDiffPI`, an over-approximation of Stripe. |
| Inv 1c `NoFlaggedCharge` | `Submit, Submit, CreateSession, AttachOk, PayLate, Deliver` (7 states): charge on a row that is flagged `payment_recovery_required` and stays `pending`. |
| Inv 1 `EveryChargeResolves` | `Submit, Submit, CreateSessionFail, CreateSession, AttachOk, Tick, PayLate, Cron, Deliver, stutter`: row ends `expired` + flagged, charge never resolves. |
| Inv 1b `RecoveryHasExit` | `Submit, Submit, Tick, CreateSessionFail, CreateSession, AttachOk, PayLate, Cron, Deliver, stutter`: flag set, then never cleared. |
| Probe `NoExpiredToPaid` | `Submit, Submit, CreateSession, AttachOk, Pay, Tick, Cron, Deliver`: on-time payment delivered after expiry cron turns an expired row paid. |
| Probe `RefundedMeansFull` | `Submit, CreateSession, AttachOk, Pay, Deliver, StripeRefund, Deliver`: a partial refund sets `refunded`. |

Note on Inv 2': it relies on the `AllowDupDiffPI` over-approximation. Treat Inv 2 (11 states, two paid rows, no over-approximation needed beyond Hole 1) as the real result.

### Hand-traced expectations that TLC refuted
- `RefundedFrozen` (Inv 3'): predicted violated via a late completion on a refunded row; TLC found no violation with `MaxEvents=4`. Either the ordering is unreachable in the model or needs more events; not claimed as a code bug.
- `DuplicateChargeIdempotent` (Inv 4b): predicted violated via late-before-paid ordering; TLC found no violation. Same caveat.

## 4. Counterexample sketches (hand-traced; TLC confirmation in §3a)

1. **Late payment is stranded (Inv 1, 1b, 1c).** `Submit` → `CreateSession(1)`
   → `AttachOk(1)` with the URL delivered → `PayLate(1)` → `Deliver(e1)`. The
   delivery takes M3:84-99: flag set, status still `pending`, PI null. Then
   `Cron(1)` gives `expired` + flag, and the state stutters forever. A Stripe
   refund afterwards (`StripeRefund(1,2)`, `Deliver(e2)`) is rejected at
   W:190-202, so nothing changes.
2. **Double submit gives two paid rows (Inv 2).** `Submit` → `Submit` →
   `CreateSession(1)` → `CreateSession(2)` → `AttachOk(1)` (URL) →
   `AttachOk(2)` (URL) → `Pay(1)` → `Pay(2)` → `Deliver(e1)` → `Deliver(e2)`.
   Both rows end up `paid` with distinct PIs, all through the normal path.
3. **Refund delivered before the completion (Inv 1).** `Pay(1)` →
   `StripeRefund(1,2)` → `Deliver(refund)` before `Deliver(complete)`. This
   is possible when the completion delivery returned 500 and is being
   retried. The row has no PI yet, so the refund is rejected and recorded
   permanently (W:190-202, W:240-248). Redelivery is then a no-op (W:111-113).
   The completion applies later, leaving the row `paid` while Stripe shows it
   fully refunded, with no path to reconcile.
4. **Different PI for the same session (Inv 1, only if
   `AllowDupDiffPI`).** The row is paid with PI₁. A completion carrying PI₂
   is rejected `PAYMENT_INTENT_MISMATCH` (M3:103-110), so the charge for PI₂
   maps to no record. Stripe isn't expected to produce this, because a
   session has one PaymentIntent. The case is kept because the task asked
   for it.

## 5. Other findings (code-cited)

- **F1. An on-time payment revives an expired row (T7).** If the cron
  (S:237-249) expires a row and the on-time completion is delivered later,
  M3:71 and M3:117-123 move it `expired → paid`. That looks intended (M3:81-83
  comment). It means `expired` isn't terminal, and any "expired" notice sent
  earlier can be contradicted. `readRegistrationStatus` also reports a
  pending row past `expires_at` as `expired` before the cron runs (S:270-272).
- **F2. A partial refund marks the whole registration `refunded`.** M3:198-204
  sets `status='refunded'` for any `amount_refunded ≥ 1`. The admin roster
  treats `refunded` as a separate bucket (`useRegistrationsEditor.ts:526,536`).
- **F3. The late check runs before the paid/refunded check.** M3:84 runs
  before M3:102, so a late-timestamped completion under a new event id flags
  a row that is already `paid` or `refunded`. With a single event per session
  this needs Stripe to emit a second completion event, so it is low
  likelihood. It is the only way a refunded row's record changes besides a
  larger refund (Inv 3′).
- **F4. Rejections use up event ids permanently.** Contract rejections are
  written to `stripe_events` (W:235-255 → phase6 :126-150) and are never
  retried (W:111-113). Any rejection caused by ordering (§4.3) can't recover
  on redelivery.
- **F5. Late branch reachability.** The Stripe Session expires 5 minutes
  before the row (C:64-75) and the skew window is 15 minutes (M3:84). A
  `created` timestamp later than `expires_at + 15m` therefore needs about
  20+ minutes of clock disagreement between Stripe and the database. It's
  rare, but when it happens the money is stuck (Hole 2).
- **F6. Free registrations also double up.** Same missing idempotency, and
  the free path marks each row paid directly (R:153-157, M1:773-781), so a
  free double submit gives two `paid` rows with no Stripe involvement. That
  path isn't in the TLA+ model; this finding comes from the code.
- **F7. Attach failure is money-safe in the model's terms.** Whether the
  Session expire or the row expire succeeds or fails (both `.catch`ed,
  R:202-208 and R:217-218), the checkout URL never reaches the client.
  Probe `ChargeOnlyOnAttachedRow` is expected to hold. Residual: if the row
  expire fails, the row stays pending until the cron runs (S:237-249).
- **F8. Best-effort expire failures leave pending rows until the cron runs.**
  This is harmless for money and adds to the Hole 1 row count.

## 6. Open policy questions for Christian (neutral; not decided here)

1. When a completion lands after the skew window, should the outcome be
   "honour" (mark paid), "refund automatically", or "hold for manual
   review" (current behaviour)?
2. If manual review stays: what action should resolve a flagged row, who may
   take it, and what final `status` should each outcome produce (paid,
   refunded, expired)? Should that action be recorded in the audit trail?
3. Should a flagged row's PaymentIntent be stored so later `charge.refunded`
   events can find it?
4. Should a partial refund change `status`, or only `amount_refunded_cents`?
5. Is it acceptable for one person's retries to create several pending rows
   and several payable Checkout Sessions, or should one logical submission
   map to one row and one Session? If the latter, which key identifies "one
   submission"?
6. Should an `expired` row that later receives an on-time payment become
   `paid` (current behaviour), and should the registrant be told?
7. Should rejected Stripe events stay permanently consumed, or should
   ordering-related rejections be retryable?

## 7. Model scope and assumptions

- One logical form submission, `MaxAttempts = 2` rows, `MaxEvents = 4`
  Stripe events. The free path is excluded; form close and Connect
  readiness appear only as failure branches.
- Same-id redelivery is modeled by `Deliver` staying enabled forever.
  Infrastructure 500s (no ledger row) are equivalent to "not delivered yet".
- `AllowDupSamePI` and `AllowDupDiffPI` over-approximate Stripe. A
  counterexample that depends on them is labeled as such above.

## 8. How to run

TLC 2.19 with a user-space Java 17 JRE (`/home/box/tla/`). Scratch copy, then the `mk`/`run` helpers from §3
(`-deadlock` flag, `-workers auto`). Result lines come from `*.out` files in
the scratch dir (not committed). The pstack `statechart` wrapper script was
not used (its mise-based Java install was unavailable); `tlc2.TLC` was called
directly. The Mermaid file is hand-written, not generated by the wrapper.
