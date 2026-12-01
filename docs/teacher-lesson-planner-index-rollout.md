# Teacher Lesson Planner Index Rollout

The lesson-plan schema disables automatic index creation. Before an operator creates indexes on an existing school database, run this read-only duplicate check:

```javascript
db.lessonplans.aggregate([
  { $group: { _id: "$plan_id", count: { $sum: 1 }, ids: { $push: "$_id" } } },
  { $match: { count: { $gt: 1 } } }
]);
```

Do not proceed while duplicate plan IDs remain unresolved. Ask the school operator to review and manually reconcile the affected records.

After the preflight is clear and the operator approves, create the declared indexes:

```javascript
db.lessonplans.createIndex({ plan_id: 1 }, { unique: true, name: "plan_id_1" });
db.lessonplans.createIndex({ teacher_id: 1 }, { name: "teacher_id_1" });
db.lessonplans.createIndex({ class_name: 1 }, { name: "class_name_1" });
db.lessonplans.createIndex({ subject: 1 }, { name: "subject_1" });
db.lessonplans.createIndex({ lesson_date: 1 }, { name: "lesson_date_1" });
db.lessonplans.createIndex({ status: 1 }, { name: "status_1" });
db.lessonplans.createIndex(
  { teacher_id: 1, lesson_date: 1, class_name: 1, section: 1 },
  { name: "teacher_id_1_lesson_date_1_class_name_1_section_1" }
);
```

Verify using `db.lessonplans.getIndexes()` and confirm the unique plan ID index. The integration suite explicitly creates indexes only in its disposable localhost database. This document does not perform production queries, index creation, record changes, or credential access.
