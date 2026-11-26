# Student Resources Index Rollout

Library, Transport, and QR attendance schemas disable automatic index creation. Use an authorized MongoDB operator account and run these read-only preflight checks against the intended school database:

```javascript
db.librarybooks.aggregate([{ $group: { _id: "$book_id", n: { $sum: 1 } } }, { $match: { n: { $gt: 1 } } }]);
db.libraryloans.aggregate([
  { $match: { status: "Issued" } },
  { $group: { _id: { book_id: "$book_id", student_id: "$student_id" }, n: { $sum: 1 } } },
  { $match: { n: { $gt: 1 } } }
]);
db.transportvehicles.aggregate([{ $group: { _id: "$vehicle_id", n: { $sum: 1 } } }, { $match: { n: { $gt: 1 } } }]);
db.transportvehicles.aggregate([{ $group: { _id: "$registration_no", n: { $sum: 1 } } }, { $match: { n: { $gt: 1 } } }]);
db.transportassignments.aggregate([
  { $match: { status: "Active" } },
  { $group: { _id: "$student_id", n: { $sum: 1 } } },
  { $match: { n: { $gt: 1 } } }
]);
db.qrattendancetokens.aggregate([
  { $match: { used_at: { $exists: false } } },
  { $group: { _id: "$student_id", n: { $sum: 1 } } },
  { $match: { n: { $gt: 1 } } }
]);
```

Do not proceed while duplicates remain unresolved. Have the school operator manually reconcile affected records; never automatically delete loans, assignments, vehicles, or attendance tokens.

After review and explicit operator approval, create the indexes:

```javascript
db.librarybooks.createIndex({ book_id: 1 }, { unique: true, name: "book_id_1" });
db.librarybooks.createIndex({ category: 1 }, { name: "category_1" });
db.librarybooks.createIndex({ active: 1 }, { name: "active_1" });
db.librarybooks.createIndex({ name: 1, category: 1 }, { name: "name_1_category_1" });
db.librarybooks.createIndex({ isbn: 1 }, { unique: true, partialFilterExpression: { isbn: { $type: "string", $gt: "" } }, name: "isbn_1" });

db.libraryloans.createIndex({ loan_id: 1 }, { unique: true, name: "loan_id_1" });
db.libraryloans.createIndex({ book_id: 1 }, { name: "book_id_1" });
db.libraryloans.createIndex({ student_id: 1 }, { name: "student_id_1" });
db.libraryloans.createIndex({ status: 1 }, { name: "status_1" });
db.libraryloans.createIndex({ student_id: 1, status: 1, due_date: 1 }, { name: "student_id_1_status_1_due_date_1" });
db.libraryloans.createIndex({ book_id: 1, status: 1 }, { name: "book_id_1_status_1" });
db.libraryloans.createIndex({ book_id: 1, student_id: 1, status: 1 }, { unique: true, partialFilterExpression: { status: "Issued" }, name: "book_id_1_student_id_1_status_1" });

db.transportvehicles.createIndex({ vehicle_id: 1 }, { unique: true, name: "vehicle_id_1" });
db.transportvehicles.createIndex({ active: 1 }, { name: "active_1" });
db.transportvehicles.createIndex({ registration_no: 1 }, { unique: true, name: "registration_no_1" });
db.transportroutes.createIndex({ route_id: 1 }, { unique: true, name: "route_id_1" });
db.transportroutes.createIndex({ vehicle_id: 1 }, { name: "vehicle_id_1" });
db.transportroutes.createIndex({ active: 1 }, { name: "active_1" });
db.transportassignments.createIndex({ assignment_id: 1 }, { unique: true, name: "assignment_id_1" });
db.transportassignments.createIndex({ student_id: 1 }, { name: "student_id_1" });
db.transportassignments.createIndex({ route_id: 1 }, { name: "route_id_1" });
db.transportassignments.createIndex({ status: 1 }, { name: "status_1" });
db.transportassignments.createIndex({ student_id: 1, status: 1 }, { unique: true, partialFilterExpression: { status: "Active" }, name: "student_id_1_status_1" });

db.qrattendancetokens.createIndex({ token_hash: 1 }, { unique: true, name: "token_hash_1" });
db.qrattendancetokens.createIndex({ student_id: 1 }, { name: "student_id_1" });
db.qrattendancetokens.createIndex({ expires_at: 1 }, { expireAfterSeconds: 0, name: "expires_at_1" });
db.qrattendancetokens.createIndex({ student_id: 1, used_at: 1, expires_at: 1 }, { name: "student_id_1_used_at_1_expires_at_1" });
db.qrattendancetokens.createIndex({ student_id: 1 }, { unique: true, partialFilterExpression: { used_at: { $exists: false } }, name: "student_id_1_unused_qr_unique" });
```

Verify with `getIndexes()` on each collection. Integration tests create indexes only in PID-scoped disposable localhost databases. This guide is documentation only; application startup does not run production preflight, index creation, record changes, or credential access.
