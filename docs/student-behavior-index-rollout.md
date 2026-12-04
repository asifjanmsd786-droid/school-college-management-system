# Student Behavior & Merit Index Rollout

The Student Behavior & Merit schema uses `autoIndex: false`. Existing school databases require an operator-approved rollout for the declared query and identity indexes.

## Read-only preflight

Run this duplicate check against the intended database before creating the unique index:

```javascript
db.studentbehaviorrecords.aggregate([
  { $group: { _id: "$record_id", count: { $sum: 1 }, ids: { $push: "$_id" } } },
  { $match: { count: { $gt: 1 } } }
]);
```

Do not proceed while duplicate record IDs remain unresolved. Have an authorized school operator manually review and reconcile affected records; do not delete behavior history.

## Explicit operator-run index creation

After the preflight is clear and a maintenance window is approved, create all schema indexes:

```javascript
db.studentbehaviorrecords.createIndex({ record_id: 1 }, { unique: true, name: "record_id_1" });
db.studentbehaviorrecords.createIndex({ student_id: 1 }, { name: "student_id_1" });
db.studentbehaviorrecords.createIndex({ teacher_id: 1 }, { name: "teacher_id_1" });
db.studentbehaviorrecords.createIndex({ created_by_user_id: 1 }, { name: "created_by_user_id_1" });
db.studentbehaviorrecords.createIndex({ status: 1 }, { name: "status_1" });
db.studentbehaviorrecords.createIndex({ student_id: 1, status: 1, record_date: -1 }, { name: "student_id_1_status_1_record_date_-1" });
db.studentbehaviorrecords.createIndex({ created_by_user_id: 1, created_at: -1 }, { name: "created_by_user_id_1_created_at_-1" });
```

Verify with `db.studentbehaviorrecords.getIndexes()`. Integration tests create indexes only in their PID-scoped disposable localhost database, which is dropped before and after the suite. This guide is documentation only; application startup does not query or mutate production records, create production indexes, or access credentials.
