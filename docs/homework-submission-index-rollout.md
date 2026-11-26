# Homework Submission Unique Index Rollout

The homework-submission schema sets `autoIndex: false`. Normal application startup must not build the unique index against existing school records without an operator preflight.

## 1. Read-only duplicate preflight

Run against the intended school database using an authorized MongoDB operator account:

```javascript
db.homeworksubmissions.aggregate([
  {
    $group: {
      _id: { homework_id: "$homework_id", student_id: "$student_id" },
      submission_ids: { $push: "$submission_id" },
      count: { $sum: 1 }
    }
  },
  { $match: { count: { $gt: 1 } } }
]);
```

Do not proceed while duplicate homework/student pairs remain unresolved. Review the affected submissions with the school and preserve the authoritative student work. Do not automatically delete or rewrite records.

## 2. Explicit index creation

After the preflight returns no unresolved duplicates and the school operator approves the change, run:

```javascript
db.homeworksubmissions.createIndex(
  { homework_id: 1, student_id: 1 },
  { unique: true, name: "uniq_homework_student_submission" }
);
```

This index is required to enforce one submission per student/homework assignment under concurrent submissions.

## 3. Verification

```javascript
db.homeworksubmissions.getIndexes().filter(
  index => index.name === "uniq_homework_student_submission"
);
```

Confirm the key pattern and `unique: true` before considering the rollout complete.

This guide is documentation only. No production database, records, credentials, environment variables, or deployment settings were accessed or changed while preparing it. Index creation is an explicit authorized-operator task.
