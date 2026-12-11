# Library index rollout

Library schemas must keep `autoIndex: false`. Do not create indexes automatically against an existing school database.

## Read-only preflight

Run against the intended database and review every returned row before any index change:

```javascript
db.librarybooks.aggregate([
  { $group: { _id: "$book_id", count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
]);
db.librarybooks.aggregate([
  { $match: { isbn: { $type: "string", $gt: "" } } },
  { $group: { _id: "$isbn", count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
]);
db.libraryloans.aggregate([
  { $match: { status: "Issued" } },
  { $group: { _id: { book_id: "$book_id", student_id: "$student_id" }, count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
]);
db.librarybooks.aggregate([
  { $lookup: {
      from: "libraryloans",
      let: { bookId: "$book_id" },
      pipeline: [
        { $match: { $expr: { $and: [
          { $eq: ["$book_id", "$$bookId"] },
          { $eq: ["$status", "Issued"] }
        ] } } },
        { $count: "issued" }
      ],
      as: "activeLoanCounts"
  } },
  { $set: { issuedCopies: { $ifNull: [{ $first: "$activeLoanCounts.issued" }, 0] } } },
  { $match: { $expr: { $ne: [{ $add: ["$available_copies", "$issuedCopies"] }, "$total_copies"] } } },
  { $project: { book_id: 1, title: 1, total_copies: 1, available_copies: 1, issuedCopies: 1 } }
]);
```

Stop if duplicates or stock discrepancies are found. Never auto-delete or rewrite historic loans to make an index succeed.

## Approved index creation

Only after a clean preflight and an authorized maintenance approval, create schema indexes. Verify with `getIndexes()`. No application startup or request handler should create indexes or mutate historic library data.
