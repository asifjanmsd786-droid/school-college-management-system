import test from 'node:test';
import assert from 'node:assert/strict';
import { FeeRefundModel } from './models/FeeRefund.ts';

const validRefund = {
  refund_reference: 'REF-TEST-0001',
  idempotency_key: 'admin-1-request-1',
  payment_id: 'payment-object-id',
  payment_reference: 'PAY-TEST-0001',
  original_receipt_no: 'REC-TEST-0001',
  fee_id: 'VCH-TEST-0001',
  student_id: 'STU-TEST-0001',
  refund_amount: 250.5,
  currency: 'PKR',
  reason: 'Duplicate fee collection',
  requested_by_id: 'ADMIN-TEST-0001',
  requested_by_name: 'Integration Admin',
  requested_by_role: 'admin',
};

test('fee refund model accepts a valid pending refund without claiming disbursement', async () => {
  const refund = new FeeRefundModel(validRefund);
  await assert.doesNotReject(refund.validate());
  assert.equal(refund.disbursement_status, 'Not Ready');
  const prematureDisbursement = new FeeRefundModel({ ...validRefund, disbursement_status: 'Pending' });
  await assert.rejects(prematureDisbursement.validate());
  assert.equal(refund.disbursement_reference, undefined);
});

test('fee refund model rejects non-positive, non-finite, and over-precision amounts', async () => {
  for (const refund_amount of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 12.345]) {
    const refund = new FeeRefundModel({ ...validRefund, refund_amount });
    await assert.rejects(refund.validate());
  }
});

test('fee refund model requires a bounded reason and an authorized administrator role', async () => {
  await assert.rejects(new FeeRefundModel({ ...validRefund, reason: '  ' }).validate());
  await assert.rejects(new FeeRefundModel({ ...validRefund, reason: 'x'.repeat(1001) }).validate());
  await assert.rejects(new FeeRefundModel({ ...validRefund, requested_by_role: 'parent' }).validate());
});

test('refund approval requires reviewer metadata and rejection requires a reason', async () => {
  const pending = new FeeRefundModel(validRefund);
  await assert.doesNotReject(pending.validate());
  assert.equal(pending.approval_status, 'Pending');

  const incompleteApproval = new FeeRefundModel({ ...validRefund, approval_status: 'Approved' });
  await assert.rejects(incompleteApproval.validate());

  const approved = {
    approval_status: 'Approved',
    reviewed_by_id: 'ADMIN-REVIEWER-0001',
    reviewed_by_name: 'Review Admin',
    reviewed_by_role: 'admin',
    reviewed_at: new Date('2026-12-02T09:00:00.000Z'),
  };
  const rejectedWithoutReason = new FeeRefundModel({ ...validRefund, ...approved, approval_status: 'Rejected' });
  await assert.rejects(rejectedWithoutReason.validate());

  const rejected = new FeeRefundModel({ ...validRefund, ...approved, approval_status: 'Rejected', rejection_reason: 'Insufficient supporting evidence' });
  await assert.doesNotReject(rejected.validate());
});

test('completed refund disbursement requires prior approval, method, external reference, and timestamp', async () => {
  const incomplete = new FeeRefundModel({ ...validRefund, disbursement_status: 'Completed' });
  await assert.rejects(incomplete.validate());

  const complete = new FeeRefundModel({
    ...validRefund,
    approval_status: 'Approved',
    reviewed_by_id: 'ADMIN-REVIEWER-0001',
    reviewed_by_name: 'Review Admin',
    reviewed_by_role: 'admin',
    reviewed_at: new Date('2026-12-02T09:00:00.000Z'),
    disbursement_status: 'Completed',
    disbursement_method: 'Bank Transfer',
    disbursement_reference: 'BANK-RETURN-REF-001',
    disbursed_at: new Date('2026-12-02T10:00:00.000Z'),
  });
  await assert.doesNotReject(complete.validate());
});

test('fee refund request identity and amount fields are immutable while disbursement can progress', () => {
  const refund = new FeeRefundModel(validRefund);
  const indexes = FeeRefundModel.schema.indexes();
  const indexNames = indexes.map(([, options]) => options.name);

  assert.equal(FeeRefundModel.schema.path('refund_amount')?.options.immutable, true);
  assert.equal(FeeRefundModel.schema.path('payment_id')?.options.immutable, true);
  assert.equal(FeeRefundModel.schema.path('reason')?.options.immutable, true);
  assert.equal(FeeRefundModel.schema.path('approval_status')?.options.immutable, undefined);
  assert.equal(FeeRefundModel.schema.path('reviewed_by_id')?.options.immutable, undefined);
  assert.equal(FeeRefundModel.schema.path('disbursement_status')?.options.immutable, undefined);
  assert.ok(indexNames.includes('fee_refund_reference_unique'));
  assert.ok(indexNames.includes('fee_refund_payment_idempotency_unique'));
  assert.ok(indexNames.includes('fee_refund_payment_history'));
  assert.ok(indexNames.includes('fee_refund_voucher_history'));
  assert.equal(refund.payment_id, validRefund.payment_id);
});
