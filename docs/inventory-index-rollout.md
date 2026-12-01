# Inventory Index Rollout

The inventory item and movement schemas disable automatic index creation. Before applying indexes to an existing school database, run these read-only duplicate checks:

```javascript
db.inventoryitems.aggregate([
  { $group: { _id: "$item_id", count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
]);
db.inventorymovements.aggregate([
  { $group: { _id: "$movement_id", count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
]);
```

Do not proceed while duplicate identifiers remain unresolved. Have an authorized school operator manually reconcile records; do not delete movement history.

After the preflight is clear and the operator approves, create the declared indexes:

```javascript
db.inventoryitems.createIndex({ item_id: 1 }, { unique: true, name: "item_id_1" });
db.inventoryitems.createIndex({ category: 1 }, { name: "category_1" });
db.inventoryitems.createIndex({ active: 1 }, { name: "active_1" });
db.inventoryitems.createIndex({ name: 1, category: 1 }, { name: "name_1_category_1" });

db.inventorymovements.createIndex({ movement_id: 1 }, { unique: true, name: "movement_id_1" });
db.inventorymovements.createIndex({ item_id: 1 }, { name: "item_id_1" });
db.inventorymovements.createIndex({ created_at: 1 }, { name: "created_at_1" });
db.inventorymovements.createIndex({ item_id: 1, created_at: -1 }, { name: "item_id_1_created_at_-1" });
```

Verify with `getIndexes()` on both collections. Integration tests explicitly create indexes only in their disposable localhost database. This guide is documentation only; application startup does not run production preflight, index creation, record changes or credential access.
