# Integrated Vercel preview deployment

This branch prepares one integrated Vercel Express application: the existing React/Vite frontend and the Express API are served from the same project and same origin. The currently live frontend project and its domain remain unchanged until the owner explicitly performs the final cutover.

## Project settings

- Git repository: `asifgul21704-arch/school-college_managment-system`
- Branch for preview testing: `integration/fyp-final-vercel`
- Root directory: repository root
- Framework: Express
- Node.js: 22.x
- Install command: `npm install` (temporary workaround; `npm ci` still fails because the committed lockfile is missing optional platform package entries)
- Build command: `npm run build:vercel`
- Output directory: leave blank / unset
- The build runs Vite, then copies the generated `dist/` output into `public/` for Vercel's static asset CDN.
- Vite uses `publicDir: false` so a generated `public/` folder is not accidentally re-imported on later builds.
- The root `server.ts` remains the Express entrypoint. On Vercel it uses `public/index.html` for SPA fallback; local/Railway continues to use `dist/`.
- `vercel.json` includes `public/index.html` in the Express function bundle for the SPA fallback.
- Frontend API requests use same-origin `/api`; do not set `VITE_API_BASE_URL` to a separate backend URL for the integrated project.
- Do not attach the current live custom domain until preview runtime and end-to-end checks pass.

## Environment variables to add manually in Vercel

Secret values must be entered by the project owner directly in Vercel; never paste them into chat or source control.

Required:
- `NODE_ENV=production`
- Vercel preview and production runtimes are treated as production-like even if `NODE_ENV` is accidentally omitted; only local `vercel dev` remains development mode. This keeps JWT, Atlas-only, and no-seed guards active on previews.
- `MONGODB_URI` (the persistent Atlas URI selected by the owner)
- `JWT_SECRET` (unique random value, at least 32 characters)
- `DISABLE_AUTO_SEED=true`
- `ALLOW_PRODUCTION_SEED=false`
- `TRUST_PROXY=1`
- `MONGO_MAX_POOL_SIZE=5`
- `MONGO_MIN_POOL_SIZE=0`
- `FRONTEND_URL` and `APP_PUBLIC_URL` set to the integrated app's exact HTTPS origin for password-reset links. Production SMTP refuses localhost or non-HTTPS reset URLs; Vercel's `VERCEL_URL` is used as a safe preview fallback when no stable public URL is configured.

For same-origin frontend/API requests, `CORS_ORIGIN` and `VITE_API_BASE_URL` are not required. If a separate trusted origin is later used, set `CORS_ORIGIN` to that exact origin.

Optional integrations:
- `GEMINI_API_KEY`
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`

Vercel supplies `VERCEL=1` and the port automatically. Do not add a `PORT` variable unless Vercel specifically requires it.

## Upload storage behavior

- Vercel runtime uploads are stored in MongoDB, not the ephemeral function filesystem.
- Vercel upload maximum is 3 MiB to stay below the standard request-body ceiling for Base64 JSON uploads.
- Upload handling verifies JPEG, PNG, WebP, and PDF file signatures against the declared MIME type before storage.
- Existing Railway/local upload behavior remains local-filesystem based with its 5 MiB limit.
- Private document reads still require authentication and the existing student/parent/teacher ownership checks.
- Public media retrieval is limited to public school-media JPEG, PNG, and WebP files.
- Existing Railway-volume files are not migrated automatically. Any existing documents/media that must be retained need a separate owner-approved migration or an explicit legacy-file availability plan before cutover.
- The tracked `data/db.json` export is removed from this draft branch and ignored by Git. Legacy migration data can only be loaded when the owner explicitly sets `DB_FILE_PATH` to an external local file; no bundled student/user dataset is loaded by default. Production and MongoDB Atlas always block legacy local imports, regardless of override flags.
- Demo seeding is blocked in production before opening a database connection, and the CLI no longer bypasses its explicit local opt-in. The guarded `npm run seed:demo` workflow remains available for local synthetic demo records.
- Legacy seeding no longer creates a privileged administrator with a hardcoded default password, and the login route no longer accepts a hardcoded demo-parent password bypass. Super-admin provisioning remains through the separate bootstrap workflow.

## Verification and cutover checklist

1. Deploy this branch to a Vercel preview with target `staging`/preview only.
2. Owner adds the required environment variables manually in the Vercel dashboard.
3. Verify the health endpoint, database connectivity, login/logout, each role's permissions, uploads, private documents, public media, and frontend deep links.
4. Run unit tests, real MongoDB integration tests, TypeScript check, and frontend build; record exact successful results. The Vercel staging build command now runs a dependency audit summary, unit tests, TypeScript check, and integrated frontend build. GitHub Actions separately runs the real MongoDB integration test.
5. Resolve the dependency lockfile issue and investigate all reported dependency vulnerabilities before calling the project production-ready. The legacy `data/db.json` export has been removed from this branch; the base branch still contains it until this draft is reviewed and merged. A build-time audit summary script reports vulnerable package names/severities on the next available Vercel build.
6. Only after all checks pass, the owner may attach the chosen public domain to this integrated project. No separate frontend API origin is required because the app and API share one origin.
7. Keep the existing live frontend, Railway service, and production database unchanged until the owner explicitly approves cutover.

This preview is not a production release. Do not run production deployments, migrations, or data changes from this branch without explicit owner approval.


## Integrated FYP branch notes

- This branch is stacked on `audit/teacher-scope-all-modules-v2` (PR #164), which contains the full module feature chain. Do not merge this layer before its base stack.
- Unit tests are discovered dynamically by `scripts/run-unit-tests.mjs`; the MongoDB replica-set integration suite remains separate.
- Payment gateways remain disabled until the owner configures verified provider integrations. Default bank accounts are intentionally empty; the owner must enter real school collection accounts in Admin > Payment Settings.
- Payment SMS results are explicitly marked `Simulated` until a real SMS provider is configured.
- The configurable current academic year is maintained in Admin > School Settings and is used by new enrollment/assignment/exam flows.
- Enrollment, teacher-assignment, and exam model defaults/DTO fallbacks now use the same shared academic-year policy rather than separate hardcoded year strings.
- The empty-attendance dashboard state is shown as unknown rather than 100%.
- Teacher-substitution assignment validates that the original teacher is not being assigned as their own substitute before checking the substitute's leave status; the MongoDB integration regression covers the self-substitution case.
- Administrators can complete either Scheduled or Acknowledged substitute coverage after the period ends; the integration suite verifies the acknowledged-state transition and audit entry.
- GitHub Actions runner allocation and Vercel Free daily deployment quota are external verification blockers; do not treat a source-only review as a successful build.


## Latest integration review notes

- The shared loader is imported by the application bootstrap and all role portals.
- Public API diagnostics now describe the same-origin `/api` setup; they no longer instruct users to configure a separate Railway API URL.
- The dependency audit helper fails closed when npm returns invalid/empty JSON or an audit-service error. It blocks high and critical findings while reporting lower severities.
- GitHub CI now runs `npm run build:vercel` and asserts that `public/index.html` and `public/assets` are present, so the integrated static-copy step is covered by the workflow.

- Legacy fabricated bank-account numbers, wallet numbers, and the old sample bank-deposit instruction text are filtered from payment settings. Wallet payment details and unverified gateways remain disabled.
- Admin > Payments > Settings now lets an administrator add/remove school-owned collection bank accounts, validates Pakistan IBAN format, and saves the configured accounts. Until a real account is added, the parent payment form blocks submission and tells the parent to contact the school office.
- The payment API independently checks that at least one active official account exists and that the submitted bank selection is configured (or the explicit other-bank transfer option); frontend-only disabling is not relied on for enforcement.
- The lockfile top-level and root package metadata now match `package.json`; this is not a substitute for a clean `npm ci` run. Optional platform package resolution still needs validation on a real clean runner.
- Latest source-only checks do not replace a successful CI run. GitHub Actions currently fails before runner assignment, so tests, type-check, and production build must be re-run on the exact final head.

- Transport vehicle capacity edits now lock the shared vehicle record and count active assignments across every route assigned to that vehicle, preventing concurrent reservations from exceeding the shared capacity.
- The Vercel Permissions-Policy allows camera access only to the same origin so QR attendance can scan, while microphone and geolocation remain disabled.
- The unit suite now also checks package-lock metadata and Vercel camera permissions.


Current integrated tree audit: 28 unit-test files and 29 MongoDB integration-test files; the `test:integration` script includes all 29 with no missing or nonexistent paths.
