# Transport assignment index rollout

The transport API relies on a MongoDB partial unique index to guarantee that one student cannot have more than one active transport assignment, including when two requests race.

The model intentionally uses `autoIndex: false`. Do not rely on application startup to create this index. The index must exist in each environment before enabling the transport assignment workflow there.

## Required index

Collection: `transportassignments`

Index:
```javascript
db.transportassignments.createIndex(
  { student_id: 1, status: 1 },
  {
    name: "uniq_active_transport_assignment_per_student",
    unique: true,
    partialFilterExpression: { status: "Active" }
  }
);
```

## Operator preflight

1. Take/confirm a current database backup using the environment's approved backup procedure.
2. Confirm the collection name and inspect existing indexes:
   ```javascript
   db.getCollectionNames().filter((name) => name === "transportassignments");
   db.transportassignments.getIndexes();
   ```
3. Check for existing duplicate active assignments:
   ```javascript
   db.transportassignments.aggregate([
     { $match: { status: "Active" } },
     {
       $group: {
         _id: "$student_id",
         count: { $sum: 1 },
         assignment_ids: { $push: "$assignment_id" }
       }
     },
     { $match: { count: { $gt: 1 } } }
   ]);
   ```
4. If the aggregation returns any rows, **stop**. Review and reconcile those records through the institution's approved data-correction process before creating the unique index. Do not delete or deactivate records automatically.
5. If no duplicates are returned, create the index using the command above.
6. Verify that `getIndexes()` lists `uniq_active_transport_assignment_per_student` with `unique: true` and the expected partial filter.

The command is idempotent when the same index and options already exist. If an index with the same key pattern but different options exists, stop and review it rather than dropping or replacing it without an approved migration.

## Scope and safety

- This document is an operator procedure; application code does not run it.
- Do not run it against production without the institution's explicit change approval and backup.
- No records are modified by the preflight aggregation or by index creation.
- The integration test creates indexes only in its disposable, process-scoped local test database.
