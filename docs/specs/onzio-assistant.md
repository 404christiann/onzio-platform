# Onzio assistant (Plan 2, v1)

> The guided picker described here was replaced by the typed chat ([onzio-assistant-chat.md](onzio-assistant-chat.md), C2).
> The change objects, card, log, Apply, Undo and history are as described.

Status: decisions settled, waiting for approval to merge. Written against `main` at `2fcb7387` (#309).
This document changes no code. Nothing in it is built yet, except where it says "today".

## What it is

Staff ask for a change to a sign-up form. The server shows a change card with old and new values side by
side. Staff press Apply, and can press Undo afterwards. There is no AI in v1.

Typing or saying a request to an AI is Plan 3, in [onzio-assistant-chat.md](onzio-assistant-chat.md).

## Rules

1. **No form is written before Apply.** A preview adds one row to the assistant's own log and touches no form.
2. **The assistant calls the app layer only, never a database RPC.** The app layer calls the RPCs. See
   [Layers](#layers).
3. **Every change goes through the existing form RPCs with `expected_revision`.** The assistant gets no form
   write path of its own.
4. **The server computes the card** from the form as it is now. The browser never sends old values, new
   revisions or a diff.
5. **A stale change is never retried by itself.** On `PT409` staff get a fresh card and decide again.
6. **Undo never wipes a later edit.** It works only while the form is still at the revision Apply produced.
7. **Undo needs an explicit confirm whenever the restored form could be public, now or later.** The server checks
   it.
8. **The log is append-only.**
9. **Owners and admins only, with a fresh session.**

## Scope

| In v1 | Not in v1 |
| --- | --- |
| Title and link (`slug`) | Waiver text |
| Prices | Club ways to pay (creating, editing, turning off) |
| Capacity | Programs and tryouts |
| Questions | Site text (comes next) |
| Attached waivers | Payments, refunds, cancelling a sign-up |
| Payment choices: which club ways to pay the form offers | Description, form kind, who can sign up |
| Open, close, archive | Creating a form |
| New open and close dates | Anything written by AI (Plan 3) |

## What exists today

| Need | Already there |
| --- | --- |
| Checked writes | `save_form`, `publish_form`, `close_form`, `archive_form`, `restore_form_snapshot` require `expected_revision`; direct table writes are refused |
| Safe retries | A receipt per operation id, with a hash of the request. Same id and content returns the first answer; other content raises `IDEMPOTENCY_CONFLICT` |
| Undo material | `onzio_private.form_snapshots` keeps the whole form at every revision |
| App functions | `saveForm`, `changeFormLifecycle`, `restoreFormSnapshot`, `loadFormDetail` in `lib/signups/forms-service.ts` |
| Rules shared with the builder | `validateFormDraft`, `buildSaveFormRequest`, `enforceCappedFormMethods`, `publishChecklist` in `lib/signups/forms-schema.ts` |
| Access gate | `requireSignupsAdminAuthorization` in `lib/signups/admin-auth.ts` |
| Replay blocked | Session replay is off on `/admin/signups/**` |

Missing: open and close dates, the action log, the change objects and card, and one shared app function per
write. Today error mapping and `revalidateClub` sit in each route handler, so calling the service functions
alone would leave public pages stale.

## Layers

```
assistant UI            app/admin/(protected)/signups/(builder)/assistant
assistant routes        app/api/admin/signups/assistant/**
assistant core          lib/assistant/**                     no database client, no .rpc(, no .from(
------------------------------------------------------------------------------------------------
app layer               lib/signups/form-mutations.ts        new: one function per form write
                        lib/signups/forms-service.ts         reads and RPC wrappers
                        lib/signups/assistant-log-service.ts new: log reads and writes
------------------------------------------------------------------------------------------------
database                onzio.* RPCs, with expected_revision and an operation id
```

"Apply calls only the existing RPCs" and "app layer only" fit together: the assistant calls an app function,
and that function calls the existing RPC. The builder's route handlers call the same function, so the two
cannot drift apart.

`form-mutations.ts` holds, for save, publish, close, archive and restore: validation, the RPC call, error
mapping and `revalidateClub`. The routes keep authorization and parsing the request.

An architecture test fails if a file in the assistant core or routes imports a Supabase client, calls `.rpc(`
or `.from(`, or imports the RPC wrappers in `forms-service.ts`. It may import that file's reads.

## Change objects

The picker produces these in v1. In Plan 3 the AI must produce the same objects, and everything after this
point stays the same.

```ts
type AssistantChange =
  | { version: 1; formId: string; kind: "settings"; set: SettingsChange[] } // 1 to 20 items
  | { version: 1; formId: string; kind: "open" | "close" | "archive" };

type SettingsChange =
  | { field: "title"; value: string }
  | { field: "slug"; value: string }
  | { field: "capacity"; value: number | null }
  | { field: "price.add"; label: string; amountCents: number }
  | { field: "price.update"; priceId: string; label?: string; amountCents?: number; active?: boolean }
  | { field: "price.remove"; priceId: string }
  | { field: "question.add"; label: string; type: FieldType; options?: string[]; required: boolean; scope: ParticipantScope; toIndex?: number }
  | { field: "question.update"; key: string; label?: string; options?: string[]; required?: boolean; scope?: ParticipantScope }
  | { field: "question.remove"; key: string }
  | { field: "question.move"; key: string; toIndex: number }
  | { field: "waivers"; waiverIds: string[] }
  | { field: "paymentMethods"; methodIds: string[] }
  | { field: "openDate"; value: string | null }   // "YYYY-MM-DD", the club's calendar
  | { field: "closeDate"; value: string | null };
```

- The schema is strict: an unknown key or field is refused.
- The club never appears in the object. It comes from the request host, as everywhere else.
- **One card is one form and one RPC call.** Several settings fit on one card because `save_form` saves them
  together. "Change the price and open it" is two cards: two RPC calls cannot succeed or fail as one.
- A change that leaves the form as it is gets "Nothing to change" and no log row.
- Price and way-to-pay changes on a form that does not take payment are refused with "Turn on payment in the form
  builder first". `buildSaveFormRequest` drops prices from a free form, so they would otherwise vanish quietly.
- Core questions (`is_core`) cannot be removed. The public form needs a name and an email.

## Preview

1. Authorize, then load the form with `loadFormDetail`.
2. Apply the change to the loaded draft and run the builder's own validation and rules.
3. Build the exact RPC request. For settings that is the full `save_form` request at the loaded revision.
4. Compute the card by comparing the loaded form with **that request**, not with what staff asked for, so side
   effects show up.
5. Store the request, the change, the RPC request, the card and `before_revision`. The database makes two new
   operation ids, one for Apply and one for Undo. Return the card and the action id.

A card with a failed publish check is returned without an action id and is not stored: there is nothing to apply.

If someone saves between the reads in step 1, the card could mix two versions. The form row, with its revision,
is read first, so Apply then fails with `PT409` instead of saving the mix.

### What the card must say

| Situation | On the card |
| --- | --- |
| Any change | Form title, each changed setting, old value, new value |
| Price changed | People who already signed up keep the price they signed up with |
| Price removed while sign-ups use it | It is turned off, not deleted |
| Link changed | The old link stops working straight away, printed links and emails included |
| Capacity below spots taken | "14 of 10 spots are taken. No one is removed; no one new can sign up." |
| Capacity added to a paid form | Which ways to pay are dropped, because a capped paid form takes Stripe only |
| Question removed | Existing answers are kept |
| Open | The publish checklist. A failed check blocks Apply and says what to fix |
| Dates changed | The first and last day families can sign up, with the time zone named |
| Dates changed after the close date has passed | The form stays closed. Opening it again is a separate card |
| Close or archive | Families can no longer sign up. Unpaid sign-ups can still pay, as today |

The spots count is read at preview and can be out of date by Apply. It informs staff; the database enforces
capacity.

## Apply

The browser sends the action id and nothing else.

1. Authorize with `requireContentMutation: true`. Only the person who made the preview can apply it.
2. Load the action. If it is already applied, return that result.
3. Call the matching `form-mutations.ts` function with the **stored** request, revision and operation id.
4. Record the outcome.

| Result | What staff see | Log |
| --- | --- | --- |
| Success | "Done", with Undo | `applied` |
| `REVISION_CONFLICT` | "This form changed since the preview", and a fresh card for the same change | `conflicted`, plus a new action with `previewed` |
| Same change impossible now, such as an archived form | The reason, and no card | `conflicted` |
| Rule refused, such as `FORM_WAIVER_UNPUBLISHED` | The reason | none; the action stays `previewed` |
| Timeout or lost connection | "We couldn't confirm this. Check again" sends the same action id | whatever the retry finds |

The stored operation id makes the last row safe. If the first call did succeed, the retry gets its receipt and
does not write twice.

## Undo

Undo calls `restoreFormSnapshot` through the app layer, with `before_revision` as the target, the action's
`after_revision` as `expected_revision`, and the stored undo operation id. Any owner or admin of the club can
undo.

- **The form changed since:** the RPC refuses with `PT409`. Nothing is written, and staff are offered a new
  preview. A scheduled close counts as a change.
- **Only the latest change can be undone.** After changes A and B, undoing B creates a new revision, so A can
  no longer be undone from the assistant. Version history in the builder still can.
- **The restored form could be public, now or later:** the server answers `REOPEN_CONFIRMATION_REQUIRED` until the
  request carries `confirmReopen: true`. It asks whenever the version being restored is open and not archived, and
  its status, archived state, `opens_at` or `closes_at` differs from the form as it is now, or it has a higher spot
  limit or none. Raising the limit reopens a full form, and a form can fill up at any moment.
  - This covers an immediate reopen and a restored future `opens_at`, which would make the form public later.
  - It does not matter whether families could sign up at that moment. A form whose linked program is closed still
    needs the confirm, because it can go public when the program reopens.
  - Undoing a title change on an open form asks nothing: the form was public before and stays so.
  - The check reads only the form and its snapshot, so it cannot go stale: the restore runs only at the revision
    that was checked.
- **The restored version's own `closes_at` has passed:** the settings come back but the form stays closed, so it
  cannot become public. Staff are told that instead of being asked to confirm.
- **The old link was taken:** if another form now uses it, the RPC refuses with `FORM_SLUG_TAKEN`. Nothing is
  written, and staff are told which link is in use and offered a new preview.
- **An open form must still be publishable.** If a waiver was archived meanwhile, the RPC refuses and staff see
  why.
- **One difference can remain:** a price the change added, and a family has since used, is turned off rather
  than deleted.
- Undo never touches sign-ups, answers, signatures or payments.

## Action log

Two tables, so that nothing is ever updated.

**`onzio.assistant_actions`**, one row per preview:

| Column | Notes |
| --- | --- |
| `club_id`, `id` | Primary key `(club_id, id)` |
| `form_id` | Foreign key `(club_id, form_id)` to `onzio.forms`, on delete cascade |
| `actor_id` | From `auth.uid()`, never from the request |
| `request` | What staff asked for: the source (`picker` in v1) and the choices they made, as structured data. No typed search text |
| `change` | The change object the server built from the request |
| `rpc_request`, `card` | The exact RPC request and the card as shown |
| `before_revision` | |
| `apply_operation_id`, `undo_operation_id` | Unique per club |
| `created_at` | |

**`onzio.assistant_action_events`**, one row per status:

| Column | Notes |
| --- | --- |
| `club_id`, `action_id`, `status` | Primary key, so recording a status twice changes nothing. Foreign key `(club_id, action_id)`, on delete cascade, which the archived-club purge needs |
| `status` | `previewed`, `applied`, `undone`, `conflicted` |
| `after_revision` | Set on `applied` and `undone` |
| `actor_id`, `created_at` | Who did it and when. See [Log RPCs](#log-rpcs) |

The current status is the latest event. The first `previewed` event is written with the action, in one
transaction.

- Row-level security: owners and admins read their own club's rows. No role except the RPC owner can write.
- Update, delete and truncate are refused by the existing append-only trigger function. Only the archived-club
  purge can delete.
- **No free text.** These rows cannot be erased while a club is active, so they hold only choices and form
  settings, the same kind of content `form_snapshots` already keeps. Text typed into the picker's search is never
  sent or stored. If Plan 3 wants to keep what staff typed to the AI, it needs its own store that can be erased.
- The rows never go to analytics, server logs or error reports.

### Log RPCs

Called only by `assistant-log-service.ts`. They never write a form.

- **`create_assistant_action`** checks editor access and that a snapshot exists at `before_revision`, so an
  action that could not be undone is refused at preview.
- **`record_assistant_outcome`** does not trust its caller. For `applied` and `undone` it finds the receipt for
  the stored operation id and checks its action and `request_hash`. For `applied` the hash must match the stored
  `rpc_request`. For `undone` the request is rebuilt from `form_id`, `before_revision` as the target and the
  `applied` event's `after_revision` as the expected revision. No matching receipt, no event. It then takes:
  - `after_revision` from the receipt's response
  - `actor_id` from the form snapshot at `after_revision`, which the form RPC saved with the person who made the
    change
  - `created_at` from the receipt

  So a repaired event names the right person and time, whoever triggers the repair. For `conflicted` it requires
  that there is no Apply receipt and that the form has moved past `before_revision`; the actor is the caller.

- **`sync_assistant_actions`** records one club's missing events from their receipts, when staff open the history.
  The history lists the last 50 cards that were applied or met a conflict. Cards nobody applied are left out.
- **`read_form_version`** returns what decides whether families can sign up (link, status, dates, spot limit) at one saved
  revision. Undo needs it for the confirm. The snapshots are in a schema the API does not serve, so the app cannot
  read the table. It is called from `forms-service.ts`, with the other form reads.
- **`list_form_versions`** returns the newest 50 saved revisions of a form, for the builder's version history. That
  panel used to read the table through the API and never loaded, for the same reason.

### If the server stops between the write and the log

The form write and its log event are two calls, a direct result of the app-layer rule. The gap closes itself,
because the receipt is saved in the same transaction as the form:

1. A retry, an Undo, or opening the assistant's history records any missing event from its receipt.
2. A daily sweep, `reconcile_assistant_actions`, does the same for anything left. It is idempotent.

So an event can be late but never wrong, and the form is never written twice.

## Open and close dates

New nullable `timestamptz` columns on `onzio.forms`: `opens_at` and `closes_at`. Do not confuse `closes_at`, when the
form is due to close, with the existing `closed_at`, when it was really closed.

- **Staff pick whole days; the database stores instants.** One server function in the app layer turns a date and
  the club's time zone into an instant, daylight saving included. The browser sends the date only.
  - `opens_at` is the first moment of the open date.
  - `closes_at` is the end of the close date, stored as the first moment of the next day. "Closes March 14" takes
    sign-ups until March 15 begins, so a form takes them while `opens_at <= now() < closes_at`.
  - The screens turn `closes_at` back into "through March 14". Adding a time of day later needs no schema change.
- **A save that does not touch a date leaves the stored instant alone,** and never computes a new one. The browser
  sends a date only when staff changed it, and `save_form` keeps what is stored when the key is missing.
- **If a club's time zone is corrected later,** by the operator script or by the one-time setting from the owner's
  browser, existing `opens_at` and `closes_at` values stay the same moments.
  - They are not recomputed. That would change forms with no person, revision or Undo behind it, and could open or
    close a form by surprise.
  - A stored moment may then no longer be midnight for the club. The builder and the card show its real date and
    time, such as "March 15, 3:00 AM Eastern", and ask staff to pick the day again. Picking it computes the
    instant in the new zone as a normal, undoable change.
  - The operator script that changes a club's time zone lists that club's forms with an open or close date still
    to come, so they can be checked.
- **The dates limit a form that is open; they never open a draft.** Staff publish the form and it starts taking
  sign-ups on its open date. Nothing goes public without a person pressing Open.
- **`submit_signup` refuses at `closes_at`, whether or not `close_due_forms` has run.** It calls `form_accepting`
  under the form's lock, and `form_accepting` returns false before `opens_at` and from `closes_at` on. The public
  form page asks the same function. If the cron never ran again, no form would take a sign-up after its close date.
- **The cron only updates the stored status.** It never decides who can sign up. The repository's docs put Vercel on Hobby, where crons run once a day, so up to a day
  can pass before the stored status changes. `close_due_forms` takes each form's lock, checks again that it is
  open and due, then sets `status = 'closed'` and `closed_at = closes_at`, adds one revision and saves
  a snapshot with no actor. A second run finds nothing to do.
- **Who can run it:** the route checks `CRON_SECRET` as a bearer token, like the other `/api/cron/*` routes, and
  answers 401 without it. It calls the RPC with the service-role client. Only `service_role` can execute
  `close_due_forms` and `reconcile_assistant_actions`; staff and the public cannot. The cron's module is added
  to the service-role allowlist, and the assistant never imports it.
- **Until the cron runs,** the admin shows "Closed by date", worked out from the dates.
- **A form past its close date counts as closed, whether or not the cron has run.** `save_form` applies this under
  the form's lock: if the form is stored as open but its close date has passed, the save also marks it closed. So
  moving or clearing a passed date never reopens a form by itself.
- **Restoring a version** follows the restored version alone, so the result is the same before and after the cron:
  the form is open if that version was open and its own `closes_at` has not passed, and closed otherwise. This
  covers Undo and the builder's version history. Those and Open are the only ways to open
  a form again. A draft version comes back as a draft.
- **Setting a close date in the past is refused** with `FORM_CLOSE_DATE_PASSED`; to stop sign-ups now, staff use
  Close. Today is allowed. An old date that a save leaves unchanged is fine. A check constraint keeps
  `opens_at` before `closes_at`; the same day for both is fine.
- **Reopening** a form whose close date has passed is refused with `FORM_CLOSE_DATE_PASSED` until the date is
  moved or cleared.
- **Before the open date** the public form page says "Sign-ups open on March 1", not "Sign-ups closed". Today
  `loadFormState` turns every refusal from `form_accepting` into "closed", so it gets a new `scheduled` state,
  read from the form's dates first. If a linked program or tryout is closed, the page still says closed. To tell the
  two apart, the programs and tryouts part of `form_accepting` becomes its own function, `form_links_accepting`.
- Program and tryout pages must read the dates too. They are cached, so a "Register" button can linger for a
  while; the form page behind it already says closed.
  On the open date it goes the other way: the cached page carries both versions, and the visitor's browser
  switches to the button once the moment has passed (`components/sites/OnceOpen.tsx`).
- Unpaid sign-ups can still pay after the close date, as they can after a manual close today.
- Snapshots include the dates. Restoring an older snapshot clears them, which is right: that version had none.

## Privacy and access

- Pages and API live under `/admin/signups/assistant` and `/api/admin/signups/assistant`, so session replay is
  already off and the existing gate applies: fresh session, owner or admin, club allowed to edit content.
- A new per-club switch, `admin_flags.signups_assistant`, is off by default and answers 404 when off. Merging
  shows nothing to a club until the switch is turned on with Christian's `go`.
- Analytics get the event name, the change kind and the outcome. No text, titles, values or form ids.

## Build order

Three packages, one PR each, each with its own review thread. Each stops for `go`.

| | Package | Migration | Depends on |
| --- | --- | --- | --- |
| A1 | Open and close dates | Yes | #309, merged |
| A2 | Shared form writes, change objects, log, preview/apply/undo API | Yes | A1 |
| A3 | Assistant screens and per-club switch | No | A2 |

A1 goes first because it is useful without the assistant, and it settles the form's shape before the change
objects and the log depend on it.

### A1. Open and close dates

**Contains:** the columns, `form_accepting`, `save_form`, `publish_form`, `restore_form_snapshot`,
`capture_form_snapshot`, the new `close_due_forms`, a daily cron route, date fields in the builder, the admin
status label, the public "opens on" state, the dates in `lib/signups/linked-forms.ts`, and:

- the shared date-to-instant function, `formDateInstant` in `lib/signups/form-dates.ts`. It is the one place a picked
  day becomes an instant. The builder's save uses it, and the assistant's `openDate` and `closeDate` will too.
- the change to `scripts/set-club-admin-portal.ts`: when a club's time zone changes, it lists that club's forms with
  an open or close date still to come, with each date as it read in the old zone and as it reads in the new one.

**Safe while the previous deploy is live:**

- Two nullable columns with no default. The live build names its columns when it reads, so it never sees them.
- The changed functions keep their arguments and return shapes.
- `save_form` accepts the two new keys and leaves the dates alone when they are missing, so a save from the old
  build or an old tab cannot clear them.
- No form has dates until the new build sets one, so `form_accepting` answers as before.
- After an app rollback, dates already set still close forms, because the check is in the database. The old build
  cannot show or clear a date, and a form past its close date cannot be reopened there. The fix is to roll
  forward. If that has to wait, an operator script written with A1 clears one form's dates, adds a revision and
  saves a snapshot, so the history stays true. It lives in the private ops repository and needs a `go`.

**Tests:**

- `submit_signup` refuses at `closes_at` with the form still stored as open, and the cron then changes only the
  stored status.
- Dates: just before, at and just after each instant; days when daylight saving starts and ends; two clubs in
  different zones; a day picked, stored and shown again as the same day.
- Time zone corrected: stored instants unchanged, shown with their time, and recomputed only when staff pick the
  day again; a save of another setting leaves them alone.
- Saving: without the new keys; a past close date; an open date after the close date.
- Closing: a submission racing the close; `close_due_forms` run twice and against a concurrent edit; paying after
  the close date.
- Same result before and after the cron: changing a passed close date; restoring an open version.
- Restoring a version from before the columns existed; reopening past the close date.
- Access: `close_due_forms` refused to every role but `service_role`; the cron route refused without its secret.
- Unit: the public "opens on" state and the admin label.

### A2. Engine and log

**Contains:** `form-mutations.ts` with the existing routes moved onto it, the change schema, the preview and
card code, the two log tables and their RPCs, the sweep added to A1's cron, and the preview, apply, undo and
history routes behind the switch.

**Safe while the previous deploy is live:** it only adds tables and functions the live build does not know.
Existing form functions are not redefined. The foreign key takes a short lock on `onzio.forms`, so the
migration sets a 5 second `lock_timeout` and rolls back rather than queue behind live traffic.

**Tests:**

- Database: every role refused on direct writes; another club's rows invisible; update, delete and truncate
  refused; an `applied` event refused without a receipt; `after_revision` taken from the receipt; a repaired event
  naming the person who made the change, not the one who triggered the repair; a receipt with another request
  refused; the sweep run twice; the archived-club purge with log rows present.
- Behavior: nothing on the form changes before Apply; Apply pressed twice writes once; an edit between preview
  and Apply gives a fresh card and keeps the edit; an edit after Apply blocks Undo and survives; undoing a
  link change when the old link is taken; a crash between write and log is repaired.
- **Undo confirm (required by Christian):** without `confirmReopen`, Undo is refused and the form is unchanged; with
  it, Undo goes through. Tested for each of:
  - an immediate reopen: undoing a close, and undoing an archive
  - a restored future `opens_at`: undoing a close, and undoing a change that cleared or moved the date
  - a restored later or empty `closes_at`
  - a restored higher or removed spot limit, which reopens a full form
  - a form whose linked program is closed at that moment

  And no confirm for a title change, or when the restored `closes_at` has passed.
- Card: each row of [What the card must say](#what-the-card-must-say).
- Architecture: the assistant never reaches the database directly.
- The existing form route tests pass unchanged after the move.

### A3. Screens

**Contains:** the guided picker with type-ahead search, the change card, Apply, Undo, the reopen confirm,
history, and the switch in the route manifest and operator script.

**As built:** the screens follow the Ask Onzio chat on the Onzio website, with its soccer ball mascot. A club whose
`admin_flags.league` switch is on gets the trophy instead. The switch only picks the mascot. Opening, closing and
archiving each get a card of their own; every other change can share one, up to 20. The picker sends edits first,
then moves, then removals (`lib/assistant/picker.ts`). Waivers and ways to pay are kept as what staff added and
removed, and the form is read again just before every card, so a change someone else made meanwhile stays.

**Tests:** a browser run of request, card, Apply, Undo; the conflict path; the reopen confirm; keyboard use;
390 and 1440 pixel widths; replay still off on the new pages; 404 with the switch off.

### Releasing each package

The gate in `CLAUDE.md` applies. For A1 and A2 the migration goes to production first, then the PR merges and
deploys; the `migrations-applied` check stays red until then. These run only in Christian's local session, each
after his `go` and a verified backup:

```bash
supabase migration list --linked
supabase db push --linked --dry-run   # read it: only this package's migration
supabase db push --linked
supabase migration list --linked      # remote matches the branch
```

A1's cron may need a new heartbeat environment variable. That is a separate `go`.

## Decisions

Decided by Christian on December 31, 2026.

| # | Question | Decision |
| --- | --- | --- |
| 1 | Does "payment choices" include turning payment on or off? | No, only which ways to pay a form offers. Turning payment on or off changes how money flows, so it stays in the builder |
| 2 | Command box or guided picker? | Guided picker in v1. Typed commands come with the AI in Plan 3 |
| 3 | Dates with or without a time of day? | Whole days on screen, instants in the database, computed on the server |
| 4 | Its own per-club switch? | Yes, off by default, the same pattern as `signups_v2` |
| 5 | When does Undo need a confirm? | Whenever the restored form could be public, now or later |

## Not verified

- The Vercel plan comes from the repository's docs, not from Vercel. If crons can run more often, only the delay
  before the stored status changes gets shorter.
