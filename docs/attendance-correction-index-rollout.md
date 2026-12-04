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

This repository change does not run the aggregation against production or modify any live records. CI verifies index creation and concurrent submission/review behavior only in its isolated MongoDB replica-set database. The route's collection/index preparation helper is guarded to disposable localhost databases whose names match the test-only `school_mgmt_it_attendance_corrections_<pid>` pattern; it does not run for production database names.


## Explicit production rollout steps

Run these commands only after the read-only preflight above returns no duplicate pending groups, and only through an authorized database operator during the approved deployment window. The application does not create collections or indexes from API requests.

```js
// Run only if the collection does not already exist.
db.createCollection("attendancecorrectionrequests");

// Match the indexes declared by AttendanceCorrectionRequestSchema. The
// student_id and requested_by_user_id single-field indexes are intentionally
// omitted: their compound indexes below cover those leading-field lookups.
db.attendancecorrectionrequests.createIndex(
  { request_id: 1 },
  { unique: true, name: "request_id_1" }
);
db.attendancecorrectionrequests.createIndex(
  { status: 1 },
  { name: "status_1" }
);
db.attendancecorrectionrequests.createIndex(
  { student_id: 1, date: 1, status: 1 },
  { name: "student_id_1_date_1_status_1" }
);
db.attendancecorrectionrequests.createIndex(
  { student_id: 1, date: 1 },
  {
    unique: true,
    partialFilterExpression: { status: "Pending" },
    name: "student_id_1_date_1_pending_unique"
  }
);
db.attendancecorrectionrequests.createIndex(
  { requested_by_user_id: 1, created_at: -1 },
  { name: "requested_by_user_id_1_created_at_-1" }
);
```

The commands above are an operator-run migration, not an automated action. Verify the resulting indexes with `db.attendancecorrectionrequests.getIndexes()` before enabling the feature. If the collection already exists, do not run `createCollection` again; proceed with the index steps after checking existing index definitions. Existing `student_id_1` and `requested_by_user_id_1` single-field indexes from an earlier rollout are redundant with the compound indexes above; review query plans and index usage before any separately approved removal. This migration does not drop existing indexes.
