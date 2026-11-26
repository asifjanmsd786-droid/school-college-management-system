# Resource Booking Index Rollout

The resource booking schema disables automatic index creation. Before applying indexes to an existing school database, run these read-only duplicate checks:

```javascript
db.resourcebookings.aggregate([
  { $match: { status: "Booked" } },
  { $unwind: "$minute_slots" },
  { $group: { _id: { resource_key: "$resource_key", booking_date: "$booking_date", minute_slot: "$minute_slots" }, count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
]);
db.resourcebookings.aggregate([
  { $match: { status: "Booked", teacher_key: { $exists: true } } },
  { $unwind: "$minute_slots" },
  { $group: { _id: { teacher_key: "$teacher_key", booking_date: "$booking_date", minute_slot: "$minute_slots" }, count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
]);
```

Do not proceed while conflicts remain unresolved. Have an authorized school operator review the conflicting bookings; do not delete booking history.

After preflight and explicit operator approval, create the indexes:

```javascript
db.resourcebookings.createIndex({ booking_id: 1 }, { unique: true, name: "uniq_resource_booking_id" });
db.resourcebookings.createIndex(
  { resource_key: 1, booking_date: 1, minute_slots: 1 },
  { unique: true, partialFilterExpression: { status: "Booked" }, name: "uniq_resource_booking_slot" }
);
db.resourcebookings.createIndex(
  { teacher_key: 1, booking_date: 1, minute_slots: 1 },
  { unique: true, partialFilterExpression: { status: "Booked", teacher_key: { $exists: true } }, name: "uniq_teacher_booking_slot" }
);
db.resourcebookings.createIndex({ booking_date: 1, start_time: 1 }, { name: "resource_booking_date_start" });
```

Verify with `db.resourcebookings.getIndexes()`. Integration tests create indexes only in a disposable PID-scoped localhost database. Application startup does not create or migrate production indexes.
