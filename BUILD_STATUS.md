# Shawan School & College — BUILD NOW Status

## Completed in this checkpoint

- Preserved the existing application; no rewrite from scratch.
- Created a rollback checkpoint before modifications.
- Migrated the Admission module to Mongoose/MongoDB for create, public tracking, admin listing, status transitions, enrollment, and deletion.
- Added `AdmissionHistory` for status-change auditing.
- Added complete guardian/parent fields and parent-child linkage when an approved admission is enrolled.
- Added previous-school, previous-class, previous-academic-session, previous-result, student-contact, emergency-contact, and city/district data to admission/student records.
- Removed the requested B-Form/CNIC, blood group, mother's name, reason-for-leaving, and academic-history inputs from the online admission form.
- Public admission tracking now returns only safe tracking fields.
- Updated admin admissions UI for the required workflow: Submitted → Under Review → Documents Incomplete → Approved/Rejected → Enrolled.
- Removed the known frontend demo password shortcuts and backend parent-password bypass.
- Moved Gemini model selection to `GEMINI_MODEL` configuration and removed the hardcoded Gemini model fallback.
- Updated `.env.example` to use `GEMINI_MODEL=gemini-3.8-flash`.

## Verification status

Static source checks passed for balanced delimiters and the targeted scans show no obsolete Gemini model references or known demo passwords in the active auth UI/backend bypass.

Full `npm run lint` / `npm run build` could not be executed because this build environment has no installed workspace dependencies and `npm install` timed out twice. The global TypeScript compiler also cannot resolve project dependencies (`@types/node`, `vite/client`). Therefore this checkpoint is **not marked production-verified** and no later critical migration phase was started.

## Rollback

Baseline checkpoint: `checkpoint/baseline-source.tar.gz` outside the project workspace.
