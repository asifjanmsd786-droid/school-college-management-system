# Feature Branch Integration Order

Snapshot: 2026-11-20. This is a review and sequencing plan only; it does not authorize merges or deployments.

## Entry points

1. `#8` (`fix/realtime-notifications-performance`) is an independent change targeting `main`. Validate its current head and CI, then review it independently.
2. `#14` (`feature/student-notice-acknowledgements`) is the consolidated entry point for the overlapping resource, transport, library, QR attendance, and admit-card work. Do not separately integrate the older overlapping drafts `#9`, `#10`, `#11`, `#12`, or `#13`; review their distinct requirements against #14 instead.

## Dependent feature chain

Integrate/review in parent-before-child order, updating each child against the accepted parent before considering the next step:

```text
#14 -> #15 -> #16 -> #17 -> #18 -> #19 -> #20 -> #21 -> #22
    -> #23 -> #24 -> #25 -> #26 -> #27 -> #28 -> #29
                                      |                 |
                                      |                 +-> #30 -> #31
                                      |
                                      +-> #32 -> #33 -> #34 -> #35
                                                        |       |
                                                        |       +-> #37 (independent child)
                                                        |
                                                        +-> #36 -> #38 -> #39 -> #40 -> #41
                                                                         -> #42 -> #43 -> #44
                                                                         -> #45 -> #46 -> #47
                                                                         -> #48 -> #49 -> #50 -> #51
```

More precisely, #30/#31 form one child chain from #29, while #32 begins a parallel chain from #29 and continues through #33/#34/#35. After #35, #36 and #37 are separate children. The long continuation from #36 is #38 through #51 in numerical order.

## Known blockers and mandatory gates

- #21 currently reports non-mergeable and is based on #20's feature branch. Refresh the parent chain against current `main`, then resolve its overlap with already-merged PR #3 before progressing through #22 onward.
- #1 remains an open, non-mergeable draft, but its finance subset was consolidated into merged PR #3. Do not merge #1 wholesale; audit only its residual changes and extract any still-needed work into a new PR.
- Shared high-conflict areas previously identified include `server/routes.ts`, `server/models/index.ts`, `src/components/AdminDashboard.tsx`, `src/services/api.ts`, `src/types.ts`, and `package.json`.
- The #9–#14 drafts overlap; #14 is the consolidation candidate, not an instruction to merge all of them.
- “Mergeable” on GitHub is not equivalent to verified. Require fresh CI on the exact head after rebasing, review authorization/ownership checks and MongoDB write behavior, then run the combined unit/static tests, isolated-local-Mongo integration tests, type-check, and frontend build.
- Keep all changes in review until manual role-based acceptance is completed in a safe non-production environment. Never use Atlas/production records as test fixtures.

## Snapshot caveat

PR base relationships and mergeability can change. Re-fetch each PR's current head SHA, base, changed files, conflict state, and CI immediately before any future integration decision. This document records the observed dependency graph; it does not change PR targets or merge anything.

## Merged Finance PR #3, residual PR #1, and Student Documents PR #21

- PR #3 (`integration/finance-security-combined`) is **already merged** into `main`. The finance implementation is present on `main` (including `server/financeRoutes.ts`, Expense/Payroll models, and `FinanceReports.tsx`). Do not re-integrate that finance subset.
- PR #1 remains an open draft, but its own description says it was consolidated into PR #3. It is not safe to merge wholesale: comparing its changed-file list with merged PR #3 shows a residual delta, including `src/App.tsx`, `src/components/StudentPortal.tsx`, additional auth/access tests and helpers, notification/payment tests, and related files. Audit that residual delta against current `main`; extract only still-needed, independently reviewed changes into a fresh follow-up PR. Do not merge PR #1 as a second copy of finance work.
- PR #21 remains based on `feature/parent-teacher-meetings` (#20's branch), not current `main`, and GitHub currently reports it non-mergeable. Its changed files overlap merged PR #3 in six places: `package.json`, `server/models/index.ts`, `server/routes.ts`, `src/components/AdminDashboard.tsx`, `src/services/api.ts`, and `src/types.ts`.
- Rebase/refresh the parent feature chain against the current `main` only after reviewing the chain's dependencies. Then rebase #21 onto the updated #20 parent and resolve those six shared files deliberately. Preserve the document-request routes, model export, admin/student UI, and API/type declarations while retaining the finance/security implementations already in `main`.
- Do not use PR #1 as the conflict-resolution source for #21: PR #1 contains both already-merged finance code and unmerged residual changes. No merge precedence is approved for #21 until its parent chain is refreshed and its current-head CI and manual role/ownership checks pass.

The PR graph and mergeability are time-sensitive. Re-fetch current refs, changed files, conflict state, and exact-head CI immediately before any future integration decision.


## Verification update — 2026-11-23

This update records code-review progress only. No PR was merged, no branch base was changed, and no production deployment or database operation was performed.

- **#14 consolidation branch** now includes the stale-child-switching guards previously isolated in #54. Additional changes clear child-scoped library/transport and exam-pass state on account/child transitions, reload resource data when the selected child or linked-child list changes, and ignore stale notice-acknowledgement responses after an account switch. Latest reviewed head: `190d559e52b67b5a7327d625dfb8e2364bae543a`.
- **#54** remains an open draft based on `main`, but its stale-child protections have been ported into #14. Do not merge both copies. Keep #54 open until its redundancy and final review disposition are explicitly decided.
- **#11 QR attendance** remains superseded for integration purposes: its one-time live QR implementation was ported into #14. Do not merge #11 separately.
- **#29 attendance corrections** has been hardened with Pakistan-local date-window validation, transactional submit/cancel/review operations, a partial unique pending-request index, and explicit production index rollout documentation. Runtime collection/index setup is now restricted to the isolated localhost integration-test database; the model disables automatic index creation in production so the unique-index rollout is preflighted and operator-controlled. Latest reviewed head: `81b8dd000c5f28c9a359a649e23b2192e88ed770`.
- **CI blocker on #14 and #29:** recent workflow jobs terminate before runner assignment (`runner_id: 0`, empty runner name, zero steps, and no job logs). This is not evidence that the application tests failed; equally, it is not a passing verification. Do not repeatedly rerun identical empty jobs. Require a successful exact-head workflow run once GitHub assigns a runner.
- **#57 profile-update atomicity** has a successful verify check on exact head `88980a87c68e12cb3b956ea91e36a4b0c3894401`; it remains a draft child of #40 and must be reviewed in parent-before-child order.
- **#55/#56** remain dependent fixes on their respective feature branches. Refresh their exact-head checks and compare their base branches before integration; an earlier green run alone is not a final acceptance gate.

### Current gate

Keep #14 and #29 in draft. Before considering integration, obtain successful exact-head CI for both, review all parent dependencies, then run the combined test/type-check/build suite and role-based acceptance in an isolated non-production environment. No production Atlas preflight or index creation is authorized by this document.


## Verification update — 2026-11-23 (continued)

This is a documentation-only status refresh. It does not authorize merges, rebases, deployments, or production database changes.

- **#14 Student Portal:** latest reviewed head is `6a44cb91925051fa6073749faf5296edff842739`. Recent changes guard parent inquiry/link/unlink actions across account changes, clear parent-only UI when the account changes, correct local-calendar attendance filter windows, and isolate payment modal/receipt/submitting state across student switches. The payment submission lock remains active until the in-flight request settles; attempts to submit another payment during that window receive a clear wait message.
- **#14 verification:** the exact-head `verify` job still exits before runner allocation (`runner_id: 0`, no steps). Vercel preview deployment checks also report a deployment rate limit. Neither outcome establishes a passing application test/build.
- **#29 Attendance Corrections:** latest reviewed head is `5f3d3bb1a77e70eec9524c0d63df2a701da2209a`, still based on `feature/student-authorized-pickup-contacts`. Parent authorization now checks both the live parent User document's current linked-child IDs and the student's current `parent_user_id` claim; JWT-linked-child claims are not trusted for attendance correction access or history. This closes the stale-token window after self-service or admin unlink begins.
- **#29 regression coverage:** the integration test retains a stale parent token, removes the parent-side link first, and verifies that a new correction request is denied before the Student-side ownership cleanup completes. It then clears the Student-side claim and verifies that the old parent cannot retrieve correction history.
- **#29 verification:** the exact-head `verify` job also exits before runner allocation (`runner_id: 0`, no steps). Vercel preview checks report the same deployment rate limit. The new regression test has been committed but has not been executed in CI.
- **Integration decision:** keep #14 and #29 draft/open. Do not merge either branch until exact-head CI obtains a runner and passes, the dependent base chain is reviewed, and role-based acceptance is completed in an isolated non-production environment. No production Atlas data, credentials, indexes, or deployments were accessed or changed.

## Verification update — 2026-11-23 (attendance correction review coverage)

This update records the next PR #29 review pass. It does not authorize integration or production changes.

- **#29 latest reviewed head:** `7e06cc4d69eb291c0aba283b8eb4369fc4c4b5d8`, branch `feature/attendance-correction-requests`, still based on `feature/student-authorized-pickup-contacts`.
- **Attendance uniqueness:** `server/models/Attendance.ts` already declares a unique compound index on `{ student_id: 1, date: 1 }`. The correction approval path therefore relies on the existing model-level uniqueness rule when creating a missing attendance row; no new attendance index or production migration was added.
- **New integration coverage committed:** non-admin queue access is denied; a student cannot review a request; rejection leaves the attendance row unchanged; the requester can withdraw a pending request; another parent cannot withdraw it; and a replacement request can be submitted after withdrawal releases the pending-only unique slot.
- **Existing race/unlink coverage retained:** concurrent submissions and competing admin reviews, stale attendance status rejection, and stale-parent-token denial after unlink remain in the same integration test.
- **Verification status:** the commit was fetched back and the new test sections plus prior unlink regression were confirmed in the branch file. No workflow run was returned for this new commit at the time of this update, so these tests are committed but not yet executed or passed.
- **Safety:** no secrets, production Atlas data, production indexes, merges, or deployments were accessed or changed. Keep #29 draft/open until exact-head CI runs successfully and the dependent base chain is reviewed.

## Verification update — 2026-11-23 (attendance cancellation/review race)

- **#29 latest reviewed head:** `4f2c55bf9ef1baa365c4f3e468a46c44909f8b00`.
- Added a real-Mongo integration scenario that races a requester's cancellation against an administrator's approval for the same pending correction. It asserts exactly one action succeeds and that the final request state agrees with the attendance record (Approved means the requested attendance status exists; Withdrawn means no attendance row was created).
- The new test imports the correction model statically and was fetched back from the branch for source verification.
- No workflow run was returned for this exact commit, so this test has not been executed or passed in CI.
- No production data, secrets, index rollout, merge, or deployment was accessed or changed. Keep PR #29 draft/open pending exact-head CI and dependent-branch acceptance.

## Verification update — 2026-11-23 (attendance audit atomicity)

- **#29 latest committed head:** `a4e63920cf7b38fc3422ce956256daf56db91004`, still based on `feature/student-authorized-pickup-contacts`.
- Added integration assertions that a rejected correction produces exactly two audit entries (submission and review) while leaving attendance unchanged.
- Added a competing cancellation/approval assertion that the transaction leaves exactly one winning transition audit entry in addition to the original submission entry. This checks that an aborted/retried competing transaction does not leave a duplicate or orphan audit record.
- The first test-only commit exposed a missing `AuditLogModel` import in the test file; the import was added in the subsequent commit. The latest source was fetched back and the import is present.
- Exact-head CI has not yet returned a workflow run for `a4e63920`; audit assertions are committed but remain unexecuted/unverified. Do not treat the earlier intermediate check failure as a test result for the corrected head.
- No production data, secrets, production indexes, merges, or deployments were accessed or changed. Keep #29 draft/open pending exact-head CI and dependent-branch acceptance.


## Verification update — 2026-11-23 (dependent-chain mergeability audit)

This review refreshed the current GitHub pull-request metadata and compared the dependent branch refs. It is a sequencing/status update only; it does not authorize rebases, base changes, merges, or deployments.

- **#27 Student Transfer & Withdrawal Clearance** currently targets `feature/teacher-class-substitution`. GitHub reports `mergeable=false` and `mergeable_state=dirty`. The base and head have diverged: the head is 14 commits ahead and 7 behind the base. This is the earliest confirmed blocker in the #27 → #28 → #29 dependency chain. Resolve and re-verify #27 against its current parent before considering any child PR for integration.
- **#28 Authorized Student Pickup Contacts** targets #27's head branch, `feature/student-withdrawal-clearance`. Its branch is 12 commits ahead and 0 behind that parent ref; GitHub currently reports it mergeable but unstable. Its changed files overlap #27 in shared registration points and UI/API files, including `server/models/index.ts`, `server/parentPayment.integration.test.ts`, `server/routes.ts`, `src/components/AdminDashboard.tsx`, `src/components/StudentPortal.tsx`, `src/services/api.ts`, and `src/types.ts`. Preserve both feature sets when #27 is reconciled; do not treat the current mergeable flag as final acceptance.
- **#29 Attendance Corrections** targets `feature/student-authorized-pickup-contacts`. Its head is 60 commits ahead and 0 behind its direct base, with GitHub reporting `mergeable=true` and `mergeable_state=unstable`. The direct parent relationship is synchronized, but the full chain remains blocked by #27 and #28. PR #29 also overlaps #27/#28 in the same shared model exports, route registry, admin dashboard, student portal, API, types, and integration-test file; parent-before-child integration is mandatory.
- **Downstream dependency:** #30 is based on #29, and #31 is based on #30. Do not advance #30/#31 until #29 and its parent chain have passed the required review and verification gates.
- **Verification limitation:** no exact-head successful CI evidence was established by this metadata audit. Re-fetch each PR's current head/base, conflict state, changed files, and exact-head workflow results after resolving the earliest blocker. Run combined tests, type-check, build, and isolated non-production role/ownership acceptance before any integration decision.
- **Safety:** no secrets, production database records, production indexes, branch bases, merges, or deployments were accessed or changed.

## Verification update — 2026-11-26 (homework, transport, diagnostics)

This is a refreshed dependency and verification snapshot. It does not authorize merging, deploying, accessing production data, or changing branch bases.

- **#14 consolidation branch** is still the parent for the school feature stack; latest observed head: `62f9f49c4cd72d89de7a18e9e56b522160fa6c72`. It remains a draft. The latest workflow jobs observed across this repository continue to terminate before runner steps are reported; this is an Actions execution/infrastructure blocker, not evidence that application tests passed or failed.
- **#59 homework privacy** is based on #14 and is the current candidate for the student/parent homework feed. Latest observed head: `c037a45a1c45fa4049f1e215c84c4c73a21ff991`. It uses live account/student/parent relationships for access decisions, ignores client-provided class/section filters, and sends private no-store responses. PR #15 is an older duplicate homework-feed/dashboard implementation and is marked superseded; do not merge both.
- **#61 homework submissions/review** is stacked on #59. Latest observed head: `0e7cb2c96fed80426e5e039f16e23381ebb3303a`. It adds student submissions/history, teacher submission lists and marking/feedback, live account ownership checks, teacher assignment scoping, transactional audit writes, and an isolated MongoDB integration suite. PR #16 is an older implementation on a stale dependency branch and is marked superseded; do not merge both. #61's exact-head Actions run failed before any job steps were reported, so its tests, type-check, and build remain unverified.
- **#60 shared-vehicle transport capacity** is also based on #14, latest observed head `2a4d6d0483b8b2670479a10b8b0054b794dee273`. It serializes cross-route assignments through the shared vehicle and reconciles route counters. Its earlier green check was on a stale dependency head; the refreshed branch still requires exact-head verification. Do not merge the old #55 copy alongside #60.
- **#52 public database diagnostics security** targets `main`; latest observed head `6dc7d8f2e7e7705b45f5eefb8c5d863e2b388ef2`. Public health output is reduced to generic readiness, and detailed MongoDB status is administrator-authenticated. Its focused test suite has not run successfully on the exact head.
- **#53 frontend health compatibility** is stacked on #52; latest observed head `ca38ce73890dda0f6a328de3f17d48c1ffbb0f3a`. It now relies only on the redacted `status: "ok"` health contract and uses generic non-sensitive error messaging. Do not merge it before #52.
- **Actions blocker:** the latest #61 and #53 jobs completed as failures with no job steps reported (`steps: null`). Similar runner-allocation failures have appeared on unrelated PRs #14, #52 and #59. No application test/build result can be inferred from these empty jobs. Check repository Actions permissions/usage and GitHub billing/limits before repeating CI runs.
- **Required order:** main-level #52, then #53; separately #14, then #59, then #61. #60 is a separate child of #14. Keep all these PRs in draft until exact-head checks run successfully, the relevant parent branch is accepted, and combined tests/type-check/build plus isolated role-based acceptance pass.
- **Safety:** no production MongoDB/Atlas data, credentials, environment variables, existing records, or production deployment settings were accessed or changed. No PR was merged and no deployment was performed.

