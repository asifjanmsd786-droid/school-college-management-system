import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { FeeRefundModel } from './models/FeeRefund.ts';

const BASE_TEST_DATABASE_NAME = 'school_management_integration_test';
const TEST_DATABASE_NAME = `school_mgmt_it_fee_refund_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';

const validRefund = (overrides: Record<string, unknown> = {}) => ({
  refund_reference: 'REF-INTEGRATION-0001',
  idempotency_key: 'admin-request-0000001',
  payment_id: 'PAYMENT-INTEGRATION-0001',
  payment_reference: 'PAY-INTEGRATION-0001',
  original_receipt_no: 'REC-INTEGRATION-0001',
  fee_id: 'VCH-INTEGRATION-0001',
  student_id: 'STU-INTEGRATION-0001',
  refund_amount: 250.5,
  currency: 'PKR',
  reason: 'Duplicate fee collection',
  requested_by_id: 'ADMIN-INTEGRATION-0001',
  requested_by_name: 'Integration Admin',
  requested_by_role: 'admin',
  ...overrides,
});

before(async () => {
  if (!mongoUri) throw new Error('MONGODB_TEST_URI is required for fee refund integration tests.');
  const parsed = new URL(mongoUri);
  const databaseName = parsed.pathname.replace(/^\\//, '');
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || databaseName !== BASE_TEST_DATABASE_NAME) {
    throw new Error(`Fee refund integration tests may only use localhost database "${BASE_TEST_DATABASE_NAME}". Refusing any other database.`);
  }
  parsed.pathname = '/' + TEST_DATABASE_NAME;
  await mongoose.connect(parsed.toString());
  await FeeRefundModel.createIndexes();
});

after(async () => {
  if (mongoose.connection.readyState === 1) {
    // Drop only this PID-scoped fee-refund integration-test database.
    await mongoose.connection.db!.dropDatabase();
    await mongoose.disconnect();
  }
});

test('real MongoDB enforces unique refund references', async () => {
  await FeeRefundModel.create(validRefund());
  await assert.rejects(
    FeeRefundModel.create(validRefund({
      refund_reference: 'REF-INTEGRATION-0001',
      idempotency_key: 'admin-request-0000002',
      payment_id: 'PAYMENT-INTEGRATION-0002',
    })),
    (error: any) => error?.code === 11000
  );
});

test('real MongoDB enforces idempotency per payment but allows same key for another payment', async () => {
  await FeeRefundModel.create(validRefund());
  await assert.rejects(
    FeeRefundModel.create(validRefund({
      refund_reference: 'REF-INTEGRATION-0002',
    })),
    (error: any) => error?.code === 11000
  );

  const otherPayment = await FeeRefundModel.create(validRefund({
    refund_reference: 'REF-INTEGRATION-0003',
    payment_id: 'PAYMENT-INTEGRATION-0002',
  }));
  assert.equal(otherPayment.payment_id, 'PAYMENT-INTEGRATION-0002');
});

test('refund ledger retains original request details after disbursement status update', async () => {
  const refund = await FeeRefundModel.create(validRefund());
  const updated = await FeeRefundModel.findByIdAndUpdate(
    refund._id,
    {
      $set: {
        approval_status: 'Approved',
        reviewed_by_id: 'ADMIN-REVIEWER-0001',
        reviewed_by_name: 'Review Admin',
        reviewed_by_role: 'admin',
        reviewed_at: new Date('2026-12-02T09:00:00.000Z'),
        disbursement_status: 'Completed',
        disbursement_method: 'Bank Transfer',
        disbursement_reference: 'BANK-RETURN-0001',
        disbursed_at: new Date('2026-12-02T10:00:00.000Z'),
      },
    },
    { new: true, runValidators: true }
  );

  assert.equal(updated?.approval_status, 'Approved');
  assert.equal(updated?.reviewed_by_id, 'ADMIN-REVIEWER-0001');
  assert.equal(updated?.disbursement_status, 'Completed');
  assert.equal(updated?.refund_amount, 250.5);
  assert.equal(updated?.payment_id, 'PAYMENT-INTEGRATION-0001');
  assert.equal(updated?.reason, 'Duplicate fee collection');
});


test('real MongoDB stores a new refund request as pending approval and pending disbursement', async () => {
  const refund = await FeeRefundModel.create(validRefund({
    refund_reference: 'REF-INTEGRATION-PENDING-0001',
    idempotency_key: 'admin-request-pending-0001',
    payment_id: 'PAYMENT-INTEGRATION-PENDING-0001',
  }));

  assert.equal(refund.approval_status, 'Pending');
  assert.equal(refund.disbursement_status, 'Not Ready');
  assert.equal(refund.reviewed_by_id, undefined);
  assert.equal(refund.disbursement_reference, undefined);
});


test('query updates cannot bypass refund approval and disbursement validation', async () => {
  const refund = await FeeRefundModel.create(validRefund({
    refund_reference: 'REF-INTEGRATION-GUARD-0001',
    idempotency_key: 'admin-request-guard-0001',
    payment_id: 'PAYMENT-INTEGRATION-GUARD-0001',
  }));

  await assert.rejects(
    FeeRefundModel.findByIdAndUpdate(
      refund._id,
      {
        $set: {
          disbursement_status: 'Completed',
          disbursement_method: 'Bank Transfer',
          disbursement_reference: 'BANK-RETURN-BLOCKED-0001',
          disbursed_at: new Date('2026-12-02T10:00:00.000Z'),
        },
      },
      { new: true, runValidators: true }
    ),
    /Disbursement cannot begin until the refund is approved/
  );

  const unchanged = await FeeRefundModel.findById(refund._id).lean();
  assert.equal(unchanged?.approval_status, 'Pending');
  assert.equal(unchanged?.disbursement_status, 'Not Ready');
  assert.equal(unchanged?.disbursement_reference, undefined);

  await assert.rejects(
    FeeRefundModel.findByIdAndUpdate(
      refund._id,
      { $set: { approval_status: 'Approved' } },
      { new: true, runValidators: true }
    ),
    /A refund decision requires the reviewer ID/
  );
});
