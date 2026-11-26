# Student behavior and merit index rollout

The behavior record model disables automatic index creation. Before creating indexes on an existing school database, an authorized operator should run this read-only duplicate check:

```javascript
db.studentbehaviorrecords.aggregate([
  { $group: { _id: "$record_id", count: { $sum: 1 }, ids: { $push: "$_id" } } },
  { $match: { count: { $gt: 1 } } }
]);
```

Do not proceed while duplicate record IDs remain unresolved. Have the school operator manually review and reconcile affected records; do not delete behavior history.

After the preflight is clear and an authorized operator approves, create the declared indexes:

```javascript
db.studentbehaviorrecords.createIndex({ record_id: 1 }, { unique: true, name: "record_id_1" });
db.studentbehaviorrecords.createIndex({ student_id: 1, status: 1, record_date: -1 }, { name: "student_id_1_status_1_record_date_-1" });
db.studentbehaviorrecords.createIndex({ created_by_user_id: 1, created_at: -1 }, { name: "created_by_user_id_1_created_at_-1" });
```

Verify with `db.studentbehaviorrecords.getIndexes()`. Integration tests explicitly create indexes only in their PID-scoped disposable localhost database, which is dropped before and after the suite. This guide is documentation only; application startup does not query or mutate production records, create production indexes, or access credentials.
