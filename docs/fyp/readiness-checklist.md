# FYP Readiness Checklist

Project: **School & College Management System with AI Assistant**

This checklist distinguishes repository work from steps that require the project owner's local machine, Atlas account, Railway account, or real role-based user accounts. A source change is not considered verified until the relevant automated or manual test passes.

## 1. Local setup

- [x] Node engine requirement is declared as Node 22.18.x.
- [x] Safe `.env.example` template is tracked.
- [x] `.env` and `.env.*` are ignored by Git; `.env.example` is explicitly allowed.
- [ ] Install Node 22.18+ and run `npm install` locally.
- [ ] Create/choose a free MongoDB Atlas cluster.
- [ ] Add only the developer's current IP to Atlas Network Access during local setup.
- [ ] Copy `.env.example` to `.env` and enter `MONGODB_URI`, a unique 32+ character `JWT_SECRET`, and the correct `CORS_ORIGIN`.
- [ ] Run `npm run dev` and confirm the local app responds on the configured port (default 3000).
- [ ] Create the first super admin using the bootstrap flow; remove `BOOTSTRAP_SECRET` immediately afterwards.

## 2. Role-by-role acceptance

- [ ] Admin: create a class, section, subject, teacher and student.
- [ ] Teacher: mark attendance, create homework and enter results for assigned subjects/classes only.
- [ ] Student: view own results, attendance, timetable and fee information.
- [ ] Parent: link a child, view that child's fees and submit a payment for approval.
- [ ] Admin: approve a pending payment and verify the receipt/ledger/balance.
- [ ] Public: submit admission and contact forms; verify the tracking page.
- [ ] Record every defect with route, role, steps, expected result and actual result; resolve and retest. Use the [manual acceptance test record](./manual-acceptance-template.md) and [bug log](./bug-log.md).

## 3. Repository cleanup

- [x] Move the 14 legacy `test_phase*.cjs` / `run_phase*.cjs` scripts into `tests/`.
- [x] Remove the two duplicate source text dumps under `shawan-school-complete-code/`.
- [x] `data/db.json` is absent from this Draft branch.
- [ ] Remove `data/db.json` from the public default branch and safely clean its Git history before making the repository public again.
- [ ] Split the oversized `server/routes.ts` and `src/components/AdminDashboard.tsx` into cohesive modules with regression tests.

## 4. Security and quality

- [x] Demo seed script no longer contains built-in passwords; it requires three unique 16+ character local role passwords.
- [ ] Rotate passwords for any existing demo accounts in a local/test database before presentation; confirm no seeded account is enabled in production.
- [x] `.env` is ignored by Git and `.env.example` contains placeholders only.
- [ ] Review current branch and Git history for committed secrets; rotate any exposed credential through its owner.
- [x] Unit/static suite: latest completed run passed 207/207.
- [ ] MongoDB integration suite: latest completed run passed 72/100; 28 failures were recorded for follow-up. Subsequent test fixes are committed but awaiting a runner-backed rerun.
- [ ] `npm run lint` (TypeScript) passes.
- [ ] `npm run build:vercel` and static output verification pass.
- [ ] Dependency audit passes.

## 5. Deployment and viva

- [ ] Owner configures production environment variables in Railway (no credentials are stored in this repository).
- [ ] Owner configures persistent upload storage/volume and verifies permissions/backup.
- [x] Initial ER diagram, use-case diagram and Level-0 data-flow diagram are documented in [architecture diagrams](./architecture-diagrams.md).
- [x] Five-minute demo outlines are documented for admin, teacher, student, parent and public visitor in [demo script](./demo-script.md).
- [x] Report structure and writing prompts are documented in [report outline](./report-outline.md).
- [ ] Complete a final rehearsal using real test accounts and record screenshots/evidence.

## Current gate

**Not deployment-ready.** Unit/static tests are green, but integration tests, TypeScript, build, dependency audit and manual acceptance are not all green. Keep the PR Draft until every blocking item is verified. Production deployment, live database changes and secrets remain owner-controlled.
