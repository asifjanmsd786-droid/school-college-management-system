# Student Pickup Contact Index Rollout

The pickup-contact schema disables automatic index creation. The unique active-contact index prevents two pending/approved contacts from using the same phone number for one student, including concurrent submissions.

## 1. Read-only duplicate preflight

Run against the intended school database using an authorized MongoDB operator account:

```javascript
db.studentpickupcontacts.aggregate([
  { $match: { status: { $in: ["Pending", "Approved"] } } },
  {
    $group: {
      _id: { student_id: "$student_id", phone: "$phone" },
      contact_ids: { $push: "$contact_id" },
      count: { $sum: 1 }
    }
  },
  { $match: { count: { $gt: 1 } } }
]);
```

Do not proceed while duplicate active student/phone pairs remain unresolved. Have the school verify the authorized contact and manually resolve the records. Do not automatically delete or revoke contacts.

## 2. Explicit index creation

After the preflight returns no unresolved duplicates and the school operator approves the change:

```javascript
db.studentpickupcontacts.createIndex(
  { student_id: 1, phone: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: ["Pending", "Approved"] } },
    name: "uniq_active_student_pickup_phone"
  }
);

db.studentpickupcontacts.createIndex({ student_id: 1, phone: 1, status: 1 });
db.studentpickupcontacts.createIndex({ created_by_user_id: 1, created_at: -1 });
```

This partial unique index requires MongoDB 6.0 or later. The integration suite explicitly creates all indexes only in its isolated localhost database.

## 3. Verification

```javascript
db.studentpickupcontacts.getIndexes().filter(
  index => index.name === "uniq_active_student_pickup_phone"
);
```

Confirm the key pattern, `unique: true`, and partial filter. This guide is documentation only; no production preflight, index creation, record changes, or credentials access is performed by application code.
