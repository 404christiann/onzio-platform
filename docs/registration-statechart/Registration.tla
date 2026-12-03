--------------------------- MODULE Registration ---------------------------
(***************************************************************************)
(* Registration / payment / retry lifecycle, modeled AS IMPLEMENTED.       *)
(*                                                                         *)
(* One logical "form submission" by one person. The person may submit up   *)
(* to MaxAttempts times (double click, retry after a lost response, second *)
(* tab). Each attempt that reaches the database is one onzio.registrations *)
(* row, indexed 1..MaxAttempts in creation order.                          *)
(*                                                                         *)
(* Every action cites the code that implements it. Paths are relative to   *)
(* the repository root; "M1" = supabase/migrations/                        *)
(* 20260820041635_registrations.sql, "M2" = supabase/migrations/           *)
(* 20260820224337_registration_participant_modes.sql, "M3" = supabase/     *)
(* migrations/20260827001051_registration_live_mode_environment.sql        *)
(* (M3 replaces the M1 bodies of apply_registration_checkout_event and     *)
(* apply_registration_refund_event; M2 replaces create_pending_registration)*)
(*                                                                         *)
(* Abstractions (see FINDINGS.md "Model scope"):                           *)
(*  - Only the paid path is modeled (amount_cents > 0). The free path is   *)
(*    discussed from code in FINDINGS.md.                                  *)
(*  - Infrastructure failures (HTTP 500, no ledger row) are retried by     *)
(*    Stripe; they are equivalent to "not delivered yet" and are covered   *)
(*    by Deliver staying enabled.                                          *)
(*  - Amount/currency/metadata mismatches that cannot occur for a session  *)
(*    this code created are not modeled.                                   *)
(*  - Time is per-row: timeUp[r] means now() > expires_at for row r.       *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
    MaxAttempts,         \* submissions of one logical form (>= 2 to see double submit)
    MaxEvents,           \* bound on Stripe events emitted (state-space bound)
    AllowLate,           \* environment may complete Checkout > expires_at + 15 min
    AllowDupSamePI,      \* Stripe may emit a 2nd completion event (new id) for the same PI
    AllowDupDiffPI       \* Stripe may emit a completion event for the same session with another PI

Regs == 1..MaxAttempts
PIs  == 1..(2 * MaxAttempts)       \* PI r = the session's charge; PI r+MaxAttempts = "different PI"
EventIds == 1..MaxEvents
NoPI == 0

Statuses == {"none", "pending", "paid", "refunded", "expired"}   \* "none" = row not yet inserted
PCs      == {"idle", "created", "session", "done", "failed"}

VARIABLES
    status,      \* registrations.status                                    (M1:124-125)
    recovery,    \* registrations.payment_recovery_required                 (M1:146)
    dbSession,   \* registrations.stripe_checkout_session_id IS NOT NULL    (M1:140)
    dbPI,        \* registrations.stripe_payment_intent_id (NoPI = null)    (M1:141)
    dbRefund,    \* registrations.amount_refunded_cents: 0 none,1 partial,2 full (M1:132-136)
    timeUp,      \* now() > registrations.expires_at                        (M1:145)
    pc,          \* POST /api/register progress for the attempt that owns row r
    csOpen,      \* Stripe Checkout Session for row r is open/payable
    url,         \* the checkout URL reached the client
    charges,     \* set of <<r, pi>>: real Stripe charges on the connected account
    stRefund,    \* Stripe-side cumulative refund on charge <<r, r>>: 0/1/2
    events,      \* Stripe events emitted (each may be delivered any number of times)
    ledger,      \* onzio.stripe_events ids (permanent)
    nSubmits,
    nextId,
    lastAct      \* history variable for action properties

regVars == <<status, recovery, dbSession, dbPI, dbRefund>>
vars == <<status, recovery, dbSession, dbPI, dbRefund, timeUp, pc, csOpen, url,
          charges, stRefund, events, ledger, nSubmits, nextId, lastAct>>

NoAct == [kind |-> "none", r |-> 0, id |-> 0, dup |-> FALSE, repeat |-> FALSE]

Init ==
    /\ status    = [r \in Regs |-> "none"]
    /\ recovery  = [r \in Regs |-> FALSE]
    /\ dbSession = [r \in Regs |-> FALSE]
    /\ dbPI      = [r \in Regs |-> NoPI]
    /\ dbRefund  = [r \in Regs |-> 0]
    /\ timeUp    = [r \in Regs |-> FALSE]
    /\ pc        = [r \in Regs |-> "idle"]
    /\ csOpen    = [r \in Regs |-> FALSE]
    /\ url       = [r \in Regs |-> FALSE]
    /\ charges   = {}
    /\ stRefund  = [r \in Regs |-> 0]
    /\ events    = {}
    /\ ledger    = {}
    /\ nSubmits  = 0
    /\ nextId    = 1
    /\ lastAct   = NoAct

Act(k, r) == [NoAct EXCEPT !.kind = k, !.r = r]

-----------------------------------------------------------------------------
(* POST /api/register                                                      *)
-----------------------------------------------------------------------------

(* Submit / retry / double submit. The route takes no idempotency key and  *)
(* generates a fresh status token per request (app/api/register/route.ts:  *)
(* 40-46, 132-144); create_pending_registration inserts unconditionally    *)
(* (M2:308-332); the table has no uniqueness over form+registrant+         *)
(* submission (M1:120-185, unique only on id, status_token_hash,           *)
(* stripe_checkout_session_id). Hence every attempt is a new pending row.  *)
Submit ==
    /\ nSubmits < MaxAttempts
    /\ LET r == nSubmits + 1 IN
         /\ status' = [status EXCEPT ![r] = "pending"]
         /\ pc'     = [pc EXCEPT ![r] = "created"]
         /\ nSubmits' = r
         /\ lastAct' = Act("submit", r)
    /\ UNCHANGED <<recovery, dbSession, dbPI, dbRefund, timeUp, csOpen, url,
                   charges, stRefund, events, ledger, nextId>>

(* Read expires_at of a still-pending row (lib/registration-service.ts:    *)
(* 177-191), build params (route.ts:172-186; Session expires 5 min before  *)
(* the row, lib/registration-checkout.ts:64-75), create the Session        *)
(* (route.ts:187-192). Idempotency key is per registration id             *)
(* (lib/registration-checkout.ts:147), so it never dedupes across attempts.*)
CreateSession(r) ==
    /\ pc[r] = "created"
    /\ status[r] = "pending"
    /\ ~timeUp[r]
    /\ pc'     = [pc EXCEPT ![r] = "session"]
    /\ csOpen' = [csOpen EXCEPT ![r] = TRUE]
    /\ lastAct' = Act("createSession", r)
    /\ UNCHANGED <<status, recovery, dbSession, dbPI, dbRefund, timeUp, url,
                   charges, stRefund, events, ledger, nSubmits, nextId>>

(* Any throw before the Session exists (cutoff, Stripe error, Connect not  *)
(* ready): catch block expires the row best-effort (route.ts:216-219 ->    *)
(* expire_registration M1:805-809; `.catch(() => undefined)` so the expire *)
(* itself may silently fail and leave the row pending).                    *)
CreateSessionFail(r) ==
    /\ pc[r] = "created"
    /\ pc' = [pc EXCEPT ![r] = "failed"]
    /\ \E expireOk \in BOOLEAN :
         status' = [status EXCEPT ![r] =
                      IF expireOk /\ status[r] = "pending" THEN "expired" ELSE status[r]]
    /\ lastAct' = Act("createSessionFail", r)
    /\ UNCHANGED <<recovery, dbSession, dbPI, dbRefund, timeUp, csOpen, url,
                   charges, stRefund, events, ledger, nSubmits, nextId>>

(* attach_registration_checkout succeeds: row pending and unexpired        *)
(* (M1:723-743), session id stored (M1:752-755); route returns checkoutUrl *)
(* (route.ts:194-215). The HTTP response may still be lost on the way to   *)
(* the client, so url' is nondeterministic.                                *)
AttachOk(r) ==
    /\ pc[r] = "session"
    /\ status[r] = "pending"
    /\ ~timeUp[r]
    /\ dbSession' = [dbSession EXCEPT ![r] = TRUE]
    /\ pc' = [pc EXCEPT ![r] = "done"]
    /\ \E got \in BOOLEAN : url' = [url EXCEPT ![r] = got]
    /\ lastAct' = Act("attachOk", r)
    /\ UNCHANGED <<status, recovery, dbPI, dbRefund, timeUp, csOpen,
                   charges, stRefund, events, ledger, nSubmits, nextId>>

(* attach_registration_checkout failure (route.ts:194-210). The RPC may    *)
(* have committed before the error surfaced (dbCommitted). Route expires   *)
(* the Session best-effort (route.ts:202-208, `.catch`) and then the row   *)
(* best-effort (route.ts:216-219, `.catch`). The URL is never returned.    *)
AttachFail(r) ==
    /\ pc[r] = "session"
    /\ pc' = [pc EXCEPT ![r] = "failed"]
    /\ \E dbCommitted \in BOOLEAN, csExpireOk \in BOOLEAN, rowExpireOk \in BOOLEAN :
         /\ dbSession' = [dbSession EXCEPT ![r] =
                            dbSession[r] \/ (dbCommitted /\ status[r] = "pending" /\ ~timeUp[r])]
         /\ csOpen' = [csOpen EXCEPT ![r] = csOpen[r] /\ ~csExpireOk]
         /\ status' = [status EXCEPT ![r] =
                         IF rowExpireOk /\ status[r] = "pending" THEN "expired" ELSE status[r]]
    /\ lastAct' = Act("attachFail", r)
    /\ UNCHANGED <<recovery, dbPI, dbRefund, timeUp, url,
                   charges, stRefund, events, ledger, nSubmits, nextId>>

-----------------------------------------------------------------------------
(* Time, Stripe customer actions, Stripe events                            *)
-----------------------------------------------------------------------------

(* Wall clock passes expires_at (24h default, M1:145). The Stripe Session  *)
(* already expired 5 min earlier (lib/registration-checkout.ts:64-75).     *)
Tick(r) ==
    /\ status[r] # "none"
    /\ ~timeUp[r]
    /\ timeUp' = [timeUp EXCEPT ![r] = TRUE]
    /\ csOpen' = [csOpen EXCEPT ![r] = FALSE]
    /\ lastAct' = Act("tick", r)
    /\ UNCHANGED <<status, recovery, dbSession, dbPI, dbRefund, pc, url,
                   charges, stRefund, events, ledger, nSubmits, nextId>>

NewEvent(kind, r, p, late, amt, dupOf) ==
    [id |-> nextId, kind |-> kind, r |-> r, pi |-> p, late |-> late,
     amt |-> amt, dupOf |-> dupOf]

(* Checkout complete on time: customer pays a URL they hold on an open     *)
(* Session; Stripe creates the charge and checkout.session.completed.      *)
Pay(r) ==
    /\ nextId <= MaxEvents
    /\ url[r] /\ csOpen[r] /\ ~timeUp[r]
    /\ <<r, r>> \notin charges
    /\ charges' = charges \cup {<<r, r>>}
    /\ csOpen'  = [csOpen EXCEPT ![r] = FALSE]
    /\ events'  = events \cup {NewEvent("complete", r, r, FALSE, 0, 0)}
    /\ nextId'  = nextId + 1
    /\ lastAct' = Act("pay", r)
    /\ UNCHANGED <<status, recovery, dbSession, dbPI, dbRefund, timeUp, pc, url,
                   stRefund, ledger, nSubmits>>

(* Checkout complete late: the event's Stripe `created` is more than 15    *)
(* minutes after expires_at (the branch at M3:84). Given the 5-minute      *)
(* Session margin this needs >20 min of clock disagreement; modeled because*)
(* the code explicitly handles it.                                         *)
PayLate(r) ==
    /\ AllowLate
    /\ nextId <= MaxEvents
    /\ url[r] /\ csOpen[r]
    /\ <<r, r>> \notin charges
    /\ charges' = charges \cup {<<r, r>>}
    /\ csOpen'  = [csOpen EXCEPT ![r] = FALSE]
    /\ timeUp'  = [timeUp EXCEPT ![r] = TRUE]
    /\ events'  = events \cup {NewEvent("complete", r, r, TRUE, 0, 0)}
    /\ nextId'  = nextId + 1
    /\ lastAct' = Act("payLate", r)
    /\ UNCHANGED <<status, recovery, dbSession, dbPI, dbRefund, pc, url,
                   stRefund, ledger, nSubmits>>

(* Club refunds in Stripe (partial = 1, full = 2). charge.refunded carries *)
(* the cumulative charge.amount_refunded (app/api/stripe/connect-webhook/  *)
(* route.ts:184-211).                                                      *)
StripeRefund(r, amt) ==
    /\ nextId <= MaxEvents
    /\ <<r, r>> \in charges
    /\ stRefund[r] < amt
    /\ stRefund' = [stRefund EXCEPT ![r] = amt]
    /\ events'   = events \cup {NewEvent("refund", r, r, FALSE, amt, 0)}
    /\ nextId'   = nextId + 1
    /\ lastAct'  = Act("stripeRefund", r)
    /\ UNCHANGED <<status, recovery, dbSession, dbPI, dbRefund, timeUp, pc, csOpen,
                   url, charges, ledger, nSubmits>>

(* Late flag of a duplicate completion respects AllowLate:                 *)
(*   DupLateChoices == IF AllowLate THEN BOOLEAN ELSE {FALSE}              *)
(* The duplicate is a NEW Stripe event with its own `created` timestamp,   *)
(* so when AllowLate is TRUE it may be late independently of the original: *)
(* an on-time original (already applied, row paid/refunded) can be         *)
(* followed by a late duplicate. This matters because the late branch      *)
(* (M3:84-100) is checked BEFORE the paid/refunded branch (M3:102-115),    *)
(* so a new-id late completion flags a paid or refunded row. Copying       *)
(* e.late (the earlier model) made that unreachable. BOOLEAN also allows   *)
(* an on-time duplicate of a late original (an over-approximation). When   *)
(* AllowLate is FALSE, a duplicate cannot be late either, so late events   *)
(* are fully switched off.                                                 *)
DupLateChoices ==
    IF AllowLate THEN BOOLEAN ELSE {FALSE}

(* Duplicate completion under a NEW event id, same PI (environment         *)
(* over-approximation; same-id redelivery is just Deliver again).          *)
DupSamePI(e) ==
    /\ AllowDupSamePI
    /\ nextId <= MaxEvents
    /\ e \in events /\ e.kind = "complete" /\ e.dupOf = 0 /\ e.pi = e.r
    /\ \E late \in DupLateChoices :
         /\ events' = events \cup {NewEvent("complete", e.r, e.pi, late, 0, e.id)}
    /\ nextId' = nextId + 1
    /\ lastAct' = Act("dupSamePI", e.r)
    /\ UNCHANGED <<status, recovery, dbSession, dbPI, dbRefund, timeUp, pc, csOpen,
                   url, charges, stRefund, ledger, nSubmits>>

(* Completion for the same session carrying a DIFFERENT PI (a PI implies a *)
(* real charge, so this adds one). Late flag chosen as in DupSamePI.       *)
DupDiffPI(e) ==
    /\ AllowDupDiffPI
    /\ nextId <= MaxEvents
    /\ e \in events /\ e.kind = "complete" /\ e.dupOf = 0 /\ e.pi = e.r
    /\ LET p == e.r + MaxAttempts IN
         /\ <<e.r, p>> \notin charges
         /\ charges' = charges \cup {<<e.r, p>>}
         /\ \E late \in DupLateChoices :
              /\ events' = events \cup {NewEvent("complete", e.r, p, late, 0, e.id)}
    /\ nextId' = nextId + 1
    /\ lastAct' = Act("dupDiffPI", e.r)
    /\ UNCHANGED <<status, recovery, dbSession, dbPI, dbRefund, timeUp, pc, csOpen,
                   url, stRefund, ledger, nSubmits>>

-----------------------------------------------------------------------------
(* Expiry cron: GET /api/cron/registration-expiry                          *)
(* app/api/cron/registration-expiry/route.ts:24-25 -> lib/registration-    *)
(* service.ts:234-255 (pending AND expires_at < now) -> expire_registration*)
(* M1:805-809 (only WHERE status = 'pending'; flag untouched).             *)
-----------------------------------------------------------------------------
Cron(r) ==
    /\ status[r] = "pending" /\ timeUp[r]
    /\ status' = [status EXCEPT ![r] = "expired"]
    /\ lastAct' = Act("cron", r)
    /\ UNCHANGED <<recovery, dbSession, dbPI, dbRefund, timeUp, pc, csOpen, url,
                   charges, stRefund, events, ledger, nSubmits, nextId>>

-----------------------------------------------------------------------------
(* Webhook: POST /api/stripe/connect-webhook                               *)
-----------------------------------------------------------------------------
RowWithPI(p) == {r \in Regs : dbPI[r] = p}

(* Was some earlier completion event for the same <<r, pi>> already        *)
(* applied (row paid with that PI)? Used only by lastAct.repeat.           *)
AlreadyApplied(e) == dbPI[e.r] = e.pi /\ status[e.r] \in {"paid", "refunded"}

Deliver(e) ==
  /\ e \in events
  /\ IF e.id \in ledger
     THEN \* Redelivery of a recorded event: route.ts:111-113 short-circuits;
          \* the RPC's ON CONFLICT DO NOTHING is the race backstop (M3:50-60, M3:166-176).
          /\ lastAct' = [kind |-> "deliver", r |-> e.r, id |-> e.id, dup |-> TRUE,
                         repeat |-> FALSE]
          /\ UNCHANGED <<regVars, ledger>>
     ELSE
       /\ ledger' = ledger \cup {e.id}
       /\ lastAct' = [kind |-> "deliver", r |-> e.r, id |-> e.id, dup |-> FALSE,
                      repeat |-> (e.kind = "complete" /\ AlreadyApplied(e))]
       /\ IF e.kind = "complete" THEN
            IF ~dbSession[e.r]
            THEN \* route.ts:151-166 requires stored session id == session.id;
                 \* ContractError -> record_stripe_rejection (route.ts:235-255)
                 UNCHANGED regVars
            ELSE IF e.late
            THEN \* M3:84-100: late branch is checked BEFORE the paid/refunded
                 \* branch and regardless of status; sets the flag, leaves status
                 \* and stripe_payment_intent_id untouched.
                 /\ recovery' = [recovery EXCEPT ![e.r] = TRUE]
                 /\ UNCHANGED <<status, dbSession, dbPI, dbRefund>>
            ELSE IF status[e.r] \in {"paid", "refunded"}
            THEN \* M3:102-115: same PI -> ignored ALREADY_PAID; other PI ->
                 \* rejected PAYMENT_INTENT_MISMATCH.
                 UNCHANGED regVars
            ELSE \* status in {pending, expired} (M3:71 admits 'expired'):
                 \* M3:117-123 -> paid, record PI.
                 /\ status' = [status EXCEPT ![e.r] = "paid"]
                 /\ dbPI'   = [dbPI EXCEPT ![e.r] = e.pi]
                 /\ UNCHANGED <<recovery, dbSession, dbRefund>>
          ELSE \* charge.refunded
            IF RowWithPI(e.pi) = {}
            THEN \* route.ts:190-202: lookup by stripe_payment_intent_id finds
                 \* nothing -> REGISTRATION_REFUND_MISMATCH rejection recorded.
                 UNCHANGED regVars
            ELSE LET r == CHOOSE x \in RowWithPI(e.pi) : TRUE IN
              IF status[r] \notin {"paid", "refunded"} \/ e.amt < dbRefund[r]
              THEN UNCHANGED regVars                       \* M3:184-196
              ELSE \* M3:198-204: ANY positive refund -> status 'refunded'.
                   /\ status'   = [status EXCEPT ![r] = "refunded"]
                   /\ dbRefund' = [dbRefund EXCEPT ![r] = e.amt]
                   /\ UNCHANGED <<recovery, dbSession, dbPI>>
  /\ UNCHANGED <<timeUp, pc, csOpen, url, charges, stRefund, events, nSubmits, nextId>>

-----------------------------------------------------------------------------
(* One top-level disjunct per action so TLC labels each trace step with    *)
(* the action name (DeliverAny, DupSamePIAny, DupDiffPIAny, ...)           *)
(* instead of "Next".                                                      *)
(* TLC names `\E x \in S : Op(x)` as Op only when S is a constant set.
   `events` is a variable, so the Deliver/Dup* disjuncts need named
   wrappers or TLC labels those steps "Next". *)
DeliverAny   == \E e \in events : Deliver(e)
DupSamePIAny == \E e \in events : DupSamePI(e)
DupDiffPIAny == \E e \in events : DupDiffPI(e)

Next ==
    \/ Submit
    \/ \E r \in Regs : CreateSession(r)
    \/ \E r \in Regs : CreateSessionFail(r)
    \/ \E r \in Regs : AttachOk(r)
    \/ \E r \in Regs : AttachFail(r)
    \/ \E r \in Regs : Tick(r)
    \/ \E r \in Regs : Pay(r)
    \/ \E r \in Regs : PayLate(r)
    \/ \E r \in Regs : Cron(r)
    \/ \E r \in Regs, amt \in {1, 2} : StripeRefund(r, amt)
    \/ DeliverAny
    \/ DupSamePIAny
    \/ DupDiffPIAny

DeliverId(i) == \E e \in events : e.id = i /\ e.id \notin ledger /\ Deliver(e)

(* Fairness only on system-side steps: the route finishing, time passing,  *)
(* the cron running, and Stripe eventually delivering every event. No      *)
(* fairness on customer or club choices (pay, refund, retry).              *)
Fairness ==
    /\ \A r \in Regs :
         /\ WF_vars(CreateSession(r) \/ CreateSessionFail(r))
         /\ WF_vars(AttachOk(r) \/ AttachFail(r))
         /\ WF_vars(Tick(r))
         /\ WF_vars(Cron(r))
    /\ \A i \in EventIds : WF_vars(DeliverId(i))

Spec == Init /\ [][Next]_vars /\ Fairness

-----------------------------------------------------------------------------
(* Properties                                                              *)
-----------------------------------------------------------------------------
TypeOK ==
    /\ status    \in [Regs -> Statuses]
    /\ recovery  \in [Regs -> BOOLEAN]
    /\ dbSession \in [Regs -> BOOLEAN]
    /\ dbPI      \in [Regs -> {NoPI} \cup PIs]
    /\ dbRefund  \in [Regs -> 0..2]
    /\ pc        \in [Regs -> PCs]
    /\ charges   \subseteq (Regs \X PIs)
    /\ ledger    \subseteq EventIds

(* Inv 2: at most one paid registration per form submission. *)
AtMostOnePaidPerSubmission ==
    Cardinality({r \in Regs : status[r] = "paid"}) <= 1

(* Stronger money form of Inv 2: at most one charge per form submission. *)
AtMostOneChargePerSubmission == Cardinality(charges) <= 1

(* Hole 1 probe: double submit creates at most one pending row. *)
AtMostOnePendingPerSubmission ==
    Cardinality({r \in Regs : status[r] = "pending"}) <= 1

(* Inv 3: refunded is terminal (status never leaves 'refunded'). *)
RefundedTerminal ==
    [][\A r \in Regs : status[r] = "refunded" => status'[r] = "refunded"]_vars

(* Inv 3, strict: a refunded record is frozen except the cumulative refund *)
(* amount growing (no flag/PI/session change).                             *)
RefundedFrozen ==
    [][\A r \in Regs : status[r] = "refunded" =>
         /\ status'[r] = "refunded"
         /\ recovery'[r] = recovery[r]
         /\ dbPI'[r] = dbPI[r]
         /\ dbRefund'[r] >= dbRefund[r]]_vars

(* Inv 4a: redelivering an already-recorded event changes no row. *)
DuplicateDeliveryIdempotent ==
    [][(lastAct'.kind = "deliver" /\ lastAct'.dup) => UNCHANGED regVars]_vars

(* Inv 4b: a second completion event (new id) for a charge that is already *)
(* applied to its row changes no row.                                      *)
DuplicateChargeIdempotent ==
    [][(lastAct'.kind = "deliver" /\ lastAct'.repeat) => UNCHANGED regVars]_vars

(* Hole 2 probe: the recovery flag is never cleared (expected to HOLD,     *)
(* which confirms the hole).                                               *)
RecoveryNeverCleared ==
    [][\A r \in Regs : recovery[r] => recovery'[r]]_vars

(* Behavior probe (expected to be violated, gives a witness): expired row  *)
(* becomes paid.                                                           *)
NoExpiredToPaid ==
    [][\A r \in Regs : status[r] = "expired" => status'[r] # "paid"]_vars

(* Behavior probe: refunded only after a full refund. *)
RefundedMeansFull ==
    \A r \in Regs : status[r] = "refunded" => dbRefund[r] = 2

(* A charge is resolved when its row records that PI, is paid/refunded,    *)
(* carries no recovery flag, and reflects Stripe's refund amount.          *)
StripeRefundOf(r, p) == IF p = r THEN stRefund[r] ELSE 0
Resolved(r, p) ==
    /\ dbPI[r] = p
    /\ status[r] \in {"paid", "refunded"}
    /\ ~recovery[r]
    /\ dbRefund[r] = StripeRefundOf(r, p)

(* Inv 1 (liveness): every Stripe charge eventually maps to a resolved     *)
(* record under fairness of every system step.                             *)
EveryChargeResolves ==
    \A r \in Regs, p \in PIs : (<<r, p>> \in charges) ~> Resolved(r, p)

(* Inv 1b (liveness): the recovery flag has an exit. *)
RecoveryHasExit ==
    \A r \in Regs : recovery[r] ~> ~recovery[r]

(* Inv 1c (safety form, no fairness needed): no charge is ever stuck on a  *)
(* flagged row. Violation = a state with a flagged, charged row.           *)
NoFlaggedCharge ==
    \A r \in Regs : (recovery[r] => \A p \in PIs : <<r, p>> \notin charges)

(* Attach-failure probe: a charge only ever exists on a row whose session  *)
(* id was stored.                                                          *)
ChargeOnlyOnAttachedRow ==
    \A c \in charges : dbSession[c[1]]
=============================================================================
