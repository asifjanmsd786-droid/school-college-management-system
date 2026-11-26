# Student scholarship and fee-concession request index rollout

The support-request workflow allows one active request per student, request type, and academic year. Active statuses are `Pending` and `Approved`; `Rejected` and `Withdrawn` release the slot.

## Read-only preflight

Before applying the unique index to an existing database, inspect active duplicates:

```js
db.studentsupportrequests.aggregate([
  { $match: { status: { $in: ["Pending", "Approved"] } } },
  {
    $group: {
      _id: { student_id: "$student_id", academic_year: "$academic_year", request_type: "$request_type" },
      count: { $sum: 1 },
      request_ids: { $push: "$request_id" }
    }
  },
  { $match: { count: { $gt: 1 } } }
]);
```

Have an authorized school administrator review duplicates. Do not delete or withdraw records automatically.

## Index

After the preflight is clear and an approved maintenance window is scheduled, create and verify the index:

```js
db.studentsupportrequests.createIndex(
  { student_id: 1, academic_year: 1, request_type: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: ["Pending", "Approved"] } },
    name: "student_id_1_academic_year_1_request_type_1_active_unique"
  }
);
db.studentsupportrequests.getIndexes();
```

This repository change does not inspect or modify production records, resolve duplicate requests, or perform a production index rollout.

## Automatic index creation

The StudentSupportRequest model uses `autoIndex: false`; application startup does not create these indexes. The integration suite explicitly creates the indexes only after connecting to its PID-scoped disposable localhost database, and drops that database before and after the test. The documented production index rollout remains an authorized operator action only.
