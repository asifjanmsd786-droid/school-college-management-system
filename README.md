# Shawan School & College — Full-Stack School Management System

Organized full-stack project for Shawan School & College, Paharpur, D.I. Khan.

## Project structure

```text
frontend/   React + TypeScript + Vite + Tailwind UI
backend/    Node.js + Express + TypeScript + MongoDB API
data/       Runtime data is stored under backend/data/
scripts/    Root maintenance scripts
.env.example
package.json
```

## Requirements

- Node.js 20 LTS or newer
- npm 10 or newer
- A reachable MongoDB Atlas cluster (or compatible MongoDB URI)

## Install

Run from the project root in PowerShell or terminal:

```powershell
npm install
Copy-Item .env.example .env
```

Edit `.env` and provide a real `MONGODB_URI` plus a random `JWT_SECRET` of at least 32 characters. Never share or commit `.env`.

## Run development

```powershell
npm run dev
```

- Frontend: http://localhost:5173
- Backend API: http://localhost:3000/api
- Vite proxies `/api`, `/uploads`, and `/src/assets` to the backend.

You can also run each part separately:

```powershell
npm run dev:frontend
npm run dev:backend
```

## Build and checks

```powershell
npm run build
npm run lint
```

The frontend build is written to `frontend/dist`. The backend is TypeScript-run with `tsx`; its build/lint scripts perform TypeScript checks. For production, set `NODE_ENV=production`, build the frontend, and run the backend. The backend serves `frontend/dist` when available.

## Environment variables

- `NODE_ENV`: `development` or `production`
- `PORT`: backend port (default 3000)
- `CLIENT_URL`: comma-separated allowed frontend origins (default `http://localhost:5173`)
- `APP_URL`: public application URL
- `MONGODB_URI`: MongoDB connection string
- `JWT_SECRET`: random secret, at least 32 characters
- `GEMINI_API_KEY`: optional server-side AI key, if AI features are enabled

## Data and uploads

The explicit seed/migration file is `backend/data/db.json`. Uploaded files are stored in `backend/data/uploads/`. Keep backups of uploads and your database.

## Main features

- Public school website and admissions flow
- Student, parent, teacher and admin portals
- Attendance, classes, subjects, fees, results, timetable and announcements
- MongoDB-backed API and JWT role authorization
- Admin AI endpoints and audit logging (requires its provider configuration)

## Troubleshooting

If you see `classes.find is not a function`, confirm the `/api/classes` response is an array. The frontend now normalizes common list-response wrappers and the academics section defensively validates its inputs. If MongoDB is not configured, the backend intentionally fails to start instead of silently switching to fake data.

## Real SMS setup

The Admin AI SMS action now uses a real provider adapter and will never claim a cellular SMS was sent unless the provider accepts the message.

### Twilio

Add these values to the project-root `.env` file:

```env
SMS_PROVIDER=twilio
TWILIO_ACCOUNT_SID=your_account_sid
TWILIO_AUTH_TOKEN=your_auth_token
TWILIO_FROM_NUMBER=your_twilio_sender_number
```

The sender number must be enabled for SMS by the provider and the destination number must be valid for your provider/account. Pakistani numbers are normalized from `03XXXXXXXXX` to `+923XXXXXXXXX`.

Check provider configuration (admin only):

`GET /api/admin/sms/status`

The SMS action writes per-recipient delivery status to MongoDB (`SENT` or `FAILED`) and stores the provider message ID when available. Secrets are never returned by the status endpoint.

Do not commit `.env` or provider credentials to Git.

## Admin AI Assistant (Gemini + MongoDB Tools)

The Admin AI Assistant now uses Gemini tool-calling on the backend. Gemini does not directly access MongoDB or execute sensitive actions. Instead, it selects controlled server-side tools such as student profile, parents, attendance, fees, results, today's absences, and confirmation-required absent SMS preparation.

Add these to the root `.env`:

```env
GEMINI_API_KEY=your_gemini_api_key
GEMINI_MODEL=gemini-3.8-flash
```

The SMS flow remains confirmation-gated. For example, a request such as `Muhammad Ali ke parents ko absent child SMS karo` first verifies the student and today's attendance in MongoDB, resolves the parent phone, prepares a preview, and asks the admin to confirm. It does not send automatically.


## Vercel + Railway deployment

This repository is configured as a split deployment: Vercel serves the React frontend, while Railway runs the Express/MongoDB API. Keep the project root as the repository root in both services so npm workspaces and the root lockfile are used.

### Vercel (frontend)

- Connect this GitHub repository and select the intended deployment branch.
- Set **Root Directory** to the repository root.
- The checked-in `vercel.json` runs `npm run build --workspace frontend` and publishes `frontend/dist`.
- Add the build-time environment variable `VITE_API_BASE_URL` with the Railway public service origin, for example `https://your-service.up.railway.app` (do not add `/api`; the frontend normalizes it).
- Redeploy after changing this variable because Vite embeds it at build time.

### Railway (backend)

- Connect the same repository and select the intended deployment branch.
- Set **Root Directory** to the repository root.
- The checked-in `railway.json` builds both workspaces with `npm run build`, starts the API with `npm start`, and checks `/api/health`.
- Attach a persistent Railway Volume mounted at `/data/uploads`, then set `UPLOAD_STORAGE_DIR=/data/uploads`.
- Set `BACKEND_PUBLIC_URL` to the Railway public service origin (no trailing slash). New upload responses use this origin so the Vercel frontend can load them.
- Set `CLIENT_URL` to the exact Vercel production origin (for example `https://your-project.vercel.app`).

### Required Railway variables

- `NODE_ENV=production`
- `MONGODB_URI`: a valid production MongoDB connection string
- `JWT_SECRET`: a unique cryptographically random secret of at least 32 characters
- `CLIENT_URL`: the exact Vercel origin
- `UPLOAD_STORAGE_DIR=/data/uploads`
- `BACKEND_PUBLIC_URL`: the Railway public origin

Optional variables:

- `GEMINI_API_KEY` and `GEMINI_MODEL=gemini-3.8-flash`
- `ADMIN_EMAIL` and `ADMIN_INITIAL_PASSWORD` for the first administrator only. Set both together; after the first administrator is created, remove the initial password variable. Existing administrator accounts are not overwritten.
- `SMS_PROVIDER=twilio`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_FROM_NUMBER` only when SMS is intentionally enabled.

Never put real secrets in GitHub, `.env.example`, Vercel source files, or client-side `VITE_*` variables. Keep database credentials, JWT secrets, Gemini keys, and Twilio credentials only in Railway's server-side environment settings.

### Release blockers to resolve before real student data is used

- The current upload endpoint accepts PDFs and the `/uploads` directory is served publicly. Do not upload confidential student or guardian documents until private, authenticated document access is implemented and verified.
- Several non-Student/Parent modules still use the legacy compatibility data layer. Verify each module's MongoDB migration and regression tests before treating MongoDB as the sole source of truth for all school operations.
- Do not deploy a production database or run data migration/seed operations until a backup and the exact production data plan have been reviewed.
