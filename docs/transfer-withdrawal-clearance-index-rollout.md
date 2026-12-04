# Transfer / Withdrawal Clearance Index Rollout

The clearance workflow creates one active case per student. Active statuses are `Pending` and `InProgress`; `Cleared`, `Rejected` and `Withdrawn` remain immutable history and permit a later request. The schema uses `autoIndex: false`, so existing databases require an explicit operator-approved index rollout.

## Read-only duplicate preflight

Run these checks against the intended database before creating indexes. Stop and reconcile duplicate groups manually; do not delete clearance or audit history.

```javascript
// Duplicate request IDs
db.studenttransferclearances.aggregate([
  { $group: { _id: "$request_id", count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
]);

// Duplicate non-empty clearance numbers
db.studenttransferclearances.aggregate([
  { $match: { clearance_number: { $type: "string", $gt: "" } } },
  { $group: { _id: "$clearance_number", count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
]);

// More than one active clearance case for a student
db.studenttransferclearances.aggregate([
  { $match: { status: { $in: ["Pending", "InProgress"] } } },
  { $group: { _id: "$student_id", count: { $sum: 1 }, request_ids: { $push: "$request_id" } } },
  { $match: { count: { $gt: 1 } } }
]);
```

An authorized school administrator must review and reconcile duplicates while preserving the original requests and audit records.

## Explicit operator-run index creation

After a backup, a clear preflight and an approved maintenance window, create all schema indexes:

```javascript
db.studenttransferclearances.createIndex({ request_id: 1 }, { unique: true, name: "request_id_1" });
db.studenttransferclearances.createIndex({ clearance_number: 1 }, { unique: true, sparse: true, name: "clearance_number_1" });
db.studenttransferclearances.createIndex({ student_id: 1 }, { name: "student_id_1" });
db.studenttransferclearances.createIndex({ requested_by_user_id: 1 }, { name: "requested_by_user_id_1" });
db.studenttransferclearances.createIndex({ status: 1 }, { name: "status_1" });
db.studenttransferclearances.createIndex({ requested_by_user_id: 1, created_at: -1 }, { name: "requested_by_user_id_1_created_at_-1" });
db.studenttransferclearances.createIndex({ student_id: 1, status: 1 }, { name: "student_id_1_status_1" });
db.studenttransferclearances.createIndex(
  { student_id: 1 },
  { unique: true, partialFilterExpression: { status: { $in: ["Pending", "InProgress"] } }, name: "student_id_1_active_clearance_unique" }
);
```

Verify with `db.studenttransferclearances.getIndexes()`. Integration tests create indexes only in a PID-scoped disposable localhost database, dropped before and after the suite. This guide does not connect to production, create production indexes, alter student status, change fee balances, or access credentials.

## Workflow and safeguards

- Only an active student or a currently linked active parent can submit or view a student's request. Parent access is resolved from live database links, not stale JWT child claims.
- One active request per student is enforced by both a transaction-time check and a partial unique index.
- The six departments are Library, Fees, Transport, Inventory, Academic and Documents.
- Each department must be marked Cleared or Not Applicable before an administrator can issue final clearance.
- Checklist updates, withdrawal, rejection and final completion are transactional and audited.
- Requesters can withdraw only Pending requests. In-progress requests require administrator action.
- Completion issues a unique clearance number but does not silently change the student's academic status or edit financial records. The authorized school office completes any separate enrollment/fee-ledger action.
- A completed/rejected/withdrawn case remains in history; a new case may then be opened.
- MongoDB transactions require a replica set or sharded deployment.

Keep the pull request Draft until the isolated MongoDB integration suite, TypeScript check, frontend production build and manual role-based browser acceptance pass on the exact PR head.
