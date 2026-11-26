# Teacher Substitution Conflict Index Rollout

The substitution model disables automatic index creation. The two partial unique indexes are the final concurrency guard against overlapping active cover assignments. Active statuses are `Assigned` and `Acknowledged`.

## 1. Read-only duplicate preflight

Run these against the intended school database using an authorized MongoDB operator account.

Check duplicate active substitute-teacher minute slots:

```javascript
db.teachersubstitutions.aggregate([
  { $match: { status: { $in: ["Assigned", "Acknowledged"] } } },
  { $unwind: "$minute_slots" },
  {
    $group: {
      _id: { substitute_teacher_id: "$substitute_teacher_id", date: "$date", minute: "$minute_slots" },
      substitution_ids: { $push: "$substitution_id" },
      count: { $sum: 1 }
    }
  },
  { $match: { count: { $gt: 1 } } }
]);
```

Check duplicate active class/section minute slots:

```javascript
db.teachersubstitutions.aggregate([
  { $match: { status: { $in: ["Assigned", "Acknowledged"] } } },
  { $unwind: "$minute_slots" },
  {
    $group: {
      _id: { date: "$date", class_name: "$class_name", section: "$section", minute: "$minute_slots" },
      substitution_ids: { $push: "$substitution_id" },
      count: { $sum: 1 }
    }
  },
  { $match: { count: { $gt: 1 } } }
]);
```

Do not proceed while duplicates remain unresolved. The school must manually reconcile the active assignments; do not automatically cancel or delete records.

## 2. Explicit index creation

After both preflight queries are clear and the school operator approves the rollout, create the indexes:

```javascript
db.teachersubstitutions.createIndex(
  { substitution_id: 1 },
  { unique: true, name: "substitution_id_1" }
);
db.teachersubstitutions.createIndex({ leave_request_id: 1 });
db.teachersubstitutions.createIndex({ date: 1 });
db.teachersubstitutions.createIndex({ absent_teacher_id: 1 });
db.teachersubstitutions.createIndex({ substitute_teacher_id: 1 });
db.teachersubstitutions.createIndex({ status: 1 });

db.teachersubstitutions.createIndex(
  { substitute_teacher_id: 1, date: 1, minute_slots: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: ["Assigned", "Acknowledged"] } },
    name: "uniq_active_substitute_teacher_minute"
  }
);

db.teachersubstitutions.createIndex(
  { date: 1, class_name: 1, section: 1, minute_slots: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: ["Assigned", "Acknowledged"] } },
    name: "uniq_active_class_section_minute"
  }
);
```

The partial unique indexes require MongoDB 6.0 or later. The integration suite explicitly creates indexes only in its isolated localhost database.

## 3. Verification

```javascript
db.teachersubstitutions.getIndexes().filter(
  index => ["uniq_active_substitute_teacher_minute", "uniq_active_class_section_minute"].includes(index.name)
);
```

Confirm both key patterns, `unique: true`, and the active-status partial filters. No production preflight or index creation is run by application code.
