# Railway Free migration preparation (2026-12-03)

This is a preparation runbook only. It does not change production services, variables, domains, volumes, or the MongoDB database.

## Current production snapshot

- Railway project: `balanced-rebirth`
- Environment: `production`
- Service: `school-college_managment-system`
- Source: `asifgul21704-arch/school-college_managment-system`, branch `main`
- Runtime domain: `school-collegemanagment-system-production.up.railway.app`
- Container port: `8080`
- Persistent volume: `uploads`, mounted at `/data/uploads`, capacity `500 MB`
- Current Railway service uses Node.js; repository requires Node `>=22.18.0`; package start command is `tsx server.ts`.
- Application reads `UPLOAD_STORAGE_DIR`; when set to `/data/uploads`, public images are served from `/uploads`.

Do not copy secrets into this document. Required variable names observed on the service:
`ALLOW_PRODUCTION_SEED`, `APP_PUBLIC_URL`, `CORS_ORIGIN`, `DISABLE_AUTO_SEED`, `JWT_SECRET`, `MONGODB_URI`, `NODE_ENV`, `SMTP_FROM`, `SMTP_PORT`, `SMTP_SECURE`, `UPLOAD_STORAGE_DIR`.

## Railway Free limits to validate

- $0 monthly subscription, $1 monthly resource credit.
- One project, up to three services.
- Per service: up to 1 vCPU and 0.5 GB RAM.
- One 0.5 GB volume per project.
- Free services sleep after roughly 5–10 minutes without outbound traffic and wake on the next request.
- When the monthly $1 credit is exhausted, services stop until the next cycle or plan change.
- Trial-created stateful volume data is subject to deletion 30 days after trial-credit expiry. Download uploads before the expiry/grace period ends.

The existing 500 MB volume is at the Free plan's stated 0.5 GB capacity, but the app's RAM and monthly usage must be tested. Do not assume the $1 credit is enough for a month.

## Backup procedure — run from the owner's Windows PC

1. Install/update Railway CLI and sign in:
   `railway login`
2. Download the entire mounted uploads directory to a local folder (use the exact project/environment/volume selectors):
   `railway volume files --volume uploads --project 5079c9f5-64a4-4ef3-9fbe-6c9828e3c55f --environment 2ce5f9ad-519c-4419-b5d3-69ba2985d12e download / ./railway-uploads-backup`
3. Confirm the download completed, inspect file count and sizes, and make a second copy on a separate drive. Do not delete or rename anything in Railway.
4. Create a MongoDB Atlas logical backup on the owner's own PC using MongoDB Database Tools:
   `mongodump --uri "<YOUR_ATLAS_URI>" --out "./atlas-backup"`
   The owner enters the URI locally; never paste it into ChatGPT, GitHub, this document, or a public log. Confirm the dump contains the expected database/collections. Do not run `mongorestore` against production as part of preparation.
5. Keep the local backups private and do not commit them to Git.

## Railway Free transition checklist

1. In Railway > Plans, select the Free plan only when the account presents that option. No paid upgrade or paid feature is authorized.
2. Confirm the existing project/service/volume remain visible and the volume is still mounted at `/data/uploads`.
3. Check service limits and verify `UPLOAD_STORAGE_DIR=/data/uploads` in the dashboard without exposing any secret values.
4. Re-deploy only after the Free plan is selected and the user explicitly approves the deployment.
5. Verify health endpoint, authentication, all portals, image URLs, document access, ID cards, notifications, and AI routes.
6. Watch monthly usage. If the $1 credit is exhausted, the service can stop; no paid fallback is automatic.

## Rollback and safety rules

- Do not delete the Railway service or `uploads` volume.
- Do not detach/remount the production volume.
- Do not alter production environment variables or MongoDB records during preparation.
- Do not switch the Vercel frontend API URL until the backend has passed the full smoke test.
- Keep the local uploads backup and Atlas dump until the new hosting path is verified.
- If Railway Free is unavailable or cannot run the app within limits, stop and present options; do not select a paid plan.
