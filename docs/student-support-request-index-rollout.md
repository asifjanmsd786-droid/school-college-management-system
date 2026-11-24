# Student support request active-index rollout

The support-request workflow permits one active request for each student, academic year and request type. Active statuses are `Pending` and `Approved`. The model declares a partial unique index over `student_id`, `academic_year`, and `request_type`.

## Read-only preflight

Before creating the index in an existing database, inspect active duplicates:

```js
db.studentsupportrequests.aggregate([
  { $match: { status: { $in: ["Pending", "Approved"] } } },
  {
    $group: {
      _id: {
        student_id: "$student_id",
        academic_year: "$academic_year",
        request_type: "$request_type"
      },
      count: { $sum: 1 },
      request_ids: { $push: "$request_id" }
    }
  },
  { $match: { count: { $gt: 1 } } }
]);
```

If any groups are returned, an authorized school administrator must review them and decide which request remains active. Do not automatically delete or reject applications.

## Explicit operator-run index creation

After the preflight is clear, run during an approved rollout window:

```js
db.studentsupportrequests.createIndex(
  { student_id: 1, academic_year: 1, request_type: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: ["Pending", "Approved"] } },
    name: "student_id_1_academic_year_1_request_type_1"
  }
);
```

Verify with `db.studentsupportrequests.getIndexes()`. No production query or index creation is performed by this repository change; application requests never create indexes.
