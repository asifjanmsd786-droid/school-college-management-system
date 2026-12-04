# Student Document Request Index Rollout

The document request workflow allows one active request per student and document type, regardless of whether the student or parent submitted it. Active statuses are `Pending`, `Approved`, and `Ready`. Rejected, Issued and requester-cancelled requests do not block a new request. The schema uses `autoIndex: false`, so existing school databases require an explicit operator-approved index rollout.

## Read-only preflight

Run these checks against the intended database before creating indexes.

```javascript
// Duplicate request IDs
db.studentdocumentrequests.aggregate([
  { $group: { _id: "$request_id", count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
]);

// Duplicate active requests across student and parent requesters
db.studentdocumentrequests.aggregate([
  { $match: { status: { $in: ["Pending", "Approved", "Ready"] } } },
  {
    $group: {
      _id: { student_id: "$student_id", document_type: "$document_type" },
      count: { $sum: 1 },
      request_ids: { $push: "$request_id" },
      requesters: { $push: "$requested_by_user_id" }
    }
  },
  { $match: { count: { $gt: 1 } } }
]);
```

An authorized school administrator must review any duplicate groups and decide which request remains active. Do not automatically delete or reject requests.

## Explicit operator-run index creation

After the preflight returns no duplicate groups, run during an approved rollout window:

```javascript
db.studentdocumentrequests.createIndex({ request_id: 1 }, { unique: true, name: "request_id_1" });
db.studentdocumentrequests.createIndex({ student_id: 1 }, { name: "student_id_1" });
db.studentdocumentrequests.createIndex({ requested_by_user_id: 1 }, { name: "requested_by_user_id_1" });
db.studentdocumentrequests.createIndex({ status: 1 }, { name: "status_1" });
db.studentdocumentrequests.createIndex({ requested_by_user_id: 1, created_at: -1 }, { name: "requested_by_user_id_1_created_at_-1" });
db.studentdocumentrequests.createIndex({ student_id: 1, status: 1 }, { name: "student_id_1_status_1" });
db.studentdocumentrequests.createIndex(
  { student_id: 1, document_type: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: ["Pending", "Approved", "Ready"] } },
    name: "student_id_1_document_type_1_active_unique"
  }
);
```

Verify with `db.studentdocumentrequests.getIndexes()`. This repository change does not inspect or modify production records and does not create indexes automatically in a live database.
