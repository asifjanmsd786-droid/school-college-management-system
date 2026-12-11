# Phase 1 — Repository Audit (Draft)

**Repository:** `asifjanmsd786-droid/school-college-management-system`  
**Audit baseline branch:** `audit/phase1-integrated-baseline`  
**Baseline source branch:** `integration/fyp-final`  
**Baseline commit:** `2e1bb4a91a59b1b0cb8b13e26b9cf1b3110a4da0`  
**Default branch at inspection:** `main` (`40171c03120983d5ff69182a65b34cbbd6c797c8`)

> This is a preliminary source-code inventory, not a production-readiness certification. A feature is not considered complete until its end-to-end behavior and relevant tests are verified.

## 1. Repository and branch findings

- The repository is public and its default branch is `main`.
- The repository contains 191 branches at the time of inspection: 26 `audit/*`, 81 `feature/*`, 44 `fix/*`, 22 `security/*`, 7 `test/*`, 5 `integration/*`, 2 `ops/*`, 2 `ui/*`, 1 backup branch and `main`.
- No open pull requests or open issues were returned by the repository API at inspection time.
- The selected integrated baseline contains 267 tracked files, including 50 TypeScript test files (28 integration-test files).
- `integration/fyp-final` is not a safe direct replacement for `main`: comparison reports it as diverged, 899 commits ahead and 2 behind, with 174 changed files. No merge or history rewrite is performed by this audit.
- Existing branches are preserved.

## 2. Implemented source areas found

- React/TypeScript/Vite public website.
- Admin and faculty dashboard, including the Admin AI Assistant.
- Shared Student/Parent portal: the app routes parent and student roles into `StudentPortal`; parent-specific data loading and child selection are implemented there.
- Teacher portal.
- Express/Mongoose backend and MongoDB models.
- Additional backend modules are present for finance, inventory, library, parent-teacher meetings, permission consents, staff performance/training/workload, student behavior/documents/exit/pickup/support, teacher daily attendance/leave/lesson planning/substitution, and transport.
- The presence of routes, components or models alone does not establish that each workflow works end-to-end.

## 3. Verified code-level findings requiring follow-up

### Documentation and repository identity
- README clone instructions still point to the old repository: `asifgul21704-arch/school-college_managment-system`.
- README and environment/deployment instructions need review against the new repository and the requested Vercel-frontend/Railway-backend architecture.

### Gemini configuration
- The AI service uses the literal model name `gemini-3.8-flash` in the provider request and status responses.
- `.env.example` does not currently declare `GEMINI_MODEL`.
- The model must be centralized in server-side configuration while preserving `gemini-3.8-flash` as the default. No API key values are inspected or required for this change.

### AI endpoint access
- The admin AI query endpoint is mounted at `/api/admin/ai/query`.
- Its route uses rate limiting, token authentication, and an Admin/Super Admin role gate.
- Runtime authorization and data-scope behavior still require integration verification.

### JWT configuration
- Production mode rejects missing, placeholder, default, and short JWT secrets.
- Non-production mode currently falls back to a source-defined default secret when `JWT_SECRET` is absent. Review whether this should fail closed outside automated tests as well; do not alter credential configuration without a tested compatibility plan.

### Class substitution test coverage
- The integrated baseline has a dedicated `teacherSubstitution.integration.test.ts` with conflict-free timetable-slot assignment, cancellation/audit, wrong-weekday, inactive-teacher and role-access cases.
- It does not contain the specific minute-slot overlap/status-race/audit-rollback test described in the handover prompt. That coverage must be added or verified against the dedicated feature branch before claiming those cases are covered.

### CI and deployment
- The integrated baseline workflow initializes an isolated MongoDB replica set, runs unit and integration test discovery scripts, TypeScript validation, and a frontend build.
- The workflow currently uses `npm install`; clean `npm ci`/lockfile reproducibility remains unverified.
- Railway and Vercel configuration files exist. Their exact compatibility with the requested separate frontend/backend topology remains unverified.
- No production deployment, service setting, database data, or environment secret has been changed.

## 4. Verification status

- This branch is an isolated audit baseline. It is not merged into `main`.
- CI must run on this exact baseline before its test/build state can be reported.
- No feature is marked fully complete from file presence alone.
- Further module-by-module API, model, authorization, frontend integration, and test review is pending.

## 5. Safety boundaries observed

- No real environment values, tokens, database URIs, student records, or admin credentials were requested or displayed.
- No production database operation, deployment, purchase, force-push, branch deletion, or merge was performed.
