# Teacher Substitute & Class Coverage — rollout

## Behaviour

- Administrators assign an active substitute to an existing timetable period and a calendar date matching that period's weekday.
- The original teacher must have a linked teacher profile. The substitute must be a different active teacher.
- The assignment reason is mandatory. This workflow records a reason but does not itself approve leave or prove absence; administrators must verify the leave/absence record before assigning coverage.
- The original timetable is not edited. A separate coverage record preserves the original and substitute teacher, class, subject, period, room, reason and audit trail.
- Teacher accounts can view only assignments where their linked teacher profile is the original or substitute teacher.
- Scheduled assignments can be cancelled with a reason or marked completed after the period ends in Asia/Karachi time.
- Regular timetable overlaps and other same-day coverage overlaps are rejected. Unique timetable/date indexing prevents duplicate assignment of the same period.

## MongoDB indexes

The model uses `autoIndex: false`. Before enabling this feature in a production environment, review existing data and create the indexes explicitly during a planned maintenance window:

```javascript
db.teacher_substitutions.createIndex({ substitution_id: 1 }, { unique: true, name: "substitution_id_unique" });
db.teacher_substitutions.createIndex(
  { timetable_id: 1, date_key: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: ["Scheduled", "Completed"] } },
    name: "one_active_or_completed_assignment_per_period_day"
  }
);
db.teacher_substitutions.createIndex({ substitute_teacher_id: 1, date_key: 1, status: 1 });
db.teacher_substitutions.createIndex({ date_key: 1, status: 1 });
```

Confirm the MongoDB server version supports the partial-index expression before rollout. Resolve any duplicate timetable/date rows before creating the unique index. Do not run this migration against production without an approved backup and maintenance plan.

## Transactions and verification

- The create, cancel and complete flows write their audit event in the same MongoDB transaction as the coverage change. Use a replica set or sharded cluster with transaction support.
- The integration suite uses a dedicated local MongoDB database and refuses non-local hosts or a database name other than `school_management_integration_test`. It requires a dedicated test-only `JWT_SECRET`.
- Run `npm run test:integration` with the local isolated MongoDB URI and test-only JWT secret, then `npm run lint` and `npm run build`.
- No production database migration, credentials, deployment or merge is part of this PR.
