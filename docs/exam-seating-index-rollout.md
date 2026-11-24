# Exam Seating Plan Index Rollout

This feature relies on MongoDB unique indexes to prevent concurrent seating allocations from assigning the same room or student twice. Do not enable the feature in production until the indexes below are reviewed and created during an approved maintenance window.

No production database migration is run automatically by this feature.

## Preflight checks

Run these read-only checks against the intended database first:

```javascript
db.examseatingplans.aggregate([
  { $group: { _id: { exam_id: "$exam_id", class_name: "$class_name", section: "$section" }, count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
])

db.examseatingplans.aggregate([
  { $group: { _id: { exam_date: "$exam_date", session: "$session", room_key: "$room_key" }, count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
])

db.examseatingplans.aggregate([
  { $unwind: "$seats" },
  { $group: { _id: { exam_date: "$exam_date", session: "$session", student_id: "$seats.student_id" }, count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
])

db.examseatingplans.find({ $or: [{ room_key: { $exists: false } }, { room_key: "" }] })
```

Resolve every duplicate and missing `room_key` before creating the unique indexes. The application stores `room_key` as NFKC-normalized, whitespace-collapsed, lowercase room text. Backfill existing rows with the same normalization in an approved script rather than relying on a simple lowercase-only update.

## Index creation

After the preflight results are reviewed and the data is clean, create:

```javascript
db.examseatingplans.createIndex({ plan_id: 1 }, { unique: true, name: "plan_id_1" })
db.examseatingplans.createIndex(
  { exam_id: 1, class_name: 1, section: 1 },
  { unique: true, name: "exam_id_1_class_name_1_section_1" }
)
db.examseatingplans.createIndex(
  { exam_date: 1, session: 1, room_key: 1 },
  { unique: true, name: "uniq_exam_room_session" }
)
db.examseatingplans.createIndex(
  { exam_date: 1, session: 1, "seats.student_id": 1 },
  { unique: true, name: "exam_date_1_session_1_seats.student_id_1" }
)
```

## Verification

Confirm all four indexes exist and are unique:

```javascript
db.examseatingplans.getIndexes()
```

Then run the isolated MongoDB integration suite and verify the seating planner's room, class/section, and student conflict checks before enabling the admin navigation entry in production.
