# P2 — Registration / payment / retry statechart: findings

Status: **TLC 2.19 re-ran on the fixed model** with `-workers 1`, once
with `AllowLate=TRUE` (the default config) and once with `AllowLate=FALSE`.

Constants otherwise: `MaxAttempts=2, MaxEvents=4, AllowDupSamePI=TRUE,
AllowDupDiffPI=TRUE`. Java 17, TLC invoked directly (the pstack
`statechart` wrapper was not used).

- `AllowLate=TRUE`: `TypeOK` holds (23,569,877 states generated,
  3,670,045 distinct, depth 19, no error).
- `AllowLate=FALSE`: `TypeOK` holds (4,263,174 states generated,
  664,659 distinct, depth 19, no error).

A duplicate completion's `late` flag is `IF AllowLate THEN BOOLEAN ELSE
{FALSE}`. When `AllowLate=TRUE` a duplicate may be late independently of
the original (so a late duplicate of an on-time, already-applied payment
is reachable). When `AllowLate=FALSE`, late events — including late
duplicates — are switched off.

Safety counterexample lengths are from single-worker BFS (`-workers 1`).
Inv 1 and Inv 1b are liveness properties, so their traces are not unique
across `-workers 1` runs: Inv 1 lengths vary (8–9 states when
`AllowLate=TRUE`; 12 when `FALSE`), and Inv 1b is always 9 states but
the step order varies. §3a gives one example of each from a later
`-workers 1` batch. The other §3a sequences are safety traces, which
were stable under `-workers 1`.

`Next` is one named disjunct per action. Because `events` is a variable,
TLC would label `\E e \in events : Deliver(e)` as `Next`, so the spec
exposes named wrappers `DeliverAny`, `DupSamePIAny`, and `DupDiffPIAny`.

The "hand-traced expectation" column in §3 was written from code reading
before TLC ran.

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
| T4 | attach failure | pending → expired (best effort); session id may already be stored if the RPC committed before the error surfaced | R:194-210 (Session expire `.catch`), R:216-219 (row expire `.catch`), M1:805-809 |
| T5 | pre-session failure | pending → expired (best effort) | R:216-219 |
| T6 | checkout complete on time | pending → paid, PI recorded | W:131-176, M3:117-123 |
| T7 | complete on time, delivered after cron | **expired → paid** | M3:71 allows `expired`; M3:102-115 only short-circuits paid/refunded; M3:117-123 |
| T8 | complete late (> expires_at + 15 min) | any status → same status, **flag := TRUE**; PI not recorded | M3:84-100 |
| T9 | expiry cron | pending ∧ expires_at < now → expired (flag untouched) | app/api/cron/registration-expiry/route.ts:24-25, S:234-255, M1:805-809 |
| T10 | duplicate delivery, same event id | no change | W:111-113; M3:50-60 / M3:166-176 (`on conflict do nothing`) |
| T11 | duplicate completion, new id, same PI, row paid/refunded | no change (`ALREADY_PAID`), unless late → T8 | M3:84-100 runs before M3:102-115 |
| T12 | completion, other PI, row paid/refunded | no change (`PAYMENT_INTENT_MISMATCH`), unless late → T8 | M3:102-110 |
| T13 | refund, full or partial | paid → refunded; refunded → refunded with larger cumulative amount | W:183-211, M3:184-204 |
| T14 | refund for a PI no row holds | rejected and recorded permanently | W:190-202, W:235-255, phase6 `record_stripe_rejection` (supabase/migrations/20260726000700_phase6_stripe_billing.sql:126-150) |
| T15 | completion whose session id isn't stored | rejected and recorded permanently | W:151-166, W:235-255 |
| — | clear `payment_recovery_required` | **no transition exists** | only writer is M3:85-91 (and the M1:1012-1016 body it replaced); `UPDATE` revoked from `authenticated` at M1:494-495; no app writer (grep: only reads in `components/admin/registrations/*`) |

## 2. Known holes

### Hole 1: POST /api/register has no idempotency key, so a double submit leaves 2 pending rows. **CONFIRMED from code and TLC.** `AtMostOnePendingPerSubmission` is violated in 3 states (`Submit, Submit`); see §3.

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

### Hole 2: `payment_recovery_required` is never cleared. **CONFIRMED from code and TLC.** `RecoveryNeverCleared` holds on the full state space (the flag is never cleared). `RecoveryHasExit` is violated (9-state liveness trace, §3a).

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

Common setup. Download `tla2tools.jar` from the TLA+ releases
(<https://github.com/tlaplus/tlaplus/releases>); any Java 17+ runtime works.
Run from a scratch copy of the `.tla`/`.cfg`, not inside the repo:

```bash
JAVA=java                       # Java 17+
JAR=/path/to/tla2tools.jar
SCRATCH=$(mktemp -d)
cp docs/registration-statechart/Registration.{tla,cfg} "$SCRATCH"/
cd "$SCRATCH"
# one config per property: same constants as Registration.cfg, one check each
mk() {  # mk <name> <INVARIANT|PROPERTY> <formula>
  sed '/^INVARIANT TypeOK/d' Registration.cfg > "$1.cfg"
  printf 'INVARIANT TypeOK\n%s %s\n' "$2" "$3" >> "$1.cfg"
}
run() { "$JAVA" -XX:+UseParallelGC -cp "$JAR" tlc2.TLC -workers 1 -deadlock \
          -config "$1.cfg" Registration.tla 2>&1 | tee "$1.out"; }
```

Equivalent single command for one config:
`java -XX:+UseParallelGC -cp tla2tools.jar tlc2.TLC -workers 1 -deadlock -config <cfg> Registration.tla`.

Default constants: `MaxAttempts=2, MaxEvents=4, AllowLate=TRUE,
AllowDupSamePI=TRUE, AllowDupDiffPI=TRUE`. The `AllowLate=FALSE` column
uses the same constants except `AllowLate`. Safety properties run under
BFS with a single worker (`-workers 1`). Liveness runs use `Spec`
fairness: weak fairness on route completion, `Tick`, `Cron`, and delivery
of each event id. Customer and club choices (pay, refund, retry) get no
fairness. To flip the constant, change `AllowLate` in `Registration.cfg`
(or in the generated per-property cfg) before `run`.

| Property | Kind | Command | Hand-traced expectation | `AllowLate=TRUE` (`-workers 1`) | `AllowLate=FALSE` (`-workers 1`) |
|---|---|---|---|---|---|
| `TypeOK` | invariant | `run Registration` (default cfg) | holds | holds (23,569,877 generated, 3,670,045 distinct, depth 19) | holds (4,263,174 generated, 664,659 distinct, depth 19) |
| Inv 1 `EveryChargeResolves` | liveness | `mk inv1 PROPERTY EveryChargeResolves && run inv1` | **violated**: late payment (§4.1); refund delivered before completion (§4.3); other-PI charge (§4.4) | **VIOLATED**, 8–9 states (includes stutter; length and order vary between runs); see §3a | **VIOLATED**, 12 states (includes stutter): §4.3 refund-before-completion or §4.4 a second charge on one row. Does not need `AllowLate`. |
| Inv 1b `RecoveryHasExit` | liveness | `mk inv1b PROPERTY RecoveryHasExit && run inv1b` | **violated** (Hole 2) | **VIOLATED**, 9 states (includes stutter) | holds (664,659 distinct): the flag is never set, so the liveness property holds vacuously. Needs `AllowLate` to fail. |
| Inv 1c `NoFlaggedCharge` | invariant | `mk inv1c INVARIANT NoFlaggedCharge && run inv1c` | **violated**: `Submit, CreateSession, AttachOk, PayLate, Deliver` | **VIOLATED**, 6 states | holds (664,659 distinct). Needs `AllowLate` to fail. |
| Inv 2 `AtMostOnePaidPerSubmission` | invariant | `mk inv2 INVARIANT AtMostOnePaidPerSubmission && run inv2` | **violated** (§4.2) | **VIOLATED**, 11 states | **VIOLATED**, 11 states (same trace) |
| Inv 2′ `AtMostOneChargePerSubmission` | invariant | `mk inv2b INVARIANT AtMostOneChargePerSubmission && run inv2b` | **violated** (two rows each paid once, or a second charge on one row) | **VIOLATED**, 6 states | **VIOLATED**, 6 states (same trace). Depends on `AllowDupDiffPI`, not `AllowLate`. |
| Inv 3 `RefundedTerminal` | action property | `mk inv3 PROPERTY RefundedTerminal && run inv3` | holds: nothing moves status off `refunded` (the late branch M3:84-100 leaves status untouched; M3:102-115 catches other completions before M3:117) | holds (3,670,045 distinct states) | holds (664,659 distinct states) |
| Inv 3′ `RefundedFrozen` | action property | `mk inv3b PROPERTY RefundedFrozen && run inv3b` | **violated**: a late completion under a new event id sets the flag on a refunded row (M3:84-100 runs before M3:102-115). Needs `AllowLate` and a duplicate | **VIOLATED**, 10 states | holds (664,659 distinct states). Confirmed: needs `AllowLate` to fail. |
| Inv 4a `DuplicateDeliveryIdempotent` | action property | `mk inv4a PROPERTY DuplicateDeliveryIdempotent && run inv4a` | holds (W:111-113, M3:50-60) | holds (3,670,045 distinct states) | holds (664,659 distinct states) |
| Inv 4b `DuplicateChargeIdempotent` | action property | `mk inv4b PROPERTY DuplicateChargeIdempotent && run inv4b` | **violated** through the late-before-paid ordering (a new-id late same-PI duplicate on a paid row sets the flag). Holds with `AllowLate=FALSE` | **VIOLATED**, 8 states | holds (664,659 distinct states). Confirmed: holds with `AllowLate=FALSE`. |
| Hole 1 `AtMostOnePendingPerSubmission` | invariant | `mk hole1 INVARIANT AtMostOnePendingPerSubmission && run hole1` | **violated**: `Submit, Submit` | **VIOLATED**, 3 states | **VIOLATED**, 3 states (same trace) |
| Hole 2 `RecoveryNeverCleared` | action property | `mk hole2 PROPERTY RecoveryNeverCleared && run hole2` | holds, which confirms the hole | holds (3,670,045 distinct states) = flag never cleared, confirmed | holds (664,659 distinct states) |
| Probe `NoExpiredToPaid` | action property | `mk probeA PROPERTY NoExpiredToPaid && run probeA` | **violated** (witness for T7) | **VIOLATED**, 8 states | **VIOLATED**, 8 states (same trace) |
| Probe `RefundedMeansFull` | invariant | `mk probeB INVARIANT RefundedMeansFull && run probeB` | **violated** (a partial refund gives `refunded`) | **VIOLATED**, 8 states | **VIOLATED**, 8 states (same trace) |
| Probe `ChargeOnlyOnAttachedRow` | invariant | `mk probeC INVARIANT ChargeOnlyOnAttachedRow && run probeC` | holds: attach failure never returns a URL (R:194-210) | holds (3,670,045 distinct states) | holds (664,659 distinct states) |

## 3a. TLC counterexamples (action sequences)

Action names are TLC's labels for the `Next` disjuncts in `Registration.tla`.
`DeliverAny`, `DupSamePIAny`, and `DupDiffPIAny` are named wrappers around
`Deliver(e)`, `DupSamePI(e)`, and `DupDiffPI(e)`: TLC labels
`\E e \in events : Op(e)` as `Next` when `events` is a variable, so the
wrappers exist only to name the step. Lengths count every state in the
trace, including the initial state; liveness traces include a final
stuttering state.

| Property | TLC behavior (`-workers 1`) |
|---|---|
| Hole 1 `AtMostOnePendingPerSubmission` | `Submit, Submit` (3 states): two pending rows, no dedupe. |
| Inv 2 `AtMostOnePaidPerSubmission` | `Submit, Submit, CreateSession, CreateSession, AttachOk, AttachOk, Pay, Pay, DeliverAny, DeliverAny` (11 states): both rows paid. Consequence of Hole 1. |
| Inv 2′ `AtMostOneChargePerSubmission` | `Submit, CreateSession, AttachOk, Pay, DupDiffPIAny` (6 states): `Pay` adds charge (row 1, PI 1); `DupDiffPIAny` emits a different-PI completion for the same row and adds charge (row 1, PI 3). No delivery is involved. Depends on `AllowDupDiffPI`, an over-approximation of Stripe. |
| Inv 1c `NoFlaggedCharge` | `Submit, CreateSession, AttachOk, PayLate, DeliverAny` (6 states): charge on a row that is flagged `payment_recovery_required` and stays `pending`. |
| Inv 1 `EveryChargeResolves` | Liveness traces and their lengths vary between `-workers 1` runs. With `AllowLate=TRUE`, five runs gave 8 or 9 states in different orders (late payment stranded: §4.1). One example, 8 states: `Submit, CreateSession, AttachOk, PayLate, DeliverAny, Cron, stutter`. With `AllowLate=FALSE` the length stayed 12 states; the cause is §4.3 refund-before-completion or §4.4 a second charge on one row, and not every run includes `DupDiffPIAny`. One example (no `DupDiffPIAny`, §4.3): `Submit, CreateSession, AttachOk, Pay, Tick, StripeRefund, DeliverAny, DupSamePIAny, DeliverAny, DeliverAny, stutter`. |
| Inv 1b `RecoveryHasExit` | Liveness; always 9 states under `-workers 1` when `AllowLate=TRUE`, but the step order varies. Four runs produced three orders. One example: `Submit, CreateSession, AttachOk, PayLate, DeliverAny, DupSamePIAny, DeliverAny, stutter`. The extra `DupSamePIAny`/`DupDiffPIAny` step is TLC's choice in the lasso, not required to exhibit the hole (flag set, then never cleared). Holds with `AllowLate=FALSE` (flag never set). |
| Probe `NoExpiredToPaid` | `Submit, CreateSession, AttachOk, Pay, Tick, Cron, DeliverAny` (8 states): on-time payment delivered after the expiry cron turns an expired row paid. |
| Probe `RefundedMeansFull` | `Submit, CreateSession, AttachOk, Pay, StripeRefund, DeliverAny, DeliverAny` (8 states): a partial refund sets `refunded`. |
| Inv 3′ `RefundedFrozen` | `Submit, CreateSession, AttachOk, Pay, StripeRefund, DeliverAny, DeliverAny, DupSamePIAny, DeliverAny` (10 states): on-time pay then refund are applied; a late same-PI duplicate (`DupSamePIAny`) delivered afterwards sets `payment_recovery_required` on the refunded row. |
| Inv 4b `DuplicateChargeIdempotent` | `Submit, CreateSession, AttachOk, Pay, DeliverAny, DupSamePIAny, DeliverAny` (8 states): row is paid; a late same-PI duplicate then sets the flag on the paid row. Confirms "a late duplicate flags a paid row". |

Note on Inv 2′: it relies on the `AllowDupDiffPI` over-approximation. Treat
Inv 2 (two paid rows, no over-approximation needed beyond Hole 1) as the
real result for "at most one paid registration per form submission".

### Inv 3′ and Inv 4b: earlier HOLDS was a model bug, now fixed and confirmed

The first model built each duplicate completion with the original event's
`late` flag. A row only becomes `paid`/`refunded` through an on-time
completion, so every duplicate of that completion was also on time and
took the M3:102-115 branch (ignored or rejected). The hand trace was
right: in the code the late check (M3:84-100) runs before the
paid/refunded check (M3:102-115), and a duplicate is a new Stripe event
with its own `created` timestamp, so a late new-id completion flags a paid
or refunded row. With `AllowLate=TRUE` (so a duplicate may be late
independently of the original), TLC confirms both violations (10 and 8
states above). "A late duplicate flags a paid/refunded row" is finding
F3, confirmed.

## 4. Counterexample sketches (hand-traced; TLC confirmation in §3a)

1. **Late payment is stranded (Inv 1, 1b, 1c).** `Submit` → `CreateSession(1)`
   → `AttachOk(1)` with the URL delivered → `PayLate(1)` → `Deliver(e1)`. The
   delivery takes M3:84-100: flag set, status still `pending`, PI null. Then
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
5. **Late duplicate on a paid or refunded row (Inv 3′, 4b).** `Pay(1)` →
   `Deliver(e1)` (paid) → optionally `StripeRefund(1,1)` → `Deliver(e2)`
   (refunded) → `DupSamePI(e1)` with a late timestamp → `Deliver(e3)`.
   M3:84-100 runs first and sets the flag; the row stays `paid`/`refunded`
   but now carries `payment_recovery_required`. Needs `AllowLate` plus a
   duplicate completion under a new event id.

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
- **F3. The late check runs before the paid/refunded check.** M3:84-100 runs
  before M3:102-115, so a late-timestamped completion under a new event id
  flags a row that is already `paid` or `refunded`. With a single event per
  session this needs Stripe to emit a second completion event, so it is low
  likelihood. It is the only way a refunded row's record changes besides a
  larger refund (Inv 3′). TLC confirmed this under `-workers 1`: Inv 4b
  (8 states, flag set on a paid row) and Inv 3′ (10 states, flag set on a
  refunded row); see §3a.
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
  R:202-208 and R:217-218), the checkout URL never reaches the client, even
  when the attach RPC committed and the session id is stored. Probe
  `ChargeOnlyOnAttachedRow` is expected to hold. Residual: if the row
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
- A duplicate completion's late flag is `IF AllowLate THEN BOOLEAN ELSE
  {FALSE}`, independent of the original event when `AllowLate` is on.
  That over-approximates Stripe (an on-time duplicate of a late original
  is allowed). The case needed for Inv 3′ / Inv 4b is the other
  direction: a late duplicate of an on-time original, which requires
  `AllowLate=TRUE`.

## 8. How to run

Download `tla2tools.jar` from <https://github.com/tlaplus/tlaplus/releases>
and use any Java 17+ runtime. Copy `Registration.tla` and `Registration.cfg`
to a scratch directory, then use the `mk`/`run` helpers from §3 (`-deadlock`,
`-workers 1`). For a single config:

```bash
java -XX:+UseParallelGC -cp tla2tools.jar tlc2.TLC -workers 1 -deadlock -config <cfg> Registration.tla
```

Result lines come from the `*.out` files in the scratch dir (not committed).
The pstack `statechart` wrapper script was not used; `tlc2.TLC` was called
directly. The Mermaid file is hand-written, not generated by the wrapper.
