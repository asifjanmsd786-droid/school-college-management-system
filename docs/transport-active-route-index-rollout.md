# Transport Management Index Rollout

Transport Vehicle, Route and Assignment schemas set `autoIndex: false`. Application startup must not create or modify indexes in an existing school database without an approved operator rollout.

## Read-only preflight

Run these checks against the intended database before creating indexes. If any query returns rows, stop and have an authorized school operator reconcile the affected records manually. Do not automatically delete routes, assignments or historical data.

```javascript
// Duplicate vehicle IDs
db.transportvehicles.aggregate([
  { $group: { _id: "$vehicle_id", count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
]);

// Duplicate normalized registration numbers
db.transportvehicles.aggregate([
  { $group: { _id: { $toUpper: { $trim: { input: "$registration_no" } } }, count: { $sum: 1 }, ids: { $push: "$vehicle_id" } } },
  { $match: { count: { $gt: 1 } } }
]);

// Duplicate route IDs
db.transportroutes.aggregate([
  { $group: { _id: "$route_id", count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
]);

// A vehicle may have only one active route
db.transportroutes.aggregate([
  { $match: { active: true } },
  { $group: { _id: "$vehicle_id", route_ids: { $push: "$route_id" }, count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
]);

// Duplicate assignment IDs
db.transportassignments.aggregate([
  { $group: { _id: "$assignment_id", count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
]);

// A student may have only one active transport assignment
db.transportassignments.aggregate([
  { $match: { status: "Active" } },
  { $group: { _id: "$student_id", assignment_ids: { $push: "$assignment_id" }, count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
]);

// Verify each route's cached capacity counter against active assignment records
db.transportroutes.aggregate([
  { $lookup: {
      from: "transportassignments",
      let: { routeId: "$route_id" },
      pipeline: [
        { $match: { $expr: { $and: [{ $eq: ["$route_id", "$$routeId"] }, { $eq: ["$status", "Active"] }] } } },
        { $count: "activeCount" }
      ],
      as: "assignmentCounts"
  } },
  { $set: { actualActiveCount: { $ifNull: [{ $first: "$assignmentCounts.activeCount" }, 0] } } },
  { $match: { $expr: { $ne: ["$active_assignments_count", "$actualActiveCount"] } } },
  { $project: { route_id: 1, vehicle_id: 1, active_assignments_count: 1, actualActiveCount: 1 } }
]);

// Active route occupancy must not exceed the assigned active vehicle's capacity
db.transportroutes.aggregate([
  { $match: { active: true } },
  { $lookup: { from: "transportvehicles", localField: "vehicle_id", foreignField: "vehicle_id", as: "vehicle" } },
  { $unwind: { path: "$vehicle", preserveNullAndEmptyArrays: true } },
  { $match: { $expr: { $or: [
    { $eq: ["$vehicle", null] },
    { $ne: ["$vehicle.active", true] },
    { $gt: ["$active_assignments_count", "$vehicle.capacity"] }
  ] } } },
  { $project: { route_id: 1, vehicle_id: 1, active_assignments_count: 1, vehicle: 1 } }
]);
```

## Operator-approved index creation

After the read-only checks are clear and the school operator approves the maintenance window, create the schema indexes:

```javascript
db.transportvehicles.createIndex({ vehicle_id: 1 }, { unique: true, name: "vehicle_id_1" });
db.transportvehicles.createIndex({ active: 1 }, { name: "active_1" });
db.transportvehicles.createIndex({ registration_no: 1 }, { unique: true, name: "registration_no_1" });

db.transportroutes.createIndex({ route_id: 1 }, { unique: true, name: "route_id_1" });
db.transportroutes.createIndex({ vehicle_id: 1 }, { name: "vehicle_id_1" });
db.transportroutes.createIndex({ active: 1 }, { name: "active_1" });
db.transportroutes.createIndex(
  { vehicle_id: 1 },
  { unique: true, partialFilterExpression: { active: true }, name: "uniq_active_vehicle_route" }
);

db.transportassignments.createIndex({ assignment_id: 1 }, { unique: true, name: "assignment_id_1" });
db.transportassignments.createIndex({ student_id: 1 }, { name: "student_id_1" });
db.transportassignments.createIndex({ route_id: 1 }, { name: "route_id_1" });
db.transportassignments.createIndex({ status: 1 }, { name: "status_1" });
db.transportassignments.createIndex(
  { student_id: 1, status: 1 },
  { unique: true, partialFilterExpression: { status: "Active" }, name: "student_id_1_status_1" }
);
```

Verify with `getIndexes()` on all three collections. The integration suite creates these indexes only in a PID-scoped disposable localhost database. This guide does not connect to production, create indexes, change records, or access credentials.
