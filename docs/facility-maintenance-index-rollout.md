# Facility Maintenance Index Rollout

The facility maintenance request model disables automatic index creation. Before creating indexes in an existing school database, run this read-only duplicate check:

```javascript
db.facilitymaintenancerequests.aggregate([
  { $group: { _id: "$request_id", count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
]);
```

Do not proceed while duplicate request IDs remain unresolved. Have the school operator manually reconcile the records.

After review and explicit operator approval, create the indexes:

```javascript
db.facilitymaintenancerequests.createIndex({ request_id: 1 }, { unique: true, name: "request_id_1" });
db.facilitymaintenancerequests.createIndex({ priority: 1 }, { name: "priority_1" });
db.facilitymaintenancerequests.createIndex({ status: 1 }, { name: "status_1" });
db.facilitymaintenancerequests.createIndex({ status: 1, priority: 1, created_at: -1 }, { name: "status_1_priority_1_created_at_-1" });
db.facilitymaintenancerequests.createIndex({ location: 1, created_at: -1 }, { name: "location_1_created_at_-1" });
```

Verify using `db.facilitymaintenancerequests.getIndexes()`. The integration suite creates indexes only in its PID-scoped disposable localhost database. This document does not perform production preflight, index creation, record changes or credential access.
