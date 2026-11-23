# Attendance correction index rollout

The attendance-correction workflow now relies on a partial unique MongoDB index:

```js
{ student_id: 1, date: 1 }
```

with `partialFilterExpression: { status: "Pending" }`. This guarantees that only one pending correction can exist for a student on a school date while preserving any number of reviewed historical requests.

## Required pre-deployment preflight

Before deploying this index to a database that may already contain attendance-correction requests, run this read-only aggregation in the target database:

```js
db.attendancecorrectionrequests.aggregate([
  { $match: { status: "Pending" } },
  {
    $group: {
      _id: { student_id: "$student_id", date: "$date" },
      count: { $sum: 1 },
      request_ids: { $push: "$request_id" }
    }
  },
  { $match: { count: { $gt: 1 } } }
]);
```

- If the result is empty, the partial unique index can be built.
- If duplicates are returned, an authorized school administrator must review those pending requests and decide which request remains active before the index is created.
- Do not delete or auto-reject requests as part of a deployment migration.

This repository change does not run the aggregation against production or modify any live records. CI verifies index creation and concurrent submission/review behavior only in its isolated MongoDB replica-set database.
