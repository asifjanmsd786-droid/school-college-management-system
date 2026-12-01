# Student Resources Index Rollout

The new Library, Transport and Announcement Acknowledgement schemas disable automatic index creation. Run the following read-only duplicate checks against the intended school database before creating the unique indexes. Use an authorized MongoDB operator account.

## 1. Read-only duplicate preflight

```javascript
// Library catalogue IDs and non-empty ISBN values
db.librarybooks.aggregate([
  { $group: { _id: "$book_id", count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
]);
db.librarybooks.aggregate([
  { $match: { isbn: { $type: "string", $gt: "" } } },
  { $group: { _id: "$isbn", count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
]);

// Active loan uniqueness (one issued copy of a given book per student)
db.libraryloans.aggregate([
  { $match: { status: "Issued" } },
  { $group: { _id: { book_id: "$book_id", student_id: "$student_id" }, count: { $sum: 1 }, loan_ids: { $push: "$loan_id" } } },
  { $match: { count: { $gt: 1 } } }
]);

// Transport vehicle IDs and registration numbers
db.transportvehicles.aggregate([
  { $group: { _id: "$vehicle_id", count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
]);
db.transportvehicles.aggregate([
  { $group: { _id: "$registration_no", count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
]);

// One active transport assignment per student
db.transportassignments.aggregate([
  { $match: { status: "Active" } },
  { $group: { _id: "$student_id", count: { $sum: 1 }, assignment_ids: { $push: "$assignment_id" } } },
  { $match: { count: { $gt: 1 } } }
]);

// One acknowledgement receipt per user and announcement
db.announcementacknowledgements.aggregate([
  { $group: { _id: { announcement_id: "$announcement_id", user_id: "$user_id" }, count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
]);
```

Do not proceed while duplicates remain unresolved. Have the school operator review and manually reconcile records; do not automatically delete loans, assignments, vehicles, books or acknowledgement receipts.

## 2. Explicit index creation

After the preflight is clear and the school operator approves:

```javascript
db.librarybooks.createIndex({ book_id: 1 }, { unique: true, name: "book_id_1" });
db.librarybooks.createIndex({ active: 1 }, { name: "active_1" });
db.librarybooks.createIndex({ title: 1, author: 1 }, { name: "title_1_author_1" });
db.librarybooks.createIndex(
  { isbn: 1 },
  { unique: true, partialFilterExpression: { isbn: { $type: "string", $gt: "" } }, name: "isbn_1" }
);

db.libraryloans.createIndex({ loan_id: 1 }, { unique: true, name: "loan_id_1" });
db.libraryloans.createIndex({ book_id: 1 }, { name: "book_id_1" });
db.libraryloans.createIndex({ student_id: 1 }, { name: "student_id_1" });
db.libraryloans.createIndex({ status: 1 }, { name: "status_1" });
db.libraryloans.createIndex({ student_id: 1, status: 1, due_date: 1 }, { name: "student_id_1_status_1_due_date_1" });
db.libraryloans.createIndex({ book_id: 1, status: 1 }, { name: "book_id_1_status_1" });
db.libraryloans.createIndex(
  { book_id: 1, student_id: 1, status: 1 },
  { unique: true, partialFilterExpression: { status: "Issued" }, name: "book_id_1_student_id_1_status_1" }
);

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
db.transportassignments.createIndex(
  { student_id: 1, status: 1 },
  { unique: true, partialFilterExpression: { status: "Active" }, name: "student_id_1_status_1" }
);

db.announcementacknowledgements.createIndex({ announcement_id: 1 }, { name: "announcement_id_1" });
db.announcementacknowledgements.createIndex({ user_id: 1 }, { name: "user_id_1" });
db.announcementacknowledgements.createIndex(
  { announcement_id: 1, user_id: 1 },
  { unique: true, name: "announcement_id_1_user_id_1" }
);
```

## 3. Verification

Use `getIndexes()` on each collection and confirm the unique and partial filters match the definitions above. Integration tests explicitly create indexes only inside their disposable localhost databases. This document is an operator guide only; no production preflight, index creation, record changes, credentials or deployment settings are performed by application code.
