# Vercel backend preview deployment

This branch is prepared for a separate Vercel Express backend project. The existing Vercel frontend project must remain connected to `main`; do not switch its production branch or overwrite its environment variables.

## Project settings

- Git repository: `asifgul21704-arch/school-college_managment-system`
- Branch for preview testing: `feature/vercel-backend-preview`
- Root directory: repository root
- Framework: Express
- Node.js: 22.x
- Install command: `npm install` (the current lockfile is missing several optional platform entries, so `npm ci` fails until the lockfile is regenerated)
- Build command: `echo \"No separate frontend build is required for the API service\"` (prevents the root Vite build from becoming the Express output folder)
- Output directory: leave blank / unset
- Node.js runtime: 22.x
- TypeScript compilation uses the repo's minimal `ImportMetaEnv.DEV` declaration instead of requiring `vite/client` in the backend build.
- Do not attach the existing frontend custom domain to this backend project.

## Environment variables to add manually in Vercel

Add these in the backend project's Production and Preview environments as appropriate. Secret values must be entered by the project owner directly in Vercel; never paste them into chat or source control.

Required:
- `NODE_ENV=production`
- `MONGODB_URI` (same persistent Atlas database URI the owner chooses)
- `JWT_SECRET` (unique random value, at least 32 characters)
- `DISABLE_AUTO_SEED=true`
- `ALLOW_PRODUCTION_SEED=false`
- `CORS_ORIGIN` (exact live frontend origin: `https://school-college-managment-system-tpc.vercel.app`)
- `TRUST_PROXY=1`
- `MONGO_MAX_POOL_SIZE=5`
- `MONGO_MIN_POOL_SIZE=0`

Optional integrations:
- `GEMINI_API_KEY`
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`

Vercel supplies `VERCEL=1` and the port automatically. Do not add a `PORT` variable unless Vercel specifically requires it.

## Upload storage behavior

- Vercel runtime uploads are stored in MongoDB, not the ephemeral function filesystem.
- Vercel upload maximum is 3 MiB to stay below the standard request-body ceiling for Base64 JSON uploads.
- Existing Railway/local upload behavior remains local-filesystem based with its 5 MiB limit.
- Private document reads still require authentication and the existing student/parent/teacher ownership checks.
- Public media retrieval is limited to public school-media JPEG, PNG, and WebP files.

## Cutover checklist

1. Wait until the Vercel account's daily deployment quota is available.
2. Create a separate backend project using the settings above and deploy this branch as a preview first.
3. Add the environment variables manually in the Vercel dashboard.
4. Test health, login, role permissions, private document access, public media, and upload size limits.
5. Only after the preview passes, update the frontend project's `VITE_API_BASE_URL` manually to the backend project's origin (no `/api` suffix is required) and redeploy the frontend.
6. Keep Railway and the current live frontend unchanged until the owner explicitly approves cutover.

Do not migrate existing Railway-volume files automatically: they must be copied from the old storage volume or remain available from the old backend until separately migrated.
