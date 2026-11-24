# Student exit request active-index rollout

The exit workflow permits at most one active request per student. Active statuses are `PendingClearance` and `ReadyForApproval`. The model declares a partial unique index named `student_id_active_exit_unique` on `student_id`.

## Read-only preflight

Before creating the index on an existing database, inspect active duplicates:

```js
db.studentexitrequests.aggregate([
  { $match: { status: { $in: ["PendingClearance", "ReadyForApproval"] } } },
  {
    $group: {
      _id: "$student_id",
      count: { $sum: 1 },
      request_ids: { $push: "$request_id" },
      statuses: { $push: "$status" }
    }
  },
  { $match: { count: { $gt: 1 } } }
]);
```

If any groups are returned, an authorized school administrator must review each request and decide which remains active. Do not automatically delete, cancel, or reject records.

## Explicit operator-run index creation

Only after the preflight is clear and during an approved rollout window, run:

```js
db.studentexitrequests.createIndex(
  { student_id: 1 },
  {
    unique: true,
    partialFilterExpression: {
      status: { $in: ["PendingClearance", "ReadyForApproval"] }
    },
    name: "student_id_active_exit_unique"
  }
);
```

Verify with `db.studentexitrequests.getIndexes()`. This repository change does not run the preflight or create indexes in any live database. Application requests never create collections or indexes.
