# Parent-Teacher Meeting Index Rollout

The meeting model disables automatic index creation. Its partial unique indexes prevent approved teacher-slot conflicts and duplicate active requests for the same parent/child/slot.

## 1. Read-only duplicate preflight

Run against the intended school database using an authorized MongoDB operator account:

```javascript
db.parentteachermeetings.aggregate([
  { $match: { status: "Approved" } },
  {
    $group: {
      _id: { teacher_id: "$teacher_id", meeting_date: "$meeting_date", meeting_time: "$meeting_time" },
      meeting_ids: { $push: "$meeting_id" },
      count: { $sum: 1 }
    }
  },
  { $match: { count: { $gt: 1 } } }
]);

db.parentteachermeetings.aggregate([
  { $match: { status: { $in: ["Requested", "Approved"] } } },
  {
    $group: {
      _id: {
        parent_user_id: "$parent_user_id",
        student_id: "$student_id",
        meeting_date: "$meeting_date",
        meeting_time: "$meeting_time"
      },
      meeting_ids: { $push: "$meeting_id" },
      count: { $sum: 1 }
    }
  },
  { $match: { count: { $gt: 1 } } }
]);
```

Do not proceed while duplicates remain unresolved. Have the school manually reconcile affected meetings; do not automatically cancel or delete requests.

## 2. Explicit index creation

After the preflight is clear and the school operator approves:

```javascript
db.parentteachermeetings.createIndex({ meeting_id: 1 }, { unique: true, name: "meeting_id_1" });
db.parentteachermeetings.createIndex({ student_id: 1 }, { name: "student_id_1" });
db.parentteachermeetings.createIndex({ class_name: 1 }, { name: "class_name_1" });
db.parentteachermeetings.createIndex({ parent_user_id: 1 }, { name: "parent_user_id_1" });
db.parentteachermeetings.createIndex({ teacher_id: 1 }, { name: "teacher_id_1" });
db.parentteachermeetings.createIndex({ meeting_date: 1 }, { name: "meeting_date_1" });
db.parentteachermeetings.createIndex({ status: 1 }, { name: "status_1" });
db.parentteachermeetings.createIndex(
  { teacher_id: 1, meeting_date: 1, meeting_time: 1, status: 1 },
  { name: "teacher_id_1_meeting_date_1_meeting_time_1_status_1" }
);
db.parentteachermeetings.createIndex(
  { teacher_id: 1, meeting_date: 1, meeting_time: 1 },
  { unique: true, partialFilterExpression: { status: "Approved" }, name: "teacher_id_1_meeting_date_1_meeting_time_1" }
);
db.parentteachermeetings.createIndex(
  { parent_user_id: 1, student_id: 1, meeting_date: 1, meeting_time: 1 },
  { unique: true, partialFilterExpression: { status: { $in: ["Requested", "Approved"] } }, name: "parent_user_id_1_student_id_1_meeting_date_1_meeting_time_1" }
);
```

## 3. Verification

Use `getIndexes()` and confirm the key patterns, `unique: true`, and partial filters. Integration tests explicitly create indexes only in their disposable localhost database. This guide is documentation only; application startup does not run production preflight, index creation, record changes, or credential access.
