# Fee refund and reversal workflow — design gate

Status: implemented on the Draft integration branch; exact-head CI and manual portal acceptance are still pending. No external transfer integration, production operation, or production payment mutation is included.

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


## Detailed transaction and reporting audit — 2026-12-02

The payment approval route and current models were reviewed before refund-route work. The following constraints are confirmed in the current branch:

- Admin approval first claims a payment with a compare-and-set transition from `Pending Verification` to `Processing`. It then opens a MongoDB transaction that updates the fee voucher and finalizes the payment together. The transaction checks finite/non-negative voucher balances, the `paid_amount + pending_amount = total_amount` invariant, and the current pending amount before applying the payment.
- Approval appends a positive receipt entry to `Fee.payment_history`; that history must remain untouched by a refund. The standalone `FeePayment` record is the source for payment status and original payment amount.
- `FeePayment.status` currently includes `Refunded`, but not `Partially Refunded`. `Fee.status` supports `Paid`, `Unpaid`, `Partial`, and `Overdue`. A refund must not introduce an invalid voucher status.
- The admin payment analytics currently sums the full `amount` for records whose status is `Paid`. Simply adding a partial-refund status would cause that payment to disappear from gross collection totals; keeping it as `Paid` would overstate net collections. Analytics must be changed to calculate net collected amounts from confirmed/approved refunds, and the API should expose gross, refunded, and net totals distinctly.
- Parent payment history currently returns payment DTOs from `FeePayment` only. Refund history and the remaining refundable balance need an explicit, access-controlled representation; never expose another student's refund records.
- The current refund model has a disbursement state but no separate refund approval/request state. A record in `Pending` disbursement must not be mistaken for an approved refund or for money already returned.

### Proposed lifecycle and accounting contract (must be implemented and tested together)

1. Separate refund authorization from cash/bank disbursement:
   - `approval_status`: `Pending`, `Approved`, or `Rejected`.
   - `disbursement_status`: `Not Ready`, `Pending`, `Completed`, or `Failed` (exact enum can be finalized with the UI).
   - A rejected or pending request does not change payment or voucher balances.
   - Only an approved refund is included in the approved-refund total and accounting reversal. Disbursement completion is a separate evidence-backed event.
2. Calculate `approved_refund_total` from the append-only refund ledger inside the transaction. Calculate `remaining_refundable = original_payment_amount - approved_refund_total`. Reject an amount above the remaining refundable balance. Never trust a client-supplied balance.
3. On approval, in one transaction: append/finalize the refund ledger entry; update the payment's refund summary/status using a guarded compare-and-set; and decrement voucher `paid_amount` while incrementing `pending_amount` by the same amount. Require all values to be finite, non-negative, within currency precision, and preserve `paid + pending = total` within 0.01. Recompute voucher status as `Paid` when pending is zero, `Partial` when paid is positive but pending remains, otherwise `Unpaid` (preserve `Overdue` only when its due-date policy says it remains overdue).
4. Persist or derive a partial-refund state explicitly. If persisted, add `Partially Refunded` to the payment lifecycle and ensure all payment filters, status counters, DTOs, admin screens, and parent history handle it. A fully refunded payment is `Refunded` only when approved refunds equal the original amount; a pending disbursement does not change this accounting definition.
5. Make refund idempotency scoped to the payment and requester, and serialize concurrent approval attempts. Unique indexes alone prevent duplicate keys but do not prevent two different keys from concurrently exceeding the remaining refundable amount.
6. On disbursement completion, require method, external reference, and timestamp. A failed disbursement must remain visible as a liability requiring retry or explicit cancellation/reversal; do not silently restore voucher balances or erase the approved refund. Any cancellation must be a separate audited, transactionally guarded event.
7. Update admin collection analytics to expose gross receipts, approved refunds, and net collections separately. Parent/student history must show original receipt and separate refund entries, scoped to currently linked student IDs. Audit and notification side effects occur after commit in independent guarded blocks.

### Additional implementation blockers / tests

- Decide whether refund approval is a direct admin action or a two-step request-then-approval flow; the current model's requester fields alone do not enforce separation of duties.
- Verify the refunding administrator is authorized for the exact payment/voucher and that payment belongs to the same student and fee voucher.
- Test two distinct idempotency keys racing to refund the same remaining balance, not only duplicate-key insertion.
- Test a partial refund followed by a second partial refund and an exact final refund; verify payment status, voucher status, analytics net totals, and preserved original receipt history after every step.
- Test that Pending/Rejected refund requests do not change balances; Approved refunds do; failed disbursement remains an outstanding obligation; and any approved-refund cancellation has its own compensating ledger event.
- Test rollback after each write in the transaction and confirm no partial refund, payment summary, or voucher balance survives.
- Test parent/student refund-history authorization after unlinking a child, including stale JWTs.
- No refund API or payment/voucher mutation should be added until these rules and regression tests are implemented together.


## Refund approval-state model foundation — 2026-12-02

- Added an explicit `approval_status` lifecycle: `Pending`, `Approved`, or `Rejected`. A refund request is created as `Pending`; a decision records reviewer ID, name, authorized role, and timestamp. Rejection requires a bounded reason.
- Disbursement now has a distinct initial `Not Ready` state. Moving to `Pending`, `Completed`, or `Failed` requires an approved refund at document-validation time. A completed disbursement still requires method, external reference, and timestamp.
- Added model unit tests for pending decision metadata, missing approval evidence, rejected requests without reasons, premature disbursement, and approved evidence-backed completion.
- Extended the isolated real-MongoDB integration test to verify newly created refund requests remain Pending approval / Not Ready for disbursement and that reviewer metadata is persisted separately from disbursement evidence.
- These are schema and test foundations only. No endpoint, payment/voucher mutation, migration, production index creation, or deployment was added.
- Important implementation constraint: Mongoose document validation hooks do not automatically protect every query update path. Any future approval/disbursement API must use guarded atomic updates and explicit state predicates inside the transaction, rather than relying only on schema validation.


## Query-update lifecycle validation hardening — 2026-12-02

- Identified a schema-level gap: Mongoose document `pre('validate')` hooks do not run for `findByIdAndUpdate` / `findOneAndUpdate` query writes. A caller could otherwise try to mark a still-pending refund as disbursed while bypassing the document lifecycle hook.
- Added `findOneAndUpdate` query middleware that loads the current record (using the query session when supplied), applies supported `$set` / `$unset` changes to a candidate, and validates the resulting document before the write. Unsupported update operators and update pipelines are rejected.
- Added isolated real-MongoDB coverage proving a pending refund cannot be moved directly to Completed and remains unchanged, and that an approval update without reviewer evidence is rejected.
- This validation hook is a defense-in-depth guard, not a substitute for compare-and-set state predicates in future API handlers. It does not implement payment/voucher accounting or refund approval endpoints.
- No production database/index operation, migration, deployment, secret/environment access, or paid-plan change was performed.


## Refund concurrency and transaction rollback regression coverage — 2026-12-02

- Added a real-MongoDB compare-and-set race test: two reviewers concurrently attempt the same Pending → Approved transition using `{ _id, approval_status: 'Pending' }`; exactly one update must win and the persisted reviewer evidence must belong to that winner.
- Added a transaction rollback test using PID-scoped integration database fixtures for a verified Paid payment and a fully paid voucher. It stages a refund ledger insert, a payment status update, and a voucher balance update in one MongoDB transaction, verifies both accounting writes matched, aborts, then asserts all three records remain unchanged and the original positive receipt history remains intact.
- These are transaction/concurrency contract tests, not a production refund implementation. They do not yet prove partial-refund aggregation, concurrent different-key over-refund prevention, or API-level authorization.
- Future approval endpoint must perform all balance calculations and writes inside one transaction, lock/serialize on the payment or voucher using a conditional write, derive prior approved refund totals, and use compare-and-set predicates. A unique idempotency index alone is not sufficient.
- No production DB, deployment, secrets, or environment values were accessed or changed.


## Atomic refund-capacity reservation — 2026-12-02

- Added `refunded_amount` to FeePayment as a cumulative monetary counter (default 0; finite, non-negative, max two decimals). Existing documents without the field are treated as zero by the atomic reservation predicate.
- Added `server/refundAccounting.ts` with `reserveRefundCapacity(paymentId, amount, session)`. It performs a single conditional `findOneAndUpdate` that increments `refunded_amount` only when the payment is Paid + Verified and `current refunded_amount + requested amount <= original payment amount`. It must be called inside the same transaction as the refund ledger insert and voucher balance update.
- This single-document conditional write serializes competing refund reservations on the payment record; separate idempotency keys cannot both reserve the same remaining amount. The helper returns null when payment eligibility/capacity does not match and rejects invalid/non-cent amounts.
- Added a real-MongoDB integration race test: two independent transactions each attempt 700 PKR against a 1000 PKR payment; exactly one should reserve, the remaining 300 PKR should then succeed, and an extra 0.01 PKR should fail. The test also verifies the reservation does not itself change payment lifecycle status.
- This is an accounting primitive, not an endpoint. Future API must create the FeeRefund ledger row, reserve payment capacity, and update voucher balances in one transaction; on any failure the transaction must abort. Partial-refund status/analytics and existing-data reconciliation remain separate work. Do not expose the counter to parent DTOs until a reviewed refund-history representation is designed.
- No production data or migration was run; no deployment or secrets were accessed.


## Admin disbursement confirmation (implemented on the Draft branch)

- `POST /admin/refunds/:id/disburse` records an administrator-confirmed external return only; it does not initiate a cash, bank, or mobile-wallet transfer.
- Only an Approved refund may be completed. A supported method and an external transaction/receipt reference are required.
- The requester and the approving reviewer are both barred from recording the disbursement (separation of duties).
- A compare-and-set allows only Not Ready/Pending/Failed to transition to Completed. A completed record cannot be completed again.
- Completed records require the disbursing administrator's ID, name, role, and server timestamp. The admin list and portal UI show the method, reference, timestamp, and disbursing administrator.
- An administrator must verify the actual funds have already been returned before using the confirmation action. No gateway/bank API is connected by this workflow.
- Exact-head CI and live preview/manual acceptance must pass before this work is considered ready. Do not merge or deploy solely because the implementation exists.


## Concurrency verification coverage

- Added a real MongoDB integration test that races two independent administrator disbursement confirmations against the same Approved refund. The compare-and-set filter must allow exactly one Completed transition and retain only the winning external reference and actor.
- Refund panel data loading now remains stable while switching local approval-status filters; changing a filter no longer re-fetches the same all-status list.
- These are code/test additions only. The integration test still needs to execute on GitHub Actions before the race behavior is considered verified.


## Completed-ledger immutability

- The FeeRefund model's atomic update middleware now rejects every query-based update after a refund reaches `Completed`. This prevents later edits to the recorded payment reference, method, status, actor, timestamp, or other refund fields from rewriting the audit trail.
- A real MongoDB integration test attempts to change a completed refund back to Failed and replace its external reference; the test asserts the write is rejected and the original completion evidence remains unchanged.
- The test is committed as coverage but remains unverified until the exact-head GitHub Actions integration suite runs successfully.
