# Event RSVP Unique Index Rollout

The RSVP model disables automatic index creation. The unique event/student index is required to guarantee one response per student/event under concurrent requests.

## 1. Read-only duplicate preflight

Run against the intended school database using an authorized MongoDB operator account:

```javascript
db.eventrsvps.aggregate([
  {
    $group: {
      _id: { event_id: "$event_id", student_id: "$student_id" },
      rsvp_ids: { $push: "$rsvp_id" },
      count: { $sum: 1 }
    }
  },
  { $match: { count: { $gt: 1 } } }
]);
```

Do not proceed while duplicate event/student pairs remain unresolved. Review the responses with the school and preserve the latest valid RSVP. Do not automatically delete records.

## 2. Explicit index creation

After preflight returns no unresolved duplicates and the school operator approves the change:

```javascript
db.eventrsvps.createIndex(
  { event_id: 1, student_id: 1 },
  { unique: true, name: "uniq_event_student_rsvp" }
);
```

## 3. Verification

```javascript
db.eventrsvps.getIndexes().filter(
  index => index.name === "uniq_event_student_rsvp"
);
```

Confirm the key pattern and `unique: true`. The integration suite explicitly creates the index only in its isolated local test database. No production preflight or index creation is run by application code.
