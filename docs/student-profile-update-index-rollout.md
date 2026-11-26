# Student profile update pending-index rollout

Only one pending profile update request is allowed per student, regardless of whether the student or a parent submits it. The model sets `autoIndex: false` and declares the partial unique index named `student_id_1_pending_profile_update_unique`; application startup will not create it automatically.

## Read-only preflight

Run against the intended school database using an authorized MongoDB operator account:

```javascript
db.studentprofileupdaterequests.aggregate([
  { $match: { status: "Pending" } },
  {
    $group: {
      _id: "$student_id",
      count: { $sum: 1 },
      request_ids: { $push: "$request_id" },
      requesters: { $push: "$requested_by_user_id" }
    }
  },
  { $match: { count: { $gt: 1 } } }
]);
```

Have an authorized school administrator manually resolve any duplicate groups. Do not automatically delete, reject, or approve requests.

## Explicit operator-run index creation

After preflight is clear and during an approved rollout window:

```javascript
db.studentprofileupdaterequests.createIndex(
  { student_id: 1 },
  {
    unique: true,
    partialFilterExpression: { status: "Pending" },
    name: "student_id_1_pending_profile_update_unique"
  }
);
```

Verify with `db.studentprofileupdaterequests.getIndexes()`. The integration test explicitly creates this index only in its isolated local database. No production preflight or index creation is run by application code.
