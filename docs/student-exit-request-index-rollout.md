# Student transfer and withdrawal clearance index rollout

The exit workflow allows one active request per student. Active statuses are `PendingClearance` and `ReadyForApproval`; `Approved`, `Rejected` and `Cancelled` remain historical records and release the active-request slot. The schema uses `autoIndex: false`, so existing databases require an explicit operator-approved rollout.

## Read-only preflight

Run these checks against the intended database before creating indexes. Stop and reconcile duplicates manually; do not delete or rewrite requests or audit history.

```javascript
// Duplicate request IDs
db.studentexitrequests.aggregate([
  { $group: { _id: "$request_id", count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
]);

// More than one active request for a student
db.studentexitrequests.aggregate([
  { $match: { status: { $in: ["PendingClearance", "ReadyForApproval"] } } },
  { $group: { _id: "$student_id", count: { $sum: 1 }, request_ids: { $push: "$request_id" }, statuses: { $push: "$status" } } },
  { $match: { count: { $gt: 1 } } }
]);
```

If any groups are returned, an authorized school administrator must review them and decide which request remains active. Preserve the original records and audit trail.

## Explicit operator-run index creation

After a backup, a clear preflight and an approved maintenance window, create all schema indexes:

```javascript
db.studentexitrequests.createIndex({ request_id: 1 }, { unique: true, name: "request_id_1" });
db.studentexitrequests.createIndex({ student_id: 1 }, { name: "student_id_1" });
db.studentexitrequests.createIndex({ requested_by_user_id: 1 }, { name: "requested_by_user_id_1" });
db.studentexitrequests.createIndex({ status: 1 }, { name: "status_1" });
db.studentexitrequests.createIndex({ student_id: 1, status: 1, created_at: -1 }, { name: "student_id_1_status_1_created_at_-1" });
db.studentexitrequests.createIndex({ requested_by_user_id: 1, created_at: -1 }, { name: "requested_by_user_id_1_created_at_-1" });
db.studentexitrequests.createIndex(
  { student_id: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: ["PendingClearance", "ReadyForApproval"] } },
    name: "student_id_active_exit_unique"
  }
);
```

Verify with `db.studentexitrequests.getIndexes()`. Integration tests use only a process-scoped disposable localhost database, dropped before and after the suite. This guide does not connect to production, create live indexes, or change student records.

## Clearance workflow

The six departments are Finance, Library, Transport, Inventory, Academic and Documents. Each must be marked Cleared or Waived before the request can move to ReadyForApproval. Existing requests created before Inventory and Documents were added are treated as Pending for those two departments; an administrator must review and update both before final approval. An active administrator must then approve or reject the request; rejection requires a reason.

Students and currently linked parents can submit and view requests. Only the original requester can cancel a request while it remains PendingClearance or ReadyForApproval. Parent ownership is resolved against live parent-child links, including legacy admission-number links, rather than trusting stale JWT child claims.

Department confirmations are administrative records; they do not automatically settle balances, return physical assets, cancel transport assignments, or change student enrollment status. Those actions remain separate authorized workflows. All request, clearance and decision changes are transactional and audited.
