# Teacher substitute coverage rollout

The substitute coverage feature stores assignments in the separate `teachersubstitutions` collection. It does not rewrite or delete the original weekly timetable entries.

## Production index rollout

The model uses `autoIndex: false`; Mongoose startup must not be relied on to create indexes in production. Before enabling this feature, take a backup and inspect the collection for duplicate keys. Use an operator-managed MongoDB session; never commit a production connection string.

Expected indexes:

```javascript
db.teachersubstitutions.createIndex({ substitution_id: 1 }, { unique: true, name: "teacher_substitution_id_unique" })
db.teachersubstitutions.createIndex({ timetable_id: 1, date_key: 1 }, { unique: true, partialFilterExpression: { status: { $in: ["Scheduled", "Completed"] } }, name: "teacher_substitution_slot_date_unique" })
db.teachersubstitutions.createIndex({ substitute_teacher_id: 1, date_key: 1, minute_slots: 1 }, { unique: true, partialFilterExpression: { status: { $in: ["Scheduled", "Acknowledged"] } }, name: "uniq_active_substitute_teacher_minute" })
db.teachersubstitutions.createIndex({ date_key: 1, class_name: 1, section: 1, minute_slots: 1 }, { unique: true, partialFilterExpression: { status: { $in: ["Scheduled", "Acknowledged"] } }, name: "uniq_active_class_section_minute" })
db.teachersubstitutions.createIndex({ substitute_teacher_id: 1, date_key: 1, status: 1 }, { name: "teacher_substitution_teacher_date_status" })
db.teachersubstitutions.createIndex({ date_key: 1, status: 1 }, { name: "teacher_substitution_date_status" })
```

Check duplicate timetable_id + date_key assignments before creating the unique partial index. Resolve duplicates manually; do not auto-delete historical coverage.

## Assignment rules

- Active administrators create, cancel, or complete assignments.
- Selected date must match the weekly timetable day; past dates and Sundays are rejected.
- Only active teacher profiles can be selected; a teacher cannot substitute for themselves, and approved leave blocks assignment.
- Substitute regular weekly timetable and existing same-date substitute assignments are checked for overlapping time periods; minute-level unique indexes protect concurrent substitute and class/section assignments.
- Substitute teachers can acknowledge a new assignment and mark it completed after the period ends; all teacher and admin status changes are audited.
- The same timetable slot cannot receive multiple active assignments for one date.
- Create, acknowledge, cancel and complete actions are audited in the same MongoDB transaction.
- Teachers can see assignments where they are either the original teacher or substitute.
- Original timetable remains unchanged. Cancellation preserves history; a cancelled assignment may be replaced.
- Invalid timetable time values block assignment.

## Deployment gate

MongoDB transactions require a replica set or sharded deployment. Keep the pull request Draft until isolated MongoDB integration tests, TypeScript check and frontend production build pass on the exact PR head. No production data or credentials are part of this change.

## Assignment eligibility and approved leave

A coverage assignment requires an active original-teacher profile with an approved leave request whose `day_keys` includes the coverage date. Both the original teacher and substitute must have a matching class, section, and subject scope through their teacher profile and/or teacher-assignment records. The substitute must not have approved leave on that date. These checks are performed server-side inside the assignment transaction; UI selections are not treated as authorization.
