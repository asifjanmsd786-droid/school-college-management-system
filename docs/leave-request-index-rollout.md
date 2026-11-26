# Leave Request Active-Day Index Rollout

The leave-request schema sets `autoIndex: false`. Application startup must not build the unique overlap index against existing school records automatically.

## 1. Read-only duplicate preflight

Run this query against the intended school database using an authorized MongoDB operator account. It reports active leave requests that reserve the same student/date combination:

```javascript
db.leaverequests.aggregate([
  { $match: { active_for_overlap: true } },
  { $unwind: "$overlap_day_keys" },
  {
    $group: {
      _id: { student_id: "$student_id", day: "$overlap_day_keys" },
      request_ids: { $push: "$request_id" },
      count: { $sum: 1 }
    }
  },
  { $match: { count: { $gt: 1 } } }
]);
```

Do not proceed while this query returns unresolved duplicates. Review the affected requests with the school before deciding which request should retain each reserved day. Do not automatically delete or rewrite school records.

## 2. Explicit index creation

Only after the preflight returns no unresolved duplicates, and after the school operator has approved the change, run:

```javascript
db.leaverequests.createIndex(
  { student_id: 1, overlap_day_keys: 1 },
  {
    unique: true,
    partialFilterExpression: { active_for_overlap: true },
    name: "uniq_active_student_leave_days"
  }
);
```

The index is required to prevent concurrent overlapping Pending/Approved leave requests. Rejected requests set `active_for_overlap: false`, releasing their reserved dates.

## 3. Verification

```javascript
db.leaverequests.getIndexes().filter(
  index => index.name === "uniq_active_student_leave_days"
);
```

Confirm the key pattern, `unique: true`, and partial filter before considering the rollout complete.

This guide is documentation only. No production database, records, credentials, environment variables, or deployment settings were accessed or changed by preparing it. The index must be created by an authorized operator after reviewing the preflight results.
