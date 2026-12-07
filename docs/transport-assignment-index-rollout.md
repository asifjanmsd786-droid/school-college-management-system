# Transport index rollout

All three transport schemas intentionally use `autoIndex: false`. This means **none of their schema indexes are created automatically at application startup**. Every index listed below must exist in each environment before relying on the transport API's uniqueness guarantees and query performance.

This is an operator procedure only. The application and integration suite do not create indexes in a production database.

## Required indexes

Run these commands against the intended database after completing the preflight below. The default index names match MongoDB/Mongoose key-pattern naming.

### `transportvehicles`

```javascript
db.transportvehicles.createIndex({ vehicle_id: 1 }, { unique: true });
db.transportvehicles.createIndex({ registration_no: 1 }, { unique: true });
db.transportvehicles.createIndex({ active: 1 });
```

### `transportroutes`

```javascript
db.transportroutes.createIndex({ route_id: 1 }, { unique: true });
db.transportroutes.createIndex({ vehicle_id: 1 });
db.transportroutes.createIndex({ active: 1 });
```

### `transportassignments`

```javascript
db.transportassignments.createIndex({ assignment_id: 1 }, { unique: true });
db.transportassignments.createIndex({ student_id: 1 });
db.transportassignments.createIndex({ route_id: 1 });
db.transportassignments.createIndex({ status: 1 });
db.transportassignments.createIndex(
  { student_id: 1, status: 1 },
  {
    name: "uniq_active_transport_assignment_per_student",
    unique: true,
    partialFilterExpression: { status: "Active" }
  }
);
```

The final partial unique index is the cross-route/cross-vehicle race guard: one student may have at most one assignment with `status: "Active"`. The simple `student_id` index is also retained because it is explicitly declared by the schema.

## Operator preflight

1. Take/confirm a current database backup using the environment's approved backup procedure.
2. Confirm the collection names and inspect existing indexes:
   ```javascript
   ["transportvehicles", "transportroutes", "transportassignments"].forEach((name) => {
     print(name);
     printjson(db.getCollection(name).getIndexes());
   });
   ```
3. Check duplicate values for every unique key before creating any missing unique index:
   ```javascript
   db.transportvehicles.aggregate([
     { $group: { _id: "$vehicle_id", count: { $sum: 1 } } },
     { $match: { count: { $gt: 1 } } }
   ]);
   db.transportvehicles.aggregate([
     { $group: { _id: "$registration_no", count: { $sum: 1 } } },
     { $match: { count: { $gt: 1 } } }
   ]);
   db.transportroutes.aggregate([
     { $group: { _id: "$route_id", count: { $sum: 1 } } },
     { $match: { count: { $gt: 1 } } }
   ]);
   db.transportassignments.aggregate([
     { $group: { _id: "$assignment_id", count: { $sum: 1 } } },
     { $match: { count: { $gt: 1 } } }
   ]);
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
4. If any duplicate query returns rows, **stop**. Review and reconcile those records through the institution's approved data-correction process before creating the corresponding unique index. Do not delete or deactivate records automatically.
5. For each index, compare the existing key pattern and options with the required definition. Create only missing indexes. If an index with the same key pattern has different options, stop and review it rather than dropping or replacing it without an approved migration.
6. Verify all required indexes with `getIndexes()`, including `unique: true` for each unique index and the exact partial filter on `uniq_active_transport_assignment_per_student`.

Creating an already-existing index with the same key pattern and options is normally idempotent. Do not assume an index with a similar name is equivalent; verify its key pattern and options.

## Scope and safety

- This document is an operator procedure; application code does not run it.
- Do not run it against production without the institution's explicit change approval and a current backup.
- Preflight aggregation queries do not modify records.
- Index creation changes database metadata but does not modify application records.
- The integration suite creates indexes only in its disposable, process-scoped local test database.
- The transport schemas use `autoIndex: false` to avoid implicit index builds during application startup; it does not mean indexes are optional.
