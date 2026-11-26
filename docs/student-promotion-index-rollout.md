# Student Promotion Unique Index Rollout

The student-promotion model disables automatic index creation. The unique student/academic-year index is required to prevent duplicate plans, including when two administrators create a plan concurrently.

## 1. Read-only duplicate preflight

Run against the intended school database using an authorized MongoDB operator account:

```javascript
db.studentpromotions.aggregate([
  {
    $group: {
      _id: { student_id: "$student_id", to_academic_year: "$to_academic_year" },
      promotion_ids: { $push: "$promotion_id" },
      count: { $sum: 1 }
    }
  },
  { $match: { count: { $gt: 1 } } }
]);
```

Do not proceed while duplicate student/year pairs remain unresolved. Review the affected records with the school; do not automatically delete or rewrite promotion decisions.

## 2. Explicit index creation

After the preflight returns no unresolved duplicates and the school operator approves the change, run:

```javascript
db.studentpromotions.createIndex(
  { student_id: 1, to_academic_year: 1 },
  { unique: true, name: "uniq_student_promotion_academic_year" }
);
```

## 3. Verification

```javascript
db.studentpromotions.getIndexes().filter(
  index => index.name === "uniq_student_promotion_academic_year"
);
```

Confirm the key pattern and `unique: true` before enabling the workflow. This document is a rollout guide only; it does not authorize a production migration. No production database, credentials, or records were accessed or changed while preparing it.
