# Live QR attendance token index rollout

The QR attendance issuer now depends on a partial unique index that allows at most one unused token per student:

```js
{ student_id: 1 }
```

with `unique: true` and `partialFilterExpression: { is_used: false }`. The token schema stores `is_used: false` at issuance and changes it to `true` in the same transaction that consumes the QR token and records attendance.

This database constraint closes the race where two simultaneous QR-generation requests could both delete the previous token and then each insert a different valid token. The API returns HTTP 409 for the losing concurrent request; the client can refresh and request a new QR.

## Read-only preflight

Before creating the index on any database that may already contain QR tokens, run:

```js
db.qrattendancetokens.aggregate([
  { $match: { used_at: { $exists: false } } },
  {
    $group: {
      _id: "$student_id",
      count: { $sum: 1 },
      token_ids: { $push: "$_id" }
    }
  },
  { $match: { count: { $gt: 1 } } }
]);
```

If duplicates are returned, do not automatically delete tokens or build the index. Have an authorized operator review the affected student IDs and allow the outstanding tokens to expire or revoke them through an approved process, then repeat the read-only preflight. After that, backfill the new boolean field for legacy records: set `is_used: true` where `used_at` exists, and `is_used: false` where `used_at` does not exist. Verify the backfill counts before creating the index.

## Explicit index creation

Only after the preflight returns no duplicate groups, an authorized database operator may run:

```js
db.qrattendancetokens.createIndex(
  { student_id: 1 },
  {
    unique: true,
    partialFilterExpression: { is_used: false },
    name: "student_id_1_unused_qr_unique"
  }
);
```

Verify with `db.qrattendancetokens.getIndexes()`. Do not run this migration automatically from application requests or against production without the school's explicit deployment approval.

CI creates and tests this index only in its isolated local MongoDB integration database. No production database or existing records were accessed or changed by this repository change.
