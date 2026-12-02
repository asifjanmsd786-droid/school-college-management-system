# Transport active-route index rollout

Each active transport route reserves seats against its assigned vehicle's capacity counter. To keep that route-scoped counter equivalent to the vehicle's total occupancy, a vehicle may be assigned to only one active route. Historical inactive routes may continue to reference the same vehicle.

## 1. Read-only duplicate preflight

Run against the intended database before creating the index:

```javascript
db.transportroutes.aggregate([
  { $match: { active: true } },
  {
    $group: {
      _id: "$vehicle_id",
      route_ids: { $push: "$route_id" },
      count: { $sum: 1 }
    }
  },
  { $match: { count: { $gt: 1 } } }
]);
```

If any rows are returned, stop. Have an authorized school operator review active route assignments and reconcile them manually. Do not automatically deactivate routes or change student assignments.

## 2. Explicit index creation

Only after the preflight is clear and the school operator approves, run:

```javascript
db.transportroutes.createIndex(
  { vehicle_id: 1 },
  {
    unique: true,
    partialFilterExpression: { active: true },
    name: "uniq_active_vehicle_route"
  }
);
```

## 3. Verification

```javascript
db.transportroutes.getIndexes().filter(
  index => index.name === "uniq_active_vehicle_route"
);
```

Confirm the unique key and active-only partial filter. This document is an operator guide only: application startup does not run the preflight, create the index, modify production records, or access credentials.
