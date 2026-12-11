# QR attendance index rollout

Live QR tokens are one-time credentials. The token, attendance record, and audit event must be committed in one MongoDB transaction. Token generation must store only the canonical `Student.record_id` as `student_id`; MongoDB `_id` is an internal key and must not be accepted as a public student identifier.

## Read-only preflight

```javascript
db.qrattendancetokens.aggregate([
  { $match: { is_used: false } },
  { $group: { _id: "$student_id", count: { $sum: 1 }, token_ids: { $push: "$_id" } } },
  { $match: { count: { $gt: 1 } } }
]);
db.attendances.aggregate([
  { $group: { _id: { student_id: "$student_id", date: "$date" }, count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
]);
```

Stop if duplicates exist. Do not delete tokens or attendance records automatically. Review legacy tokens where `is_used` is absent before any controlled backfill.

## Index rollout

The partial unique unused-token index and the existing attendance uniqueness constraint must be reviewed against the live collection before creation. Create or backfill only in an approved maintenance window after the preflight is clean. Keep `autoIndex: false` for controlled rollout.
