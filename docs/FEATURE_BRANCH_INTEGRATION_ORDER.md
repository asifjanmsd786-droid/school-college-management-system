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

- #21 currently reports non-mergeable. Resolve its base/conflict state and review document-request authorization before progressing through #22 onward.
- #1 (finance) also reports non-mergeable and has known overlap/conflict with #21. Keep it isolated until the shared changes are reconciled; do not force a merge.
- Shared high-conflict areas previously identified include `server/routes.ts`, `server/models/index.ts`, `src/components/AdminDashboard.tsx`, `src/services/api.ts`, `src/types.ts`, and `package.json`.
- The #9–#14 drafts overlap; #14 is the consolidation candidate, not an instruction to merge all of them.
- “Mergeable” on GitHub is not equivalent to verified. Require fresh CI on the exact head after rebasing, review authorization/ownership checks and MongoDB write behavior, then run the combined unit/static tests, isolated-local-Mongo integration tests, type-check, and frontend build.
- Keep all changes in review until manual role-based acceptance is completed in a safe non-production environment. Never use Atlas/production records as test fixtures.

## Snapshot caveat

PR base relationships and mergeability can change. Re-fetch each PR's current head SHA, base, changed files, conflict state, and CI immediately before any future integration decision. This document records the observed dependency graph; it does not change PR targets or merge anything.

## Finance PR #1 vs Student Documents PR #21

The current PR snapshots share these seven files: `package.json`, `server/models/index.ts`, `server/routes.ts`, `src/components/AdminDashboard.tsx`, `src/components/StudentPortal.tsx`, `src/services/api.ts`, and `src/types.ts`.

- #21 is not an independent mainline feature: its base is #20's `feature/parent-teacher-meetings` branch. Keep its dependency on the parent chain intact; do not retarget it directly to `main` merely to clear a conflict.
- #1 targets `main` and is a broad finance/auth/API change. Keep it isolated while its conflict state is unresolved; review its changes to payment behavior and finance permissions before any integration.
- Reconcile shared exports, route mounting, test scripts, API methods, dashboard navigation, and student-portal state changes explicitly. In particular, do not overwrite #21's document-request UI or #1's finance/payment changes with whole-file conflict resolution.
- No fixed merge precedence between #1 and #21 is approved yet. First review their current full diffs and tests against the latest common base, resolve each PR's reported conflict state, then choose the safer order. After the first shared-file integration, rebase the other branch and rerun all checks on its new exact head.
