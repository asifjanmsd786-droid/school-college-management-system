# Local Setup Guide

## Requirements

- Node.js 22.18.x (the package engine is `>=22.18.0 <23`)
- npm
- A MongoDB Atlas cluster or a local MongoDB replica set for integration tests
- Git

## MongoDB Atlas access

For a free local-development cluster, create an Atlas project/cluster and add only your current developer IP under **Network Access**. Do not use the broad `0.0.0.0/0` allowlist for production; use the hosting provider's documented outbound IP ranges or an approved private network.

## Install

```bash
npm install
```

Copy the safe template:

```bash
cp .env.example .env
```

On Windows PowerShell:

```powershell
Copy-Item .env.example .env
```

Fill these values locally:

- `MONGODB_URI`: connection URI for the intended school database.
- `JWT_SECRET`: unique cryptographically random secret of at least 32 characters.
- `CORS_ORIGIN`: exact local frontend origin, usually `http://localhost:5173`.
- `PORT`: optional; default server port is 3000.
- `GEMINI_API_KEY`: optional server-side AI provider key; never use a `VITE_` prefix.
- `BOOTSTRAP_SECRET`: temporary bootstrap secret only when creating the first super admin.

Do not send these values in chat, commit `.env`, or paste them into issue/PR comments.

## Start and bootstrap

```bash
npm run dev
```

Open the local URL shown by the server (default port 3000). For a new database, temporarily set `BOOTSTRAP_SUPER_ADMIN_EMAIL` and `BOOTSTRAP_SUPER_ADMIN_PASSWORD` (optionally name/phone) in your local `.env`, then run `npm run bootstrap:super-admin`. Remove those bootstrap values immediately after the first super admin is created. Never share or commit them.

Never run demo seed scripts against a production database. The seed guard is intended to block remote and production MongoDB targets. If you intentionally seed a local demo database, set three different 16+ character values for `DEMO_TEACHER_PASSWORD`, `DEMO_PARENT_PASSWORD` and `DEMO_STUDENT_PASSWORD` in your local `.env`. The script has no built-in demo passwords and refuses missing, weak or reused role passwords. Set `ENABLE_DEMO_SEED=true` only in that local `.env` while seeding, then set it back to `false`.

## Checks

```bash
npm test
npm run test:integration
npm run lint
npm run build:vercel
node scripts/audit-dependencies.mjs
```

Integration tests require the dedicated loopback MongoDB replica set configured by the test workflow. Never point them at Atlas or a live school database.
