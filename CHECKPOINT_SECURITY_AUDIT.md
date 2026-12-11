# Controlled Checkpoint — Security/Auth & db.json Audit

Date: 2026-10-06
Base: Shawan-School-College-CHECKPOINT-PHASE1

## Scope

This checkpoint intentionally does NOT migrate the application to MongoDB. It only:
- removes legacy hardcoded credential initialization from `backend/server/db.ts`;
- adds secure, idempotent MongoDB first-admin initialization from environment/setup values;
- makes authentication prefer MongoDB while retaining a legacy JSON fallback for not-yet-migrated accounts;
- prevents `db.json` user credentials from being imported into MongoDB by the seed routine;
- inventories live `db.json`/`db.ts` usage;
- keeps `db.json` and `backend/server/db.ts` in place for compatibility;
- removes the remaining `gemini-2.5-flash` documentation reference and keeps `GEMINI_MODEL` centralized.

## Exact changed files

1. `backend/server/db.ts`
2. `backend/server/config/seed.ts`
3. `backend/server/config/initializeAdmin.ts` (new)
4. `backend/server/routes.ts`
5. `backend/server.ts`
6. `README.md`

No frontend files were changed in this checkpoint.

## Credentials removed from backend/server/db.ts

Removed hardcoded password values:
- `AdminPassword123!`
- `TeacherPassword123!`
- `StudentPassword123!`

Removed the five hardcoded demo/default account records that were created by `createInitialData()`:
- `admin@shawanschool.edu.pk`
- `office@shawanschool.edu.pk`
- `teacher@shawanschool.edu.pk`
- `student@shawanschool.edu.pk`
- `parent@shawanschool.edu.pk`

The legacy JSON database was NOT deleted. Existing hashes in `backend/data/db.json` remain part of the compatibility store and are explicitly excluded from MongoDB credential seeding.

## MongoDB authentication initialization

`backend/server/config/initializeAdmin.ts` now:
- reads `ADMIN_EMAIL`, `ADMIN_INITIAL_PASSWORD`, `ADMIN_NAME`, and `ADMIN_PHONE` from environment/setup;
- requires email and initial password together;
- requires an initial password of at least 12 characters;
- creates exactly one `super_admin` account only when the configured email does not already exist;
- never overwrites an existing account password or role;
- refuses to elevate an existing non-admin account;
- hashes the initial password with bcrypt (cost 12).

`backend/server.ts` invokes this initializer after MongoDB connection and the non-credential seed operation.

`backend/server/config/seed.ts` no longer imports `users` or their password hashes from `db.json`.

## Authentication compatibility bridge

`POST /api/auth/login` now checks active MongoDB users first. If a matching MongoDB account exists, a failed password immediately returns `401` and never falls back to JSON.

If no MongoDB account exists for the email, the existing JSON-backed account is still allowed to authenticate. This is deliberately temporary and preserves existing login behavior while individual account/module migrations are performed later.

## db.json / db.ts live usage inventory

`backend/server/routes.ts` remains the main live consumer of `db.ts` and currently contains:
- 98 `db.getData()` calls
- 58 `db.save()` calls
- 42 `db.logAudit()` calls
- 198 total live `db.*` operations

The live route families using the legacy store are:

### Authentication / relationships
- `/auth/login` (legacy fallback only)
- `/auth/register-student`
- `/auth/register-parent`
- `/parents/link-student`
- `/parents/find-child`
- `/parents/confirm-link-child`
- `/parents/unlink-child`
- `/admin/parent-links`
- `/admin/parent-links/link`
- `/admin/parent-links/unlink`
- `/parents`
- `/parents/my-students`
- `/auth/me`

### Dashboard / settings
- `/dashboard/stats`
- `/settings` GET/PUT

### Core school data
- `/students`
- `/teachers`
- `/classes`
- `/sections`
- `/subjects`
- `/admin/teacher-assignments`
- `/admin/enrollments`
- `/admin/enrollments/history/:studentId`
- `/admin/enrollments/transfer`

### Academic / finance
- `/attendance`
- `/attendance/batch`
- `/attendance/student/:studentId`
- `/fees`
- `/fees/:id/pay`
- `/timetable`
- `/exams`
- `/results`
- `/results/:id/publish`

### Public/content/admin content
- `/announcements`
- `/events`
- `/gallery`
- `/contact`
- `/notifications`
- `/users`
- `/audit-logs`

### Portal / AI / teacher operations
- `/portal/ai/query`
- `/teacher/dashboard`
- `/teacher/profile`
- `/teacher/classes`
- `/teacher/students`
- `/teacher/attendance`
- `/teacher/exams`
- `/teacher/results`
- `/teacher/timetable`
- `/teacher/ai/query`
- `/teacher/ai/execute-action`

`backend/server/db.ts` itself reads/writes `backend/data/db.json` and provides the legacy in-memory store.

`backend/server/auth.ts` imports the legacy `User` type from `db.ts`; it does not itself call `getData()`/`save()`.

`backend/server/config/seed.ts` still reads `backend/data/db.json` as a source for the controlled data-seeding/migration process. It no longer imports credential records from the `users` array.

`backend/data/db.json` remains intentionally present.

## Migration strategy prepared

The legacy store will be migrated module-by-module, with each module following:

Route -> auth/RBAC -> validation -> controller/service -> repository -> Mongoose model -> MongoDB

For each module:
1. identify every legacy read/write;
2. map the legacy shape to the existing Mongoose model;
3. add a repository/service adapter without changing the API contract;
4. dual-read/compatibility only where required;
5. switch writes to MongoDB;
6. verify API behavior and frontend regression;
7. run lint/build/tests;
8. checkpoint before proceeding.

The first recommended module is **Students**, because it is a central dependency for parents, attendance, fees, exams/results, AI queries, and reporting. Authentication remains a controlled bridge until the student/user migration is complete.

## Gemini audit

Central configuration is `backend/server/config/gemini.ts`.

Only this configuration reads:
- `GEMINI_API_KEY`
- `GEMINI_MODEL`

Project-wide search found no hardcoded API key and no remaining:
- `gemini-2.5-flash`
- `gemini-1.5-flash`
- `gemini-1.5-pro`
- `gemini-2.0-flash`

Current model references are only configuration/documentation values using `GEMINI_MODEL=gemini-3.8-flash`.

## Verification status

`npm install`: **FAILED / timed out**. Earlier reproduction showed npm registry DNS failure (`EAI_AGAIN` for `registry.npmjs.org`); this run again exceeded the execution timeout.

`npm run lint`: **NOT PASSED**. Actual result:
`TS2688: Cannot find type definition file for 'vite/client'` (exit code 2), because dependencies are unavailable.

`npm run build`: **NOT PASSED**. Actual result:
`TS2688: Cannot find type definition file for 'vite/client'` (exit code 2), because dependencies are unavailable.

Backend direct TypeScript check also cannot complete because `@types/node` is not installed.

Therefore this checkpoint makes **no claim that lint/build passed**.

## Stop condition

STOP HERE. Do not begin the next MongoDB module migration automatically.
