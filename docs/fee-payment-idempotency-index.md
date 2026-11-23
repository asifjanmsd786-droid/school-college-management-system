# Fee payment idempotency index rollout

The parent fee-submission endpoint accepts an optional `idempotency_key`. The student portal generates one key per submission and sends it with the request. Replays of the same key by the same parent for the same voucher, student, and amount return the existing payment record instead of inserting another ledger entry.

## Production safety

This change does not run a production migration or modify existing payment records. Before enabling the new code in a production environment, create the unique sparse index during an approved maintenance window.

## Read-only preflight

Run against the intended database first:

```javascript
db.feepayments.aggregate([
  { $match: { idempotency_key: { $type: "string", $ne: "" } } },
  { $group: { _id: "$idempotency_key", count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } },
  { $limit: 50 }
])
```

The preflight must return no duplicate keys. If it returns any rows, stop and investigate; do not delete or rewrite payment records automatically.

## Explicit index creation

After the preflight is reviewed and approved:

```javascript
db.feepayments.createIndex(
  { idempotency_key: 1 },
  {
    unique: true,
    sparse: true,
    name: "fee_payment_idempotency_key_unique"
  }
)
```

The sparse index preserves compatibility with historical payment documents that do not contain `idempotency_key`.

## Verification

Confirm the index exists:

```javascript
db.feepayments.getIndexes().filter(
  index => index.name === "fee_payment_idempotency_key_unique"
)
```

Then run the isolated MongoDB integration test for repeated submissions with the same key. Do not test this by creating payment records in production.
