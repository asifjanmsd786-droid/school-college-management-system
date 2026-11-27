# Teacher daily attendance rollout

This feature uses a separate `TeacherDailyAttendance` collection. It does not reuse or modify the student `Attendance` collection.

## Before enabling in production

The model has `autoIndex: false`. Do not rely on Mongoose startup to create production indexes. Back up the database and run this migration in a controlled maintenance window using an operator-managed MongoDB session; never place a production URI in this repository.

The expected collection name is `teacherdailyattendances`.

1. Confirm the collection contains no duplicate teacher/date pairs:

```javascript
db.teacherdailyattendances.aggregate([
  { $group: { _id: { teacher_id: "$teacher_id", date_key: "$date_key" }, count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
])
```

2. Resolve any duplicates manually before proceeding. Do not delete attendance history automatically.

3. Create the required indexes:

```javascript
db.teacherdailyattendances.createIndex(
  { attendance_id: 1 },
  { unique: true, name: "teacher_daily_attendance_id_unique" }
)
db.teacherdailyattendances.createIndex(
  { teacher_id: 1, date_key: 1 },
  { unique: true, name: "teacher_daily_attendance_teacher_day_unique" }
)
db.teacherdailyattendances.createIndex(
  { date_key: 1, status: 1 },
  { name: "teacher_daily_attendance_date_status" }
)
db.teacherdailyattendances.createIndex(
  { teacher_user_id: 1, date_key: -1 },
  { name: "teacher_daily_attendance_user_date" }
)
```

4. Verify all four indexes exist before enabling the feature.
5. The MongoDB deployment must support transactions (replica set or sharded cluster). Check-in/out and absence writes update attendance and audit records in one transaction.
6. The school should confirm its 09:00 late threshold and 17:00 same-day absence cutoff before production rollout.

## Operational rules

- Server time and the `Asia/Karachi` timezone determine the attendance date and timestamps.
- Teachers can only act on their own active linked teacher profile.
- A unique teacher/date index protects against concurrent duplicate check-ins.
- Approved leave blocks check-in and admin absence marking.
- Missing check-ins are not automatically converted to absences. An administrator must record an absence with a reason; the operation is audited.
- Existing student attendance and QR attendance are separate and unchanged.

## Validation gate

Keep the pull request in Draft until the real MongoDB integration suite, TypeScript check, and frontend production build pass on the exact PR head. Do not merge or deploy as part of this rollout document.
