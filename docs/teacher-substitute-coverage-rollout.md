# Teacher substitute coverage rollout

The substitute coverage feature stores assignments in the separate `teachersubstitutions` collection. It does not rewrite or delete the original weekly timetable entries. The schema uses `autoIndex: false`; existing databases require an operator-approved rollout.

## Read-only duplicate preflight

Run all checks against the intended database before creating indexes. The timetable/date uniqueness rule includes Scheduled, Acknowledged and Completed records; cancelled records remain historical and may be replaced. Minute-level conflicts apply to Scheduled and Acknowledged assignments.

```javascript
// Duplicate substitution IDs
db.teachersubstitutions.aggregate([
  { $group: { _id: "$substitution_id", count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
]);

// Duplicate timetable slot/date assignments (including acknowledged/completed history)
db.teachersubstitutions.aggregate([
  { $match: { status: { $in: ["Scheduled", "Acknowledged", "Completed"] } } },
  { $group: { _id: { timetable_id: "$timetable_id", date_key: "$date_key" }, count: { $sum: 1 }, ids: { $push: "$substitution_id" } } },
  { $match: { count: { $gt: 1 } } }
]);

// Duplicate active substitute minute slots
db.teachersubstitutions.aggregate([
  { $match: { status: { $in: ["Scheduled", "Acknowledged"] } } },
  { $unwind: "$minute_slots" },
  { $group: { _id: { substitute_teacher_id: "$substitute_teacher_id", date_key: "$date_key", minute: "$minute_slots" }, count: { $sum: 1 }, ids: { $push: "$substitution_id" } } },
  { $match: { count: { $gt: 1 } } }
]);

// Duplicate active class/section minute slots
db.teachersubstitutions.aggregate([
  { $match: { status: { $in: ["Scheduled", "Acknowledged"] } } },
  { $unwind: "$minute_slots" },
  { $group: { _id: { date_key: "$date_key", class_name: "$class_name", section: "$section", minute: "$minute_slots" }, count: { $sum: 1 }, ids: { $push: "$substitution_id" } } },
  { $match: { count: { $gt: 1 } } }
]);
```

Stop if any duplicate group is returned. An authorized school operator must reconcile duplicates manually while preserving audit and coverage history. Never auto-delete historical assignments.

## Explicit operator-run index creation

After a backup, a clear preflight and an approved maintenance window, create all schema indexes:

```javascript
db.teachersubstitutions.createIndex({ substitution_id: 1 }, { unique: true, name: "substitution_id_1" });
db.teachersubstitutions.createIndex({ timetable_id: 1 }, { name: "timetable_id_1" });
db.teachersubstitutions.createIndex({ date_key: 1 }, { name: "date_key_1" });
db.teachersubstitutions.createIndex({ original_teacher_id: 1 }, { name: "original_teacher_id_1" });
db.teachersubstitutions.createIndex({ substitute_teacher_id: 1 }, { name: "substitute_teacher_id_1" });
db.teachersubstitutions.createIndex({ status: 1 }, { name: "status_1" });
db.teachersubstitutions.createIndex(
  { timetable_id: 1, date_key: 1 },
  { unique: true, partialFilterExpression: { status: { $in: ["Scheduled", "Acknowledged", "Completed"] } }, name: "teacher_substitution_slot_date_unique" }
);
db.teachersubstitutions.createIndex({ substitute_teacher_id: 1, date_key: 1, status: 1 }, { name: "teacher_substitution_teacher_date_status" });
db.teachersubstitutions.createIndex(
  { substitute_teacher_id: 1, date_key: 1, minute_slots: 1 },
  { unique: true, partialFilterExpression: { status: { $in: ["Scheduled", "Acknowledged"] } }, name: "uniq_active_substitute_teacher_minute" }
);
db.teachersubstitutions.createIndex(
  { date_key: 1, class_name: 1, section: 1, minute_slots: 1 },
  { unique: true, partialFilterExpression: { status: { $in: ["Scheduled", "Acknowledged"] } }, name: "uniq_active_class_section_minute" }
);
db.teachersubstitutions.createIndex({ date_key: 1, status: 1 }, { name: "teacher_substitution_date_status" });
```

Verify with `db.teachersubstitutions.getIndexes()`. Integration tests use only a PID-scoped disposable localhost database, dropped before and after the suite. This guide does not connect to production, create production indexes, change records, or access credentials.

## Assignment rules

- Active administrators create, cancel, or complete assignments.
- Selected date must match the weekly timetable day; past dates and Sundays are rejected.
- Only active teacher profiles can be selected; a teacher cannot substitute for themselves, and approved leave blocks assignment.
- Both original and substitute teachers must have matching class, section and subject scope.
- Substitute regular timetable and same-date coverage assignments are checked for overlapping time periods. Minute-level unique indexes protect concurrent substitute and class/section assignments.
- Substitute teachers acknowledge new assignments and may mark them completed only after the period ends in Pakistan time.
- Create, acknowledge, cancel and complete actions are audited in the same MongoDB transaction.
- Teachers can see assignments where they are either original teacher or substitute.
- Original timetable remains unchanged. Cancellation preserves history; a cancelled assignment may be replaced.
- Invalid timetable time values block assignment.

## Deployment gate

MongoDB transactions require a replica set or sharded deployment. Keep the pull request Draft until isolated MongoDB integration tests, TypeScript check and frontend production build pass on the exact PR head. No production data or credentials are part of this change.
