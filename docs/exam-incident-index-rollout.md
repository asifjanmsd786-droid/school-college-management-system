# Exam Incident Index Rollout

The exam incident model disables automatic index creation. Before creating indexes in an existing school database, run this read-only duplicate check:

```javascript
db.examincidents.aggregate([
  { $group: { _id: "$incident_id", count: { $sum: 1 }, ids: { $push: "$_id" } } },
  { $match: { count: { $gt: 1 } } }
]);
```

Do not proceed while duplicate incident IDs remain unresolved. Have the school operator manually reconcile the records; do not delete incident reports.

After review and explicit operator approval, create the declared indexes:

```javascript
db.examincidents.createIndex({ incident_id: 1 }, { unique: true, name: "incident_id_1" });
db.examincidents.createIndex({ plan_id: 1 }, { name: "plan_id_1" });
db.examincidents.createIndex({ exam_id: 1 }, { name: "exam_id_1" });
db.examincidents.createIndex({ exam_date: 1 }, { name: "exam_date_1" });
db.examincidents.createIndex({ status: 1 }, { name: "status_1" });
db.examincidents.createIndex({ plan_id: 1, created_at: -1 }, { name: "plan_id_1_created_at_-1" });
```

Verify with `db.examincidents.getIndexes()`. The integration suite creates indexes only in its PID-scoped disposable localhost database. This guide does not run production preflight, index creation, record changes, or credential access.
