# Phase 1 — Repository Audit (Draft)

**Repository:** `asifjanmsd786-droid/school-college-management-system`  
**Audit branch:** `audit/phase1-clean-baseline`  
**Source branch:** `integration/fyp-final-vercel`  
**Source commit:** `ec6cf396f0af60c9e9b9be060178ac7ea8150e16`  
**Default branch:** `main`

This is a source inventory and audit plan, not a production-readiness certification. A feature is complete only after its real workflow and relevant tests are verified.

## 1. Repository structure

- The repository is public; its default branch is `main`.
- The source branch contains 289 tracked files, including 61 TypeScript test files (29 integration tests).
- Its Express route declarations have unique method/path pairs in the current source scan; no duplicate route registrations were found in `server/routes.ts`.
- The source branch is an integrated candidate, not a replacement for `main`. It has a separate history and will not be merged without a reviewed comparison and passing verification.
- All existing branches and the old backup repository remain untouched.

## 2. Technology and modules found

- React, TypeScript and Vite frontend.
- Node.js/Express backend with MongoDB/Mongoose.
- JWT authentication and role-based route middleware.
- Admin, teacher and shared student/parent portal components.
- Additional backend modules and models for attendance, fees/refunds, results/rechecks, homework, transport, inventory, library, staff leave/training/performance/workload, student documents/requests, parent-teacher meetings and notifications.
- Source presence is not proof of working end-to-end behavior.

## 3. Initial verified findings

### Repository documentation
- README clone instructions need to be checked against the new GitHub repository URL.
- Deployment documentation and config need alignment with the requested separate topology: Vercel frontend, Railway backend, MongoDB Atlas.

### Gemini model configuration
- The AI service currently uses the model literal `gemini-3.8-flash`.
- `.env.example` does not declare `GEMINI_MODEL`.
- Centralize the backend model setting while preserving `gemini-3.8-flash` as the default. Do not expose or request the API key.

### Parent-child linking
- The parent portal has a student-name/class/roll-number discovery flow.
- The confirmation endpoint must revalidate the same identity tuple server-side, not rely only on a submitted student ID and father name.
- Legacy linking and parent-registration paths still need review for admission-number/date-of-birth usage. The required workflow is guardian/father name plus student name, class and roll number.

### JWT security
- JWT secret handling must fail closed and require an explicit strong secret. No actual environment values are accessed.
- Any required manual configuration will be documented by variable name and location only.

### Deployment
- `railway.json` and `vercel.json` exist.
- Current Vercel configuration includes the Express server entry as a function; this needs review because the requested target is Vercel for the frontend and Railway for the backend.
- No production service, environment variable, database data or deployment has been changed.

### CI
- Workflow uses Node 22, starts an isolated MongoDB replica set, runs unit/integration tests, type-checks, builds and audits dependencies.
- The workflow currently uses `npm install`; reproducible `npm ci` behavior and lockfile consistency still need verification.
- CI must be checked on this exact audit branch before reporting success.

## 4. Verification status

- This branch is an isolated audit baseline and is not merged into `main`.
- No feature is marked completed solely because its route, component or model exists.
- API/database/frontend flow tracing, role and ownership tests, integration verification, TypeScript validation and build verification are pending.
- Production deployment and database mutation are out of scope until explicit approval.

## 5. Secret and data boundary

- No real `.env` file values, MongoDB URI, API keys, JWT credentials, student records or admin passwords are inspected or displayed.
- Only variable names and example configuration files may be reviewed.
