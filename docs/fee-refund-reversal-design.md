# Fee refund and reversal workflow — design gate

Status: design only. No refund endpoint, schema migration, production operation, or payment mutation is included in this change.

## Existing behavior verified at the current PR head

- `FeePayment` already declares the lifecycle value `Refunded`, but there is no admin refund route in `server/routes.ts`.
- A successful approval atomically updates the fee voucher and the payment document in a MongoDB transaction. The approved amount is appended to `Fee.payment_history`.
- The voucher stores aggregate `total_amount`, `paid_amount`, `pending_amount`, and `status`; current payment-history entries require a positive amount and a receipt number.
- The payment document stores the original amount, receipt number, payment reference, and verification metadata. The existing DTO does not expose refund-specific metadata.
- Approval and rejection already use compare-and-set state transitions; post-commit notification, SMS, and audit side effects are isolated and reported as warnings.

## Required business rules before implementation

1. Only a payment with `status: Paid` and `verification_status: Verified` is eligible.
2. Refund amount must be finite, greater than zero, and no greater than the payment's remaining refundable amount.
3. Support partial refunds. A payment becomes `Refunded` only when cumulative confirmed refunds equal its original amount (within the same currency precision policy); otherwise it needs an explicit partial-refund lifecycle state or a derived DTO status. Do not label a partially refunded payment fully refunded.
4. A refund request must carry a client/admin idempotency key and a unique immutable refund reference. Replaying the same key returns the same refund result; a different key cannot refund the same remaining amount twice.
5. Concurrent refund attempts must be serialized with a compare-and-set lock or transactionally guarded update. The payment's remaining refundable amount must be recalculated inside the transaction, not trusted from a pre-transaction read.
6. Voucher `paid_amount` decreases by the confirmed refund amount and `pending_amount` increases by exactly that amount. Recompute voucher status from the resulting balances. Reject any operation that would make either balance negative, make pending exceed total, or violate `paid + pending = total` (tolerance 0.01).
7. Refund records must be append-only. Never delete or rewrite the original payment or receipt history to make a refund appear as if the payment never happened.
8. Record who authorized the refund, when, why, amount, original payment ID/reference/receipt, refund reference, idempotency key, and external bank/cash disbursement reference. Require a non-empty reason with a bounded length.
9. The MongoDB transaction must include the refund record, payment refund totals/status, and fee-voucher balance update. A failed write must roll all three back.
10. Notifications, SMS, and audit delivery occur only after commit and in independent guarded blocks; their failures must be returned as explicit warnings and must not turn a committed refund into a misleading HTTP 500.
11. A refund is an accounting reversal, not proof that money was actually returned externally. The workflow must distinguish an authorized/recorded refund from a completed bank/cash disbursement and capture its external reference. Do not automatically call a payment provider: current online settlement is disabled and manual payment methods are used.

## Data-model decision required

Do not encode refunds as negative entries in the existing `Fee.payment_history`: its schema requires a positive amount and represents issued payment receipts. Do not remove the original entry either. Prefer a dedicated append-only `FeeRefund` collection with a unique refund reference and unique scoped idempotency key, linked to the original `FeePayment` and voucher. Add a refund summary to the payment DTO and a separate refund-history view. Decide whether partial refund status is persisted or derived before changing the existing lifecycle enum.

Before creating the collection/indexes, provide a read-only preflight for any legacy refund-like notes or records and document the operator-approved rollout. No production index creation or migration is part of this design.

## Required regression matrix

- Reject missing/invalid reason, zero, negative, NaN, infinity, and over-refund amounts without writes.
- Reject refund of Pending Verification, Processing, Rejected, Failed, Initiated, or already fully Refunded payments.
- Permit one partial refund; verify payment remains partially refundable and voucher balances reconcile.
- Permit a second partial refund only up to the remaining amount; exact final refund changes lifecycle to fully Refunded.
- Reject duplicate idempotency-key replay without creating another refund or changing balances twice; return the original result.
- Race two refund requests against one payment; at most one may consume a given remaining balance.
- Inject failures after each transactional write and assert refund record, payment status/totals, and voucher balances all roll back.
- Verify the voucher invariant before and after settlement; reject corrupt balances with 409 and no mutation.
- Verify immutable original receipt/payment history remains present and refund is separately visible.
- Verify audit/notification/SMS failures are isolated after commit and produce warnings, not a false settlement failure.
- Verify authorization is restricted to `super_admin` and `admin`, and every refund is scoped to the payment's exact voucher/student.
- Verify disbursement status/reference is explicit and cannot be inferred merely from the refund record's creation.

## Initial model foundation — 2026-12-02

- Added `server/models/FeeRefund.ts` as a separate refund ledger model and exported it from `server/models/index.ts`.
- Refund request identity, original payment/receipt references, amount, reason, and requester metadata are immutable at the Mongoose schema level. Disbursement status and its external evidence remain separately updateable.
- Added unique refund-reference and per-payment idempotency indexes, plus payment/voucher history indexes. Index creation is not run against production; the indexes are declared for controlled rollout and isolated test use.
- Amount validation requires a finite positive PKR amount with at most two decimal places. A completed disbursement requires method, external reference, and timestamp.
- Added `server/feeRefundModel.test.ts` and included it in the unit test command. Tests cover validation, immutability declarations, index declarations, and the distinction between a pending refund record and completed disbursement.
- Commit: `562ca7e340d8af0ff4dff42c595c2325cec0a445` (model, export, tests, test script).
- No refund route, payment/voucher mutation, or production index operation has been introduced.

## Implementation gate

The schema foundation does not settle the accounting behavior or expose an endpoint. Before route implementation, choose and test the partial-refund lifecycle representation, transactionally derive the cumulative refunded amount from the refund ledger, and define how the voucher/payment summaries are updated without changing the original receipt. Add real-MongoDB concurrency, idempotency, rollback, and voucher-invariant integration tests before exposing the route. Keep the PR Draft until exact-head CI passes all stages and portal/admin acceptance is performed.
