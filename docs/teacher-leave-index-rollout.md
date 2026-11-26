# Teacher Leave Request Index Rollout

The leave-request model disables automatic index creation. The partial unique multikey index is the final concurrency guard against overlapping Pending or Approved leave days for the same teacher.

## 1. Read-only duplicate preflight

Run against the intended school database using an authorized MongoDB operator account:

```javascript
db.teacherleaverequests.aggregate([
  { $match: { status: { $in: ["Pending", "Approved"] } } },
  { $unwind: "$day_keys" },
  {
    $group: {
      _id: { teacher_id: "$teacher_id", day: "$day_keys" },
      request_ids: { $push: "$request_id" },
      count: { $sum: 1 }
    }
  },
  { $match: { count: { $gt: 1 } } }
]);
```

Do not proceed while duplicate active teacher/day pairs remain unresolved. Ask the school administration to review and manually reconcile the requests. Do not automatically cancel or delete leave requests.

## 2. Explicit index creation

After the preflight is clear and the school operator approves the rollout:

```javascript
db.teacherleaverequests.createIndex({ request_id: 1 }, { unique: true, name: "request_id_1" });
db.teacherleaverequests.createIndex({ teacher_id: 1 }, { name: "teacher_id_1" });
db.teacherleaverequests.createIndex({ teacher_user_id: 1 }, { name: "teacher_user_id_1" });
db.teacherleaverequests.createIndex({ status: 1 }, { name: "status_1" });
db.teacherleaverequests.createIndex(
  { teacher_id: 1, day_keys: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: ["Pending", "Approved"] } },
    name: "teacher_id_1_day_keys_1"
  }
);
db.teacherleaverequests.createIndex(
  { teacher_user_id: 1, created_at: -1 },
  { name: "teacher_user_id_1_created_at_-1" }
);
```

The unique partial index prevents concurrent overlapping submissions for the same teacher. The integration suite explicitly creates indexes only in its isolated localhost database.

## 3. Verification

```javascript
db.teacherleaverequests.getIndexes().filter(
  index => index.name === "teacher_id_1_day_keys_1"
);
```

Confirm the key pattern, `unique: true`, and Pending/Approved partial filter. This guide is documentation only; no production preflight, index creation, record changes, or credentials access is performed by application code.
