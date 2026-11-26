# Exam Attendance Index Rollout

The exam attendance model disables automatic index creation. Before creating indexes in an existing school database, run these read-only duplicate checks:

```javascript
db.examattendances.aggregate([
  { $group: { _id: "$attendance_id", count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
]);
db.examattendances.aggregate([
  { $group: { _id: "$plan_id", count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
]);
db.examattendances.aggregate([
  { $unwind: "$invigilators" },
  { $group: { _id: { exam_date: "$exam_date", session: "$session", teacher_id: "$invigilators.teacher_id" }, count: { $sum: 1 }, attendance_ids: { $push: "$attendance_id" } } },
  { $match: { count: { $gt: 1 } } }
]);
```

Do not proceed while duplicate identifiers or same-session invigilator conflicts remain unresolved. Have the school operator manually reconcile records; do not delete attendance.

After review and explicit operator approval, create the indexes:

```javascript
db.examattendances.createIndex({ attendance_id: 1 }, { unique: true, name: "attendance_id_1" });
db.examattendances.createIndex({ plan_id: 1 }, { unique: true, name: "plan_id_1" });
db.examattendances.createIndex({ exam_id: 1 }, { name: "exam_id_1" });
db.examattendances.createIndex({ exam_date: 1 }, { name: "exam_date_1" });
db.examattendances.createIndex(
  { exam_date: 1, session: 1, "invigilators.teacher_id": 1 },
  { unique: true, partialFilterExpression: { "invigilators.0": { $exists: true } }, name: "uniq_exam_session_invigilator" }
);
```

Verify with `db.examattendances.getIndexes()`. Integration tests explicitly create indexes only in their PID-scoped disposable localhost database. This document does not perform production preflight, index creation, record changes, or credential access.
