# School and College Management System with AI Assistant

**Deployment status:** Integrated Vercel preview is being prepared and verified. The existing legacy deployment and its public domain have not been changed. The project is not marked production-ready until the exact final branch passes CI, build, database, and role-based runtime checks.

A full-stack School and College Management System with an integrated AI Assistant, built with React, TypeScript, Vite, Node.js, Express, and MongoDB/Mongoose. The React website and Express API are designed to run together from one application origin.

## Project overview

The application supports day-to-day academic and administrative workflows for a school or college.

### Main modules

- Role-based portals for super admin, admin, teachers, students, and parents
- Student, parent, and teacher management
- Classes, sections, subjects, and teacher assignments
- Admissions and parent/student registration
- Attendance, QR attendance, timetable, exams, and results
- Fee vouchers, manual bank-deposit submissions, payment verification, refunds, and finance reports
- Homework, assignments, teacher lesson planning, and student submissions
- Library, inventory, transport, and resource booking
- Student ID cards, document requests, parent consent records, visitor passes, pickup contacts, behavior/merit records, and support requests
- Scholarships/concessions, announcements, notifications, parent-teacher meetings, and school website content
- AI Assistant with role-scoped access controls

Payment provider gateways remain disabled until real provider APIs and signed verification callbacks are configured. SMS is explicitly simulated until a real SMS provider is configured. School collection bank accounts must be entered by an authorized administrator; the app does not ship fabricated account numbers.

## Technology

| Layer | Stack |
|---|---|
| Frontend | React 19, TypeScript, Vite |
| Styling | Tailwind CSS |
| Backend | Node.js 22, Express |
| Database | MongoDB Atlas, Mongoose |
| Authentication | JWT, bcryptjs |
| Build tooling | Vite, TypeScript, tsx |

## Requirements

- Node.js **22.18.x** (Node 22 line)
- npm
- MongoDB Atlas or another persistent MongoDB replica set/sharded cluster for transaction-dependent workflows

## Run locally

1. Clone the repository:

   ```bash
   git clone https://github.com/asifgul21704-arch/school-college_managment-system.git
   cd school-college_managment-system
   ```

2. Install dependencies:

   ```bash
   npm install
   ```

3. Create your local environment file.

   **Windows PowerShell:**

   ```powershell
   Copy-Item .env.example .env
   ```

   Add your own values to `.env`. At minimum, configure `MONGODB_URI` and a unique `JWT_SECRET`. Set `CORS_ORIGIN` only when the browser frontend is hosted on a different origin from the API. Keep all real credentials out of Git and chat.

4. Start development:

   ```bash
   npm run dev
   ```

   The default API/development server port is **3000**.

5. Run checks and create a production client build:

   ```bash
   npm test
   npm run lint
   npm run build
   ```

6. Run real MongoDB integration tests against an isolated replica set:

   ```bash
   npm run test:integration
   ```

   Set `MONGODB_TEST_URI` to a disposable test replica set. Never point integration tests at a production database.

## Integrated Vercel deployment

The integrated deployment uses **one Vercel Express project** for the website and API:

- Vercel detects the root `server.ts` Express entrypoint.
- `npm run build:vercel` builds the React/Vite frontend and copies its output from `dist/` into `public/`.
- Vercel serves `public/` assets from its CDN and routes application/API requests to the Express function.
- Frontend requests use the same-origin `/api` path. Do not configure a separate `VITE_API_BASE_URL` for this integrated deployment.
- Use Node.js 22.x, repository root, Express framework, and leave output directory unset.
- `npm install` is a temporary install-command workaround while the lockfile's optional platform entries await a clean `npm ci` verification.

### Required Vercel environment variables

The owner must enter secret values directly in the Vercel dashboard. Never paste them into chat or commit them to source control.

- `NODE_ENV=production`
- `MONGODB_URI` — persistent MongoDB Atlas URI
- `JWT_SECRET` — unique random value, at least 32 characters
- `DISABLE_AUTO_SEED=true`
- `ALLOW_PRODUCTION_SEED=false`
- `TRUST_PROXY=1`
- `MONGO_MAX_POOL_SIZE=5`
- `MONGO_MIN_POOL_SIZE=0`
- `FRONTEND_URL` and `APP_PUBLIC_URL` set to the integrated app's exact origin for password-reset links.

Vercel preview and production runtimes activate strict production/Atlas/no-seed/JWT guards. The explicit local `vercel dev` environment remains development mode.

Optional integrations include `GEMINI_API_KEY` and SMTP settings. Do not expose server secrets through `VITE_*` variables.

### Storage and payment configuration

- Vercel uploads use MongoDB-backed storage because function filesystems are ephemeral.
- Private document access remains authenticated and ownership-scoped.
- Legacy local-filesystem uploads are not migrated automatically; review any existing files before a live cutover.
- Payment slip uploads use the private document flow. Online gateways are disabled until verified provider integrations exist.
- Admins can add/remove official school collection bank accounts under **Admin → Payments → Settings**. The API validates configured active accounts and Pakistan IBAN format. Parent bank-deposit submission remains unavailable until a real active school account is configured.
- SMS status is marked `Simulated`; no SMS is claimed as delivered without a provider.

Do not attach the existing live domain or perform production cutover until the exact final branch passes CI, clean install, dependency audit, frontend build, MongoDB integration tests, and runtime checks for login, roles, payments, uploads, and deep links.

## Environment variables

See [`.env.example`](.env.example) for the local template. Important server-side settings include:

- `NODE_ENV`, `PORT`
- `MONGODB_URI`
- `JWT_SECRET`
- `CORS_ORIGIN` (only for cross-origin frontend/API setups)
- `UPLOAD_STORAGE_DIR` (local/Railway persistent volume)
- Optional `GEMINI_API_KEY` and SMTP settings
- Optional one-time bootstrap configuration

Never commit `.env`, database credentials, JWT secrets, SMTP passwords, or API keys. Use your hosting provider's secret/environment-variable manager.

## Security and engineering notes

- Keep secrets server-side; never expose them through `VITE_*` variables.
- Use a unique production JWT secret (at least 32 random characters).
- Keep `ALLOW_PRODUCTION_SEED=false` and `DISABLE_AUTO_SEED=true` unless a deliberate, reviewed migration is being performed.
- Production and MongoDB Atlas never import bundled local demo data.
- Use an isolated MongoDB replica set for integration tests.
- Do not describe the project as production-ready until the target deployment's database connectivity, authentication, authorization, uploads, and critical workflows have been verified.

## Current verification status

- Integrated draft branch: `integration/fyp-final-vercel`
- Draft PR: [#168 — integrated FYP and Vercel preparation](https://github.com/asifgul21704-arch/school-college_managment-system/pull/168)
- Current branch contains 34 unit-test files and 29 MongoDB integration-test files.
- Latest completed exact-branch unit/static run before the newest test-helper changes: 207/207 passed.
- Latest completed MongoDB integration run: 72/100 passed; 28 failed. Subsequent fixes cover isolated refund-fixture cleanup, acknowledgement DB connection, parent conflict assertions, inactive-account assertions and refund-adjusted collection expectations; these changes still need a successful rerun.
- The latest Actions attempts fail before runner assignment (`steps: null`, no logs URL). A rerun was attempted; no runner was allocated. The account/repository-specific cause is not yet confirmed.
- TypeScript, integrated Vercel build, static output verification and dependency audit have not been verified on the latest head. The workflow now attempts these independent checks even when integration tests fail.
- A previous Vercel staging build on an older commit passed 51 unit tests, TypeScript checking and frontend build. It does not verify the current branch.
- The current branch removes `data/db.json`; the default `main` branch still contains it until the Draft PR is reviewed and merged. Repository visibility is currently Private.
- The owner must enter `MONGODB_URI`, `JWT_SECRET`, SMTP and optional AI provider credentials directly into the local/hosting environment. No credential values are stored in this branch.

The project remains draft-only. No production database, secret values, billing settings, custom domains, or live deployment are changed by this branch.

## Final-year project materials

- [FYP readiness checklist](docs/fyp/readiness-checklist.md)
- [ER, use-case and data-flow diagrams](docs/fyp/architecture-diagrams.md)
- [Five-minute role demo scripts](docs/fyp/demo-script.md)
- [Local setup guide](docs/fyp/local-setup.md)
- [Project report outline](docs/fyp/report-outline.md)
- [FYP defect and verification log](docs/fyp/bug-log.md)
- [Manual role-based acceptance test record](docs/fyp/manual-acceptance-template.md)
- [Legacy verification scripts](tests/README.md)
