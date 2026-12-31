# Club site architecture

Status: accepted on 2026-10-20. Implementation proceeds in reviewed PRs.

## Decision

Each club gets code-authored pages, a shell, styles, and content bindings.
The shared platform continues to own tenant resolution, authentication,
authorization, content persistence, media, registrations, and billing.
Reuse components where their behavior fits. Visual differences do not require
reusable theme families or a compatibility matrix.

Site creation remains repeatable through shared services and the same sequence
of design approval, implementation, preview, verification, and activation.
A general block editor is outside this decision. It would introduce another
composition language and authoring product without a demonstrated requirement.

This decision replaces the template-family and semantic-theme choices in the
[Phase 9 plan](phase-9/presentation-system-plan.md). Existing runtime behavior
remains authoritative until each migration package passes its checks. Historical
contracts and evidence do not become false because their architecture is replaced.

## Ownership

A site module owns its implemented pages, navigation metadata, shell, and scoped
styles. Navigation and internal destination choices derive from implemented
routes. Existing Next.js adapters keep dynamic routes explicit.

Each page has a local data model derived from existing loaders and schemas.
Public rendering and editor previews call the same page component and shell.
The preview supplies a validated draft overlay and retains its interaction
isolation. There is no separate preview implementation of the design.

The intended request flow is:

```text
Verified tenant and platform access checks
Published site assignment and installed rendering code
Implemented route and tenant-scoped content
Site shell and page component
```

Content previews use the active assignment with an authorized club session.
Design previews require an explicit prepared release and a fresh operator
session with AAL2. They never select the newest stored document implicitly.

The first extraction may use the existing template selector as an outer legacy
adapter. It must not add selectors to the new page implementation or create new
legacy assignments. Extraction is preparation, not complete site migration.

### Registration page ownership decision, 2026-11-02

> **Historical.** SIGNUPS P10-2 removed these pages with the rest of the old
> registration system. Sign-ups pages live at `/signup/<form>`.

Christian chose Academy-owned registration pages for issue #52. The Academy site
module owns the form page's open, cancelled-checkout, and closed layouts, and the
confirmation page layout. The canonical tenant adapters choose those layouts from
the verified club context at the outer legacy adapter. Other clubs retain the
existing neutral layouts. Site components contain no template selector.

The shared platform continues to own the registration data model, authorization,
form loading, CTA and modal interaction, waiver and signature controls, submission,
Checkout construction, and confirmation status/copy/polling. The Academy and neutral
confirmation layouts consume the same shared status hook. Page extraction creates
no hosted assignment or activation contract and changes no payment authority.

## Content editing

Authorized club members may maintain valid club content independently of whether
the current design displays every field. Editing bindings guide the normal UI
and identify content that is not shown. They do not grant permissions.

This changes existing template-dependent field and section restrictions.
Implement it one content domain at a time with explicit direct-RPC coverage.
Nonmigrated domains retain their current behavior. SQL continues to validate
content, tenant relationships, session freshness, membership, lifecycle, media
ownership, and trusted internal destinations. Client capabilities are not authority.

Keep content revisions and stale-edit checks. A new binding revision changes
when the meaning or ownership of an edit changes. Preserve exact operation
hashes and actor-scoped receipt replay before applying new design conflicts.
Retain incompatible unsaved drafts for review instead of silently applying them.

## Assignment and rollback

Distinguish published assignment, explicit legacy assignment, missing assignment,
invalid data, unavailable rendering code, and lookup failure. An invalid new
assignment must not silently render another site or a generic fallback.

Retain the active and previous accepted visual release, including rendering
dependencies, styles, assets, and content bindings. Do not prune automatically.
Per-club rollback restores that visual release and its bindings. It does not
undo content, billing state, schema changes, or shared security fixes.

A trusted release boundary checks its installed code. A database transaction
separately enforces tenant ownership, immutable release identity, expected-pointer
comparison, and audit history. SQL cannot inspect a process-local build manifest.
Prove deployment/activation coordination and retained-code compatibility before
adding an active new assignment. A version label or source SHA alone is insufficient.

Do not rewrite historical presentation documents, publication rows, migrations,
or save receipts. Remove compatibility readers only after an actual consumer
inventory proves they are unnecessary. Browser draft expiry does not establish
server receipt expiry. A general operator console is separate product work.

## Performance acceptance

Performance and maintainability are separate outcomes. Theme removal alone does
not establish a speed improvement. The initial local Academy investigation found
root font loading, repeated homepage reads, and a home-kit caller fetching unused
variants. These identify work to measure rather than promised latency savings.

For the pilot, preserve content, layout, typography, loading behavior, tenant
isolation, editor parity, and save recovery. Use local production builds with
identical fixtures, viewports, browser, and network policy. Verify successful
responses and visible content on every sample. Record excluded external media,
failed requests, resource bytes, and browser data reads separately.

Resource gates require unchanged needed content, no new errors, no increase in
font payload, and removal of demonstrated unused kit-variant reads. Timings are
observations until an interleaved comparison and separate profile identify a
repeatable end-to-end difference. Blocked video prevents a production LCP claim.
Critical-content server rendering and site-scoped fonts remain later measured units.

## Delivery and current status

Every package gets independent review at its exact revision. The user handles
review and merging. Hosted activation, deployments, and database operations need
their separate assignments.

| Package | Scope | Status and acceptance |
| --- | --- | --- |
| SITE-01 | This decision and superseded guidance | complete; merged; no application behavior changes. |
| SITE-02 | Reusable local performance checks | complete; merged; 24 production navigations, redirect-chain regression, and expected unused-variant rejection pass. |
| SITE-03 | First homepage extraction | complete; merged; 1,813 regressions, 8 browser tests, public/editor reuse, screenshot parity, and resource gates pass. |
| SITE-04 | Narrow homepage data loading | complete; merged; browser reads 31 to 27, populated screenshot parity, 1,813 regressions and 10 browser tests pass. |
| SITE-05 | Retained release and assignment proof | complete for the local proof scope; SITE-05A through SITE-05L are merged. PR34 merged at `b2acbe4c0f344b614f594ca445dbebbd803b961e`. Prior complete acceptance and two independent approvals cover `116f455`; the added cleanup repair at final head `5c9edf6` passes four cleanup contracts, ten real local SQL cases and nonincremental TypeScript. See [the revision-specific evidence](pilot-site-coordination.md#acceptance-record-and-remaining-hosted-boundary). Hosted dispatch and activation remain unimplemented and require separate authorization. |
| SITE-05A | Local SQL and retained React release rehearsal | complete; merged; 1,814 tests, real SQL races and inspected desktop/mobile retained-rendering proof pass. |
| SITE-05B | Actual pilot source package and reconstruction tool | complete; merged in PR23 at `7247b3b0090dc27adaf11c8f58074815cf0266e8`; correction explicitly pins framework/build roots; four lock-version mismatch regressions pass; 1,824 tests pass; actual 706-file package verifies and reconstructs; source graph, emitted CSS/media and explicit current-platform boundaries. Real reconstructed browser acceptance follows in SITE-05C. |
| SITE-05C | Actual pilot reconstruction acceptance | complete; merged in PR24 at `455c7e6ae4f9592153acf5242d090f5b7d2941d9`; correction guards setup and effective build/start environments; 28 CLI environment checks and 1,856 regressions pass; previously recorded A/B/reconstructed A browsers, 13 editor cases and inspected screenshots pass; fresh Next build, visual mutation and current-platform checks, desktop/mobile public/editor verification. |
| SITE-05D | Versioned homepage editing bindings | complete; merged in PR25 at `b91fbe8e8b83d9596dd455636772b80134cdcf30`; element ownership map drives existing preview selection; semantic identities, 1,948 regressions, 13 production browser cases and inspected desktop/mobile controls pass. Save and incompatible-draft integration remain separate. |
| SITE-05E | Assignment-aware homepage saves | complete; merged in PR26 at `0b6296ad8928f4351108e6917167ba1f0fa8dd6f`; homepage-only opaque token includes private assignment epoch and installed binding identity; real A→B→A, both lock orders, historical receipt replay, tenant and stale-content regressions pass. Uses current legacy published-pointer/latest-document authority. Authored release activation and incompatible drafts remain separate. |
| SITE-05F | Binding-aware homepage draft recovery | complete; merged in PR27 at `45a1b34a79567f3f108bed09ab182444da66eabb`; version 1/2 records, IndexedDB upgrade, receipt-first decisions and explicit compatible apply preserve incompatible work. 2,031 regressions, 36 browser cases, inspected desktop/phone reviews and current-content, exact-retry and recovery-after-undo checks pass. Authored assignment activation remains separate. |
| SITE-05G | Complete dependency-lock compatibility for retained pilot reconstruction | complete; merged in PR28 at `5122ab712cc3998e625b5c494e98dd211d01462f`; v2 complete-lock SHA-256, historical v1 byte verification with reconstruction rejection, and shared pre-output compatibility checks. 61 focused function/CLI cases, 2,049 regressions, 1,211 contracts, 82 architecture and 334 local database checks, TypeScript and lint pass. Files and limits are recorded in HANDOFF.md (onzio-ops). Installed runtime, authored assignment and activation remain separate. |
| SITE-05H | Guarded local build provenance and stale-start rejection | complete; merged in PR29 at `26f93a8bd00d073caa52ac32d993babd636adfaf`; strict successful-build receipt, observed source/output inventories, selected public environment, fresh BUILD_ID, effective Next phase-output checks and exclusive child-lifetime lock. 86 focused CLI cases, 2,104 regressions, 1,211 contracts, 137 architecture and 334 local database cases, TypeScript/lint and genuine minimal Next build/start/HTTP controls pass. Files and limits in HANDOFF.md (onzio-ops). Full installed-pilot identity, proof-server identity, authored assignment and activation remain separate. |
| SITE-05I | Owned guarded servers for the local reconstruction proof | complete; merged in PR30 at `00b745aee3d6a76fb9fed6876b6c206f9d396157`, including owned IPv4 proxy and asynchronous probe-descendant cleanup. Refreshed POSIX baseline passes 168 focused package/build/environment/proof cases, one existing Windows-only skip, TypeScript and the genuine Chromium transport regression. Files and historical review corrections are recorded in HANDOFF.md (onzio-ops). Full Academy reacceptance remains separate. |
| SITE-05J | Accepted reconstruction identity consumed by owned proof | complete; merged in PR32 at `1d93dc35b249bd197db37b7e98910b0a7493faab`. Full accepted-manifest identity is included in the generic build receipt and checked against the external expectation before and after capture. Whole binding, complete lock, baseline bytes and current-platform B safeguards remain. Historical validation is recorded in HANDOFF.md (onzio-ops). Actual Academy integration follows in SITE-05K. |
| SITE-05K | Full local Academy acceptance after PR32 | complete; merged in PR33 at `b7fbc9d9d157a443e417278bc8714011b1d5ce1b`; actual A, changed B and retained A over current B use fresh guarded production builds. A demonstrated late response-body observation race is corrected without changing application behavior or weakening proof gates. Six final zero-error captures, 18 inspected screenshots, all 64 serial homepage cases, 2,191 regressions and restored Alpha state pass. Evidence and remaining limits are recorded in [the acceptance record](pilot-academy-acceptance.md). Authored routing, assignment and activation remain separate. |
| SITE-05L | Coordinated local Academy assignment and rollback | complete for the local proof scope; merged in PR34 at `b2acbe4c0f344b614f594ca445dbebbd803b961e`, final head `5c9edf6`. Actual Academy A/B/A acceptance, 18 inspected images, 16 real capability controls and complete suites belong to reviewed `116f455`. The merged preflight cleanup delta separately passes four cleanup contracts, ten local SQL cases and nonincremental TypeScript. See [the coordination guide](pilot-site-coordination.md#acceptance-record-and-remaining-hosted-boundary) and HANDOFF.md (onzio-ops) for revision-specific evidence, files and limits. No authorized local SITE-05 work remains. SITE-06 follows the scope below; hosted rollout requires separate direction. |
| SITE-06 | Content-policy migration | in_progress; after PR36 merged, Christian authorized all remaining local domains, one reviewed PR at a time. Every domain requires authorized and denied direct-RPC cases. Hosted application and deployment remain excluded. |
| SITE-06A | Homepage content policy independent of renderer visibility | complete for local scope; merged in PR36 at `53fd7de66cfddbb3e21f9c1737483c928a738415`, tree identical to reviewed head `3cd22a044b806d886ae09ea3949be80557681703`. Its recorded 46 new policy cases, 2,283 full tests, 1,215 contracts, 256 architecture and 390 database cases remain revision-specific. No acceptance rerun was needed for the merge. See [the homepage policy](homepage-content-policy.md) and HANDOFF.md (onzio-ops). |
| SITE-06B | Shop and homepage home-kit content policy | complete for local scope; merged in PR37 at `4d50256729a921f770eb0efd697164074f352a44`, tree identical to reviewed head `73772eec1b6afdcabd541053e968da2e6cee3676`. Its recorded 55 SQL/HTTP and 15 route cases, 2,352 full tests, 1,229 contracts, 256 architecture and 445 database cases remain revision-specific. No acceptance rerun was needed for the merge. See [the Shop policy](shop-content-policy.md) and HANDOFF.md (onzio-ops). |
| SITE-06C | About and Logo content policy | complete for local scope; merged in PR38 at `86bec92b92e8ac77dfe4c18ea8e59a238af93171`, tree identical to reviewed head `c58c35ab5cb08b962dc6ace5fd58226ab055d205`. Its recorded 106 SQL/HTTP and 107 route/destination cases, 2,565 full tests, 1,336 contracts, 256 architecture and 551 database cases remain revision-specific. No acceptance rerun was needed for the merge. See [the About policy](about-content-policy.md) and HANDOFF.md (onzio-ops). |
| SITE-06D | Contact content policy | complete for local scope; merged in PR39 at `14d41756882acfa45004aa21a8666dee4475b5de`, tree identical to reviewed head `7be767357da59a837910413511a8da618ae05653`. Its recorded 191 new cases, 2,756 full tests, 1,399 contracts, 256 architecture and 679 database cases remain revision-specific. No acceptance rerun was needed for the merge. See [the Contact policy](contact-content-policy.md) and HANDOFF.md (onzio-ops). |
| SITE-06E | Tryouts content policy | complete for local scope; merged in PR40 at `ada583e600ac2d54b1760c54119a413cb81abe22`, tree identical to reviewed head `e4b4a99233e8d026bac816a5f8afc4aab6fc6a90`. Its recorded 205 new cases, 2,961 full tests, 1,479 contracts, 256 architecture and 804 database cases remain revision-specific. No acceptance rerun was needed for the merge. See [the Tryouts policy](tryouts-content-policy.md) and HANDOFF.md (onzio-ops). |
| SITE-06F | Programs content policy | complete; PR #69 merged to `origin/main` at `29c66f3`; issue #42 closed. The change removes only four Academy-availability refusals from the Programs SQL procedures and matching early route gates. Focused contracts pass 168/168; four SQL suites pass 186/186 after installing the migration on loopback Supabase. Exact-head verification of feature revision `238cd7b` and documentation follow-up `f9f59a7` exited 0: types, lint, build, 1,582 contracts, 26 architecture tests (pilot files skipped by dependency rule), and 422 non-overlapping suite tests pass; database is SAME AS BASELINE at 977/978. Independent SQL/API/integration reviews found no code, authorization, scope or policy documentation defects. Programs editor, admin nav, preview-forms route, public routes and Academy preview remain Academy-only. The merge did not apply a hosted migration. The verifier failure and review record are preserved in HANDOFF.md (onzio-ops). See [the Programs policy](programs-content-policy.md). |
| SITE-07 | Complete pilot and remaining sites | in_progress; PR #66/#43 records base `89899eba4109e864288cc2e26c62c0988fa6c656` and head `36674dc511da782bf910e8cd1a8461fcb74377c7` Academy route/editor screenshots, shell DOM hashes, link lists, and passing performance resource gates under `docs/verification/site07-shell/` (onzio-ops). `/shop` screenshots use a labeled GET-only stub from the existing `Home kit pilot` test fixture because Alpha has no shop-kit rows; no shop data was written. Playback header appears transparent at both sizes and is unchanged. The recorded 706-file package verifies but no longer reconstructs after SITE-07A. PR #68 merged at `503768a`; GitHub issue #48 remains open. The page move is recorded above; follow-up commit `04db9b4` changes `components/sites/diverse-city/AcademyTryoutsPage.tsx` to use `academyHref("contact")`. Route-table architecture tests pass 5/5 and `npx vitest run --changed origin/main` passes 433/433 across 28 files. The isolated pilot-proof server suite fails 6/47 on #48 and 5/47 on clean `origin/main` `9382955`; both reproduce `/private/var` path mismatch, process-group control, and related lock-cleanup failures, with one varying negative-case cleanup failure, so not every failure is conclusively attributed to baseline. Exact-head verification of `f7249a5` against `bcc002b` exits 0: contracts 1,496/1,496, architecture 26/26 (pilot tests skipped by the approved dependency rule), build pass, DB SAME AS BASELINE (803/804), and whole-suite row 422/422. Eight desktop/phone Contact and Tryouts screenshots and capture manifest for base `bcc002b` and head `f7249a5` are in `docs/verification/site07-shell/ticket-48/` (onzio-ops); all route/viewport DOM and link hashes, fonts, and Supabase read counts match, with zero page/resource errors. The harness blocks non-loopback and non-read requests and stubs only loopback Vercel Insights. Files changed for #48 include the public/canonical Tryouts and Contact routes, Academy page modules, admin/editorial callers, Tryouts content and styles, contract/database coverage, and the page-evidence spec; this evidence update adds HANDOFF, this ledger, and the capture README/manifest/eight screenshots. Evidence and docs were committed at `1728038`; its exact-head verifier exited 0 against pre-#67 base `bcc002b`. The PR bot found a `HANDOFF.md` (onzio-ops) conflict with `main`; `origin/main` `9382955` was merged into the branch at `3b3f329` and the conflict is resolved. Exact-head verification of that merge commit against `9382955` exited 0: TypeScript/lint/build pass, contracts 1,496/1,496, architecture 26/26 (pilot skipped by dependency rule), database SAME AS BASELINE (803/804), and whole-suite row 422/422. The one database failure is the named Contact atomic-save test, reproduced on clean base. The baseline database failure is `tests/database/contact-page-atomic-save.test.ts > atomic Contact editor save advances revision for direct legacy updates and blocks a stale save`. Ticket #47 implementation and local desktop/phone browser evidence are recorded in HANDOFF.md (onzio-ops) and `docs/verification/site07-shell/ticket-47/` (onzio-ops). Exact-head verification of `50ce0f3` against `29c66f3` exited 0: types, lint, build, 1,586 contracts, 26 architecture tests (pilot files skipped by the approved dependency rule), and 422 non-overlapping suite tests pass. The database is SAME AS BASELINE at 977/978 on the named Contact atomic-save case. The test-only Playwright config is scoped under `tests/browser/`; no verifier override was used. PR #70 merged at `eb82ba3` on 2026-11-01, and issue #47 was closed after separate reviews. No hosted operation was performed. For #50, Christian confirmed that preview sharing applies to existing previews only. The Standings table remains shared; no Roster or Schedule full-page preview was added. Exact verification of `d81ca71` against `eb82ba3` exited 0: types, lint, 1,590 contracts, architecture 26/26, build, and the 422-test non-overlapping suite pass; the database is SAME AS BASELINE at 977/978. The 12 desktop/phone captures for `/`, `/roster`, and `/schedule` match. Independent final review at `25f8696` found no unresolved #50 acceptance gap; the branch remains local and issue #50 open. See HANDOFF.md (onzio-ops). |
| SITE-07 (#52) | Registration page ownership and acceptance | in_progress; Christian chose Academy-owned form/confirmation layouts on 2026-11-02. Verified outer adapters dispatch Academy pages; neutral layouts and shared registration/payment services remain. Isolated shared signature fix `de10518` has red/green regression proof; successful ownership comparison uses control `2a18ac6` containing the same fix against application head `de10518`, with original `8967065` red proof separate. Types/lint, 160 focused tests, 60 changed tests, 26 real SQL cases, both fresh production builds, cleanup regression, and full browser proof pass. Thirty-six captures form 18 byte-identical desktop/phone pairs across nine registration/status states, matching markup/header/footer/links and resource gates; unique head screenshots were inspected. Raw signature/waiver payload succeeds before explicitly intercepted test Checkout/status transport. Exact original fixture hashes match and owned runtime is stopped. Existing phone long-heading overflow/footer fallback remain unchanged. Complete final-head verifier and independent review are pending. Exact next step is coordinator verification/review, then authorized publication. See [the issue 52 evidence record](verification/site07-shell/ticket-52/README.md). |
| SITE-07 #49 | Sponsors and Shop page ownership | in_progress on `agent/site49-academy-sponsors-shop-closeout`; corrected Sponsors editor is byte-identical to pre-extraction `eb82ba3`, preserving its compact carousel. Public modules remain shared by public and canonical adapters, and the existing Shop preview shares its page component. Historical code/evidence `fdc4b99` has full verifier evidence; its four public base/head screenshot pairs are byte-identical. A later independent audit found the full-page Sponsors preview regression, corrected at `8cbe0bc` with a failing-before/passing-after guard and real empty/populated carousel checks. Focused contracts 78/78, architecture 5/5, changed tests 104/104, types and lint pass. Refreshed with merged #50 at `8967065`; final integrated exact-head verification and independent review are pending. No editor browser rerun, push, merge, or hosted action is claimed. |
| SITE-08 | Retire active theme machinery | in_progress; SITE-08A deleted the dead exports first. Final retirement stays pending until all active/rollback assignments are migrated and historical consumers are inventoried. |
| SITE-08 / #44 | Template selector guard | complete for local acceptance; the implementation is merged in PR #77 at `44bbae4`. The prior exact-head verifier at `7459892` passed types, lint, 1,660 contracts, 378 architecture tests with one existing skip, the production build and 422 other suite tests; database was SAME AS BASELINE at 977/978 on the Contact atomic-save case. Independent #44 final-head review and Grokbot review of PR #77 at `b5dcf5c` found no High or Medium issue. On merged main `44bbae4`, all 116 selector architecture tests pass. Deliberate temporary violations prove that a new source selector fails with unlisted reads and a literal, and an inflated allowlist entry fails with allowlist 2 versus code 1. Both changes were restored, and the 116 tests pass again. Current inventory is 173 mentions across 34 files; `tests/README.md` documents how to shrink it. This documentation PR records closure without changing product code. #54 activation and final SITE-08 shared-template retirement remain separate. |
| SITE-07 #53 | Full local Academy acceptance and rollback | in_progress on `codex/site53-final-proof` from main `589f801`; accepted A/B package digests and genuine built roots remain frozen. Three real recovery SQL cases pass with local `work_mem=64MB`. The complete A/B/rollback browser proof passes across desktop/phone: 188 PNGs, all 28 public/mounted documents per capture, 12 coordination controls, two visible invalid-assignment 503s, exact unchanged-document rollback PNGs, zero route/page/resource errors, and a `verified-clean` owned fixture journal. The report SHA-256 is `87a2640e39fe14c4f08582d66140d041080f666c6f340b0482d6411e59538bf8`; see [the #53 local proof record](verification/site07-shell/ticket-53/README.md) and HANDOFF. Proof harness corrections retain strict guards and screenshot equality. Final candidate commit, specific executable-diff verifier authorization, complete pilot-inclusive exact-head verification and independent final-head review remain pending. Hosted traffic, production dispatch/activation and release acceptance are separate. Independent reinspection at `fee1c5b` verified the full report and saved image hashes. Public captures use an owner session. The standalone guarded verifier refused the executable diff with exit 3. See the November 3 HANDOFF checkpoint. |
| SITE-08 #56 | Code-site public/admin ownership | in_progress pending human-run verifier. At reviewed `0e8d9cc`, guarded build, types, lint and 3,309 tests pass with one existing skip. Accepted A/B rollback passes with 188 PNGs, 52 exact unchanged document pairs, 12 controls, two visible 503 denials and verified cleanup. Two focused reports cover all 16 before/after pairs with matching behavior and complementary exact screenshots. Each focused run has one Home sponsor-strip raster mismatch. Next: Christian reviews and runs the guarded verifier on the final commit. See [the evidence](verification/site07-shell/ticket-56/README.md) and HANDOFF.md (onzio-ops). |
| SITE-07 #80 | Live Academy release and guarded rollback preflight | complete for Christian's narrowed read-only scope. [PR #83](https://github.com/404christiann/onzio-platform/pull/83) merged as `7596fa8` after exact-head Grokbot review at `24452b0` found no High or Medium issue and Vercel preview passed; the merge tree equals the reviewed head tree. Live verification covered 12 static Diverse City routes, four program details, four Chromium desktop/phone cases, and a 57/57 production migration snapshot. The automatic post-merge Vercel production deployment `dpl_GoJs1K8kgS1qbcP9XvtT7NFt4To4` is READY and serves the existing aliases; two public GETs for each tenant returned 200. Files changed in #83: `HANDOFF.md` (onzio-ops), this ledger, `docs/academy-hosted-activation.md`, and `docs/verification/site07-shell/ticket-80/` (onzio-ops) with two screenshots. No manual rollback, promotion, database, or DNS action occurred. Hosted staging and owner-editor proof remain deferred; the older build is not a proven distinct visual fallback. Next: #54 separately proves the exact restoration method and both tenants before a specific production change. See HANDOFF.md (onzio-ops) and the #80 preflight. |
| SITE-07 #54 | Hosted activation decision gate | in_progress. Academy was already live under #80. Christian authorized the shared Rose City hold release and deferred hosted staging. PR #85 merged as `c021ea7`; production deployment `dpl_J5QHWSTsd71tKXtXGHZbe9SSabMH` is READY. Rose City public routes return uncached, nonindexable 404 while admin login returns 200; four Diverse City public routes return 200. Shared aliases match, no error or fatal runtime logs were returned, and 57 production migrations match local version digest `7952be3e4bf85545c994fb75890ced85`. At the #85 release, the preceding deployment `dpl_5bd9GAtWVCBPJ62tdeLuKh8MDFLE` was a rollback candidate; rollback was not executed and would re-expose the old site. Authenticated owner-editor proof is unavailable; backup inventory returned 403, though #85 has no migration. Files changed in this evidence follow-up: `HANDOFF.md` (onzio-ops), this ledger, and `docs/academy-hosted-activation.md`. Verification: PR #85 exact-head full suites, live GET/POST and headers, Vercel deployment/alias/log reads, read-only migration digest, and documentation diff check. Blockers: owner-editor and exact restoration proof for the 2027 release; hosted staging remains deferred. Exact next step: integrate and locally accept the 2027 code site, obtain backup capability before its migrations, then record signed-in editor and lock-preserving restoration evidence for a specific cutover. See [the rollout checklist](academy-hosted-activation.md) and [#54](https://github.com/404christiann/onzio-platform/issues/54). |
| SITE-07 #54 / Rose City hold | Rose City public-only hold and 2027 release gate | public hold deployed; 2027 replacement in_progress. [PR #85](https://github.com/404christiann/onzio-platform/pull/85) merged from exact reviewed head `548151e`; full local suite passed 3,324 with one skip across 236 files, and full architecture passed 421 with one skip across 13 files. `middleware.ts` now returns uncached, nonindexable 404s for Rose City public pages and new registration while keeping admin routes routable; focused coverage is `tests/contracts/rose-city-public-lock.test.ts`. Live checks confirm the guard, admin login 200, and Diverse City's checked routes 200. Existing public media URLs are outside the page lock. The separate 2027 checkout is dirty and more than 100 commits behind current main; it still uses the old template dispatch and is not an integrated release candidate. Hosted staging remains deferred. Next: preserve that checkout, integrate the 2027 design as a code-authored site on current main, and prove release and rollback behavior before its cutover. See HANDOFF.md (onzio-ops) and [the rollout checklist](academy-hosted-activation.md). |
| SITE-08 / #55 | Retire unused v1 designs | complete for stacked #56 branch. Reviewed [PR #75](https://github.com/404christiann/onzio-platform/pull/75) merged v1 retirement as `dbf93b5`; test-only [PR #76](https://github.com/404christiann/onzio-platform/pull/76) repaired inherited #56 verification fixtures, passed Grokbot review at `51aeac4` with no High/Medium and one nonblocking Low, passed Vercel, and merged as `7802836`. Merge tree `47a2c7c` equals the reviewed head tree. Christian's [read-only production result](https://github.com/404christiann/onzio-platform/issues/46#issuecomment-6597030545), [timed 10:57 p.m. PST](https://github.com/404christiann/onzio-platform/issues/46#issuecomment-6597454640), found no published Cinematic/Heritage assignment and only archived, suspended Lions for Editorial with three inactive verified production domains; the result is quoted in PR #76. On final code/test source, types, lint (existing Sponsors warning), 1,478 contracts, 981 database tests, 421 architecture tests with one existing skip, 3,306 full tests with one existing skip, production build, and eight focused local Chromium cases passed. The broader About/Logo save file needs its isolated legacy fixture and is not claimed as passing. Files changed by #76: three pilot architecture fixtures, the database recovery case/child/helper, HANDOFF and this ledger. Next: close #55 and #46, then finish #56's separate acceptance; #54 production rollout and main merge are separate. See HANDOFF.md (onzio-ops). |
| SITE-08A | Delete dead presentation exports | ready_for_review for local acceptance on `agent/site08-dead-theme-exports`, based on `ada583e`. Deleted `switchPresentationTemplate`, `evaluatePresentationReadiness`, `recordTemplateOverride`, their report types and the four template registration fields only switching read. `packages/presentation/index.ts` drops from 1,072 to 815 lines. Kept `fontPacks`, `sectionRegistry` and the theme schema because `parsePresentationDocument` validates the published document against them and `lib/club-context.ts` calls it on every tenant request. An old-versus-new harness finds identical parse and validation results for 2,202 cases and identical browser fixtures for 30 source and target pairs. TypeScript, lint, contracts (1,483/117), legacy (422/49) and the local production build pass. Architecture has 29 failures in four pilot proof files, and pristine `ada583e` fails the same files on this host. The shared local database lacks the SITE-06A to 06E migrations, so the whole database suite is not green here. See HANDOFF.md (onzio-ops). |

### Issue #51 About page ownership

Status: in_progress on `agent/site51-academy-about`, initial base `eb82ba3`, captured application head `29e0327`. The existing About renderer now belongs to `components/sites/diverse-city/AcademyAboutPage.tsx`, shared by both public adapters and both existing preview surfaces. Its implementation equals its predecessor after normalizing the function name; dispatch, content, animation, preview interaction isolation and destination policy remain unchanged.

Seven focused contract and architecture files pass 91/91; changed tests pass 50/50; subsequent affected checks pass 12/12 and TypeScript passes. Lint and diff checks pass. Fresh base/head builds pass. Actual Alpha empty-state desktop/phone screenshot pairs are byte-identical. Explicit populated GET-fixture coverage renders story, values and CTA and passes DOM/link/resource gates. The initial attempt exposed header-transition capture timing; after settlement was fixed, the final strict run passes complete screenshot-hash equality at desktop and phone sizes. The harness now waits for stable real header state after instant scrolling and asserts complete image-hash equality. The coordinator corrected the fixture's redirect escape and added a regression. No database row or hosted service is changed. Files include the module/callers, source guards and populated-content test, browser harness/fixture/preload, [evidence and limits](verification/site07-shell/ticket-51/README.md), HANDOFF and this ledger. Integrated main `8967065` with both #50 and #51 records preserved; selected About renderer/caller/shell/media/query/style/package inputs remain unchanged from captured head `29e0327`. Post-integration types/lint pass, focused About checks pass 91/91 across seven files, and changed tests pass 127/127 across nine files. The capture metadata retains the actual earlier application revisions. Next: full coordinator verification and fresh independent final-head review. No acceptance-complete claim is made.

The initial pilot is the Academy homepage implementation, exercised with synthetic
Alpha fixtures. Its existing sections already have shared public/editor callers,
and its home-kit loader has a measurable bounded optimization. This choice does
not assert anything about current hosted club assignments.

Final removal requires no active template-based rendering or fresh-save policy,
no duplicated preview design, and no unresolved legacy receipt consumer. Original
migrations and immutable history remain. Keep the ledger current with the tested
revision, actual results, remaining limits, and exact next action in each PR.

The [local assignment proof](site-assignment-proof.md) uses independent synthetic
React releases. It does not package the Academy dependency tree, migrate current
routing, or establish new binding-aware save authorization.

The [coordinated local Academy proof](pilot-site-coordination.md) joins actual
accepted rendering, assignment events, real save authority and finite local
fleet activation. The [hosted Academy rollout checklist](academy-hosted-activation.md)
records Christian's go-ahead to prepare #54. Issue #80 tracks the remaining
activation and rollback implementation and staging proof. The production switch
is pending that evidence and an agreed release window.

The [pilot source package guide](pilot-source-package.md) describes retained
source reconstruction and its remaining runtime ownership limits.

The [actual pilot reconstruction guide](pilot-reconstruction.md) covers the
three-build mutation proof and current-platform denial check.

The [homepage binding contract](homepage-editing-bindings.md) describes the first
editor integration and its separate save, draft and authorization boundaries.
