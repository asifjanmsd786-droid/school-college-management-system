# Transport index rollout

A route's active assignment counter is scoped to its vehicle. An active vehicle must therefore be associated with at most one active route.

## Read-only preflight

```javascript
db.transportroutes.aggregate([
  { $match: { active: true } },
  { $group: { _id: "$vehicle_id", route_ids: { $push: "$route_id" }, count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
]);
db.transportassignments.aggregate([
  { $match: { status: "Active" } },
  { $group: { _id: "$student_id", assignment_ids: { $push: "$assignment_id" }, count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
]);
```

Stop and have an authorized operator review any returned records. Do not automatically cancel routes or assignments.

## Index rollout

Only after clean preflight and explicit operator approval, create the partial unique indexes defined by the Transport schemas. Verify the exact key pattern and partial filter with `getIndexes()`. Application startup must not create or rebuild these indexes.
