# Library Management Index Rollout

The Library Book and Library Loan schemas set `autoIndex: false`. This is intentional: application startup must not create or change indexes in an existing school database without an approved operator rollout.

## Read-only preflight

Run these checks against the intended database before creating indexes. Do not proceed while any duplicate or stock-reconciliation result remains unexplained.

```javascript
// Duplicate catalogue IDs
db.librarybooks.aggregate([
  { $group: { _id: "$book_id", count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
]);

// Duplicate non-empty ISBNs (the application treats ISBN as unique when supplied)
db.librarybooks.aggregate([
  { $match: { isbn: { $type: "string", $gt: "" } } },
  { $group: { _id: "$isbn", count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
]);

// Duplicate loan IDs
db.libraryloans.aggregate([
  { $group: { _id: "$loan_id", count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
]);

// More than one active copy of the same title issued to the same student
db.libraryloans.aggregate([
  { $match: { status: "Issued" } },
  { $group: { _id: { book_id: "$book_id", student_id: "$student_id" }, count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
]);

// Stock reconciliation: available copies + currently issued loans must equal total copies
db.librarybooks.aggregate([
  { $lookup: {
      from: "libraryloans",
      let: { bookId: "$book_id" },
      pipeline: [
        { $match: { $expr: { $and: [{ $eq: ["$book_id", "$$bookId"] }, { $eq: ["$status", "Issued"] }] } } },
        { $count: "issued" }
      ],
      as: "activeLoanCounts"
  } },
  { $set: { issuedCopies: { $ifNull: [{ $first: "$activeLoanCounts.issued" }, 0] } } },
  { $match: { $expr: { $ne: [{ $add: ["$available_copies", "$issuedCopies"] }, "$total_copies"] } } },
  { $project: { book_id: 1, title: 1, total_copies: 1, available_copies: 1, issuedCopies: 1 } }
]);
```

If any query returns rows, stop and have the school operator reconcile the affected records. Do not delete or rewrite historical loan data automatically.

## Operator-approved index creation

After the read-only checks are clean and an approved maintenance window is arranged, create the schema indexes:

```javascript
db.librarybooks.createIndex({ book_id: 1 }, { unique: true, name: "book_id_1" });
db.librarybooks.createIndex({ active: 1 }, { name: "active_1" });
db.librarybooks.createIndex({ title: 1, author: 1 }, { name: "title_1_author_1" });
db.librarybooks.createIndex(
  { isbn: 1 },
  { unique: true, partialFilterExpression: { isbn: { $type: "string", $gt: "" } }, name: "isbn_1" }
);

db.libraryloans.createIndex({ loan_id: 1 }, { unique: true, name: "loan_id_1" });
db.libraryloans.createIndex({ book_id: 1 }, { name: "book_id_1" });
db.libraryloans.createIndex({ student_id: 1 }, { name: "student_id_1" });
db.libraryloans.createIndex({ status: 1 }, { name: "status_1" });
db.libraryloans.createIndex({ student_id: 1, status: 1, due_date: 1 }, { name: "student_id_1_status_1_due_date_1" });
db.libraryloans.createIndex({ book_id: 1, status: 1 }, { name: "book_id_1_status_1" });
db.libraryloans.createIndex(
  { book_id: 1, student_id: 1, status: 1 },
  { unique: true, partialFilterExpression: { status: "Issued" }, name: "book_id_1_student_id_1_status_1" }
);
```

Verify the result with `db.librarybooks.getIndexes()` and `db.libraryloans.getIndexes()`. The real-MongoDB integration suite creates indexes only in its PID-scoped disposable localhost database. This document does not connect to, inspect, or mutate production data, and no index is created automatically by this change.
