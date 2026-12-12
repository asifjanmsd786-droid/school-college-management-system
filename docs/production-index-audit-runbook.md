# Production index audit runbook

## Safety boundary

- The audit command is read-only. It lists existing indexes and runs aggregation-based integrity checks.
- It does not call `createIndex`, `dropIndex`, `syncIndexes`, `updateMany`, `bulkWrite`, or any delete operation.
- It refuses to continue unless the connected database name is exactly `school_management`.
- Never paste a MongoDB URI or password into chat, a ticket, or a committed file.

## Run the audit

Run from a trusted operator workstation with Node.js and dependencies installed. Supply the existing production `MONGODB_URI` through the local environment or a secret manager; do not place the URI on the command line or commit it.

PowerShell:

```powershell
$env:NODE_ENV = "production"
npm run audit:production-indexes
```

Bash:

```bash
NODE_ENV=production npm run audit:production-indexes
```

The command prints the connected database name, index definitions for Library, Transport and QR Attendance collections, and the duplicate/integrity preflight results. QR token checks count only `is_used: false` records whose `expires_at` is a valid date later than the audit start time as active duplicates. Expired unused tokens and unused tokens with missing/invalid expiry are reported separately as diagnostic findings; they are not treated as active duplicates and are never modified.

## Review gates

1. Confirm the reported database is `school_management`.
2. Save the output in the approved maintenance record without including connection credentials.
3. Review every returned finding. Missing collections are reported as skipped, not clean.
4. Treat expired or missing-expiry QR token findings as read-only diagnostics. Do not delete or modify these records as part of this audit. Resolve data conflicts through an independently reviewed, record-preserving plan. This audit never changes data.
5. Compare live index definitions with the schema definitions and the three module rollout documents.
6. Obtain explicit maintenance approval and a backup/restore checkpoint before any index creation.
7. Create only approved indexes, one collection at a time, then verify with `listIndexes()`.

A clean audit is necessary but does not itself authorize index creation. No index rollout is performed by this command or by application startup.
