# Exam result recheck active-index rollout

Only one pending recheck may exist for the same published result and subject, regardless of whether a student or parent submitted it. The model declares a partial unique index named `result_id_1_subject_name_1_pending_unique`.

## Read-only preflight

```js
db.examresultrecheckrequests.aggregate([
  { $match: { status: "Pending" } },
  {
    $group: {
      _id: { result_id: "$result_id", subject_name: "$subject_name" },
      count: { $sum: 1 },
      request_ids: { $push: "$request_id" },
      requesters: { $push: "$requested_by_user_id" }
    }
  },
  { $match: { count: { $gt: 1 } } }
]);
```

An authorized school administrator must manually review duplicate groups. Do not automatically delete, reject, or withdraw requests.

## Explicit operator-run index creation

After the preflight is clear and during an approved rollout window:

```js
db.examresultrecheckrequests.createIndex(
  { result_id: 1, subject_name: 1 },
  {
    unique: true,
    partialFilterExpression: { status: "Pending" },
    name: "result_id_1_subject_name_1_pending_unique"
  }
);
```

Verify with `db.examresultrecheckrequests.getIndexes()`. This code does not run the preflight or create indexes in a live database.
