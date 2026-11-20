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
