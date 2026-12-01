# Student document request active-index rollout

The document request workflow allows one active request per student and document type, regardless of whether the student or parent submitted it. Active statuses are `Pending`, `Approved`, and `Ready`. Rejected and Issued requests do not block a new request.

## Read-only preflight

Before creating the index on an existing database, inspect active duplicates:

```js
db.studentdocumentrequests.aggregate([
  { $match: { status: { $in: ["Pending", "Approved", "Ready"] } } },
  {
    $group: {
      _id: { student_id: "$student_id", document_type: "$document_type" },
      count: { $sum: 1 },
      request_ids: { $push: "$request_id" },
      requesters: { $push: "$requested_by_user_id" }
    }
  },
  { $match: { count: { $gt: 1 } } }
]);
```

An authorized school administrator must review any duplicate groups and decide which request remains active. Do not automatically delete or reject requests.

## Explicit operator-run index creation

After the preflight returns no duplicate groups, run during an approved rollout window:

```js
db.studentdocumentrequests.createIndex(
  { student_id: 1, document_type: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: ["Pending", "Approved", "Ready"] } },
    name: "student_id_1_document_type_1_active_unique"
  }
);
```

Verify with `db.studentdocumentrequests.getIndexes()`. This repository change does not inspect or modify production records and does not create indexes automatically in a live database.
