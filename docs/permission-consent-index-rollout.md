# Permission & Consent Index Rollout

The Permission & Consent workflow allows one active consent request per student, title and event date. Active statuses are `Pending` and `Granted`; `Declined` and `Cancelled` do not block a new request. The schema uses `autoIndex: false`, so existing school databases need an explicit operator-approved rollout.

## Read-only preflight

Run these checks against the intended database before creating indexes. Stop and reconcile any duplicate groups manually; do not delete consent records automatically.

```javascript
// Duplicate consent IDs
db.permissionconsents.aggregate([
  { $group: { _id: "$consent_id", count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
]);

// Duplicate active requests for the same student, title and event date
db.permissionconsents.aggregate([
  { $match: { status: { $in: ["Pending", "Granted"] } } },
  {
    $group: {
      _id: { student_id: "$student_id", title: "$title", event_date: "$event_date" },
      count: { $sum: 1 },
      consent_ids: { $push: "$consent_id" }
    }
  },
  { $match: { count: { $gt: 1 } } }
]);
```

An authorized school administrator must decide which duplicate request remains active. Preserve all response and audit history.

## Explicit operator-run index creation

After the preflight is clear and a maintenance window is approved, create the schema indexes:

```javascript
db.permissionconsents.createIndex({ consent_id: 1 }, { unique: true, name: "consent_id_1" });
db.permissionconsents.createIndex({ student_id: 1 }, { name: "student_id_1" });
db.permissionconsents.createIndex({ status: 1 }, { name: "status_1" });
db.permissionconsents.createIndex({ parent_user_id: 1 }, { name: "parent_user_id_1" });
db.permissionconsents.createIndex({ student_id: 1, status: 1, due_date: 1 }, { name: "student_id_1_status_1_due_date_1" });
db.permissionconsents.createIndex({ parent_user_id: 1, created_at: -1 }, { name: "parent_user_id_1_created_at_-1" });
db.permissionconsents.createIndex(
  { student_id: 1, title: 1, event_date: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: ["Pending", "Granted"] } },
    name: "student_id_1_title_1_event_date_1_active_unique"
  }
);
```

Verify with `db.permissionconsents.getIndexes()`. Integration tests create indexes only in their disposable process-scoped localhost database. This document does not connect to production, create indexes, change records, or access credentials.
