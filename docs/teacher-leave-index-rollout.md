# Teacher leave-request index rollout

The TeacherLeaveRequest model disables automatic index creation. The active overlap guard is a unique multikey index over `teacher_id` and `day_keys`, limited to Pending and Approved requests.

## Read-only preflight

Check duplicate request IDs:

```javascript
db.teacherleaverequests.aggregate([
  { $group: { _id: "$request_id", count: { $sum: 1 }, ids: { $push: "$_id" } } },
  { $match: { count: { $gt: 1 } } }
]);
```

Check active teacher/day overlaps:

```javascript
db.teacherleaverequests.aggregate([
  { $match: { status: { $in: ["Pending", "Approved"] } } },
  { $unwind: "$day_keys" },
  { $group: { _id: { teacher_id: "$teacher_id", day_key: "$day_keys" }, count: { $sum: 1 }, request_ids: { $addToSet: "$request_id" } } },
  { $match: { count: { $gt: 1 } } }
]);
```

Do not create the unique index while duplicates remain. An authorized school operator must review and reconcile existing overlaps without automatically deleting leave history.

## Operator-created indexes

After the read-only checks pass and an approved maintenance window is scheduled:

```javascript
db.teacherleaverequests.createIndex({ request_id: 1 }, { unique: true, name: "request_id_1" });
db.teacherleaverequests.createIndex({ teacher_id: 1 }, { name: "teacher_id_1" });
db.teacherleaverequests.createIndex({ teacher_user_id: 1 }, { name: "teacher_user_id_1" });
db.teacherleaverequests.createIndex({ status: 1 }, { name: "status_1" });
db.teacherleaverequests.createIndex(
  { teacher_id: 1, day_keys: 1 },
  { unique: true, partialFilterExpression: { status: { $in: ["Pending", "Approved"] } }, name: "teacher_id_1_day_keys_1_active_unique" }
);
db.teacherleaverequests.createIndex({ teacher_user_id: 1, created_at: -1 }, { name: "teacher_user_id_1_created_at_-1" });
db.teacherleaverequests.getIndexes();
```

The integration test explicitly creates indexes only in its PID-scoped disposable localhost database and drops that database before and after the suite. This guide is documentation only; application startup does not inspect or mutate production records, create production indexes, or access credentials.
