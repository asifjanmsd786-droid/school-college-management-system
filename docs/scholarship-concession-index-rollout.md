# Scholarship & Fee-Concession Index Rollout

Student scholarship and fee-concession applications allow one active request per student, request type and academic year. Active statuses are `Pending` and `Approved`; `Rejected` and `Withdrawn` release the active request slot. The schema uses `autoIndex: false`, so existing school databases require an operator-approved index rollout.

## Read-only preflight

Run these checks against the intended database before creating indexes. Stop and reconcile duplicate groups manually; do not automatically delete or change financial-support history.

```javascript
// Duplicate request IDs
db.studentsupportrequests.aggregate([
  { $group: { _id: "$request_id", count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
]);

// Duplicate active applications across student and parent requesters
db.studentsupportrequests.aggregate([
  { $match: { status: { $in: ["Pending", "Approved"] } } },
  {
    $group: {
      _id: { student_id: "$student_id", academic_year: "$academic_year", request_type: "$request_type" },
      count: { $sum: 1 },
      request_ids: { $push: "$request_id" },
      requesters: { $push: "$requested_by_user_id" }
    }
  },
  { $match: { count: { $gt: 1 } } }
]);
```

An authorized school administrator must review any duplicates and decide which application remains active. Preserve all review and audit history.

## Explicit operator-run index creation

After the preflight is clear and a maintenance window is approved, create the schema indexes:

```javascript
db.studentsupportrequests.createIndex({ request_id: 1 }, { unique: true, name: "request_id_1" });
db.studentsupportrequests.createIndex({ student_id: 1 }, { name: "student_id_1" });
db.studentsupportrequests.createIndex({ requested_by_user_id: 1 }, { name: "requested_by_user_id_1" });
db.studentsupportrequests.createIndex({ status: 1 }, { name: "status_1" });
db.studentsupportrequests.createIndex({ student_id: 1, academic_year: 1, request_type: 1, status: 1 }, { name: "student_id_1_academic_year_1_request_type_1_status_1" });
db.studentsupportrequests.createIndex({ requested_by_user_id: 1, created_at: -1 }, { name: "requested_by_user_id_1_created_at_-1" });
db.studentsupportrequests.createIndex(
  { student_id: 1, academic_year: 1, request_type: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: ["Pending", "Approved"] } },
    name: "student_id_1_academic_year_1_request_type_1_active_unique"
  }
);
```

Verify with `db.studentsupportrequests.getIndexes()`. Integration tests create indexes only in a disposable process-scoped localhost database, which is dropped before and after the suite. This guide does not connect to production, create indexes, change records, or access credentials.
