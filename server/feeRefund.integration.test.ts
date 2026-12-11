import test, { before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { FeeRefundModel } from './models/FeeRefund.ts';
import type { IFeeRefund } from './models/FeeRefund.ts';
import { FeePaymentModel } from './models/FeePayment.ts';
import { FeeModel } from './models/Fee.ts';
import { ParentModel } from './models/Parent.ts';
import { StudentModel } from './models/Student.ts';
import { UserModel } from './models/User.ts';
import { getCurrentLinkedStudentIdsForParent } from './refundHistoryAccess.ts';
import { reserveRefundCapacity, approveRefundInTransaction } from './refundAccounting.ts';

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
  const databaseName = parsed.pathname.replace(/^\//, '');
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || databaseName !== BASE_TEST_DATABASE_NAME) {
    throw new Error(`Fee refund integration tests may only use localhost database "${BASE_TEST_DATABASE_NAME}". Refusing any other database.`);
  }
  parsed.pathname = '/' + TEST_DATABASE_NAME;
  await mongoose.connect(parsed.toString());
  await Promise.all([FeeRefundModel.createIndexes(), FeePaymentModel.createIndexes(), FeeModel.createIndexes(), ParentModel.createIndexes(), StudentModel.createIndexes()]);
});

beforeEach(async () => {
  await Promise.all([
    FeeRefundModel.collection.deleteMany({}),
    FeePaymentModel.deleteMany({}),
    FeeModel.deleteMany({}),
    ParentModel.deleteMany({}),
    StudentModel.deleteMany({}),
    UserModel.deleteMany({}),
  ]);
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
        disbursed_by_id: 'ADMIN-DISBURSE-0001',
        disbursed_by_name: 'Disbursement Admin',
        disbursed_by_role: 'admin',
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


test('completed refund disbursement requires an independent actor and external evidence', async () => {
  const refund = await FeeRefundModel.create(validRefund({
    refund_reference: 'REF-INTEGRATION-DISBURSE-GUARD-0001',
    idempotency_key: 'admin-request-disburse-guard-0001',
    payment_id: 'PAYMENT-INTEGRATION-DISBURSE-GUARD-0001',
    approval_status: 'Approved',
    reviewed_by_id: 'ADMIN-REVIEWER-DISBURSE-0001',
    reviewed_by_name: 'Approving Admin',
    reviewed_by_role: 'admin',
    reviewed_at: new Date('2026-12-02T09:00:00.000Z'),
  }));
  await assert.rejects(FeeRefundModel.findByIdAndUpdate(refund._id, { $set: {
    disbursement_status: 'Completed', disbursement_method: 'Bank Transfer',
    disbursement_reference: 'BANK-RETURN-GUARD-0001', disbursed_at: new Date(),
  } }, { new: true, runValidators: true }), /authorized disbursement actor/);
  const unchanged = await FeeRefundModel.findById(refund._id).lean();
  assert.equal(unchanged?.disbursement_status, 'Not Ready');
  assert.equal(unchanged?.disbursement_reference, undefined);
});

test('real MongoDB allows only one concurrent refund disbursement completion', async () => {
  const refund = await FeeRefundModel.create(validRefund({
    refund_reference: 'REF-INTEGRATION-DISBURSE-RACE-0001',
    idempotency_key: 'admin-request-disburse-race-0001',
    payment_id: 'PAYMENT-INTEGRATION-DISBURSE-RACE-0001',
    approval_status: 'Approved',
    reviewed_by_id: 'ADMIN-REVIEWER-RACE-0001',
    reviewed_by_name: 'Approving Admin',
    reviewed_by_role: 'admin',
    reviewed_at: new Date('2026-12-02T09:00:00.000Z'),
  }));
  const filter = {
    _id: refund._id,
    approval_status: 'Approved',
    disbursement_status: { $in: ['Not Ready', 'Pending', 'Failed'] },
    requested_by_id: { $ne: 'ADMIN-DISBURSE-RACE-A' },
    reviewed_by_id: { $ne: 'ADMIN-DISBURSE-RACE-A' },
  };
  const complete = (actorId: string, reference: string) => FeeRefundModel.findOneAndUpdate(
    { ...filter, requested_by_id: { $ne: actorId }, reviewed_by_id: { $ne: actorId } },
    { $set: {
      disbursement_status: 'Completed',
      disbursement_method: 'Bank Transfer',
      disbursement_reference: reference,
      disbursed_at: new Date(),
      disbursed_by_id: actorId,
      disbursed_by_name: 'Independent Disbursement Admin',
      disbursed_by_role: 'admin',
    } },
    { new: true, runValidators: true },
  );
  const outcomes = await Promise.all([
    complete('ADMIN-DISBURSE-RACE-A', 'BANK-RACE-RETURN-A'),
    complete('ADMIN-DISBURSE-RACE-B', 'BANK-RACE-RETURN-B'),
  ]);
  assert.equal(outcomes.filter(Boolean).length, 1);
  const stored = await FeeRefundModel.findById(refund._id).lean();
  assert.equal(stored?.disbursement_status, 'Completed');
  assert.ok(['BANK-RACE-RETURN-A', 'BANK-RACE-RETURN-B'].includes(stored?.disbursement_reference || ''));
  assert.ok(['ADMIN-DISBURSE-RACE-A', 'ADMIN-DISBURSE-RACE-B'].includes(stored?.disbursed_by_id || ''));
});

test('real MongoDB prevents edits to a completed refund disbursement ledger', async () => {
  const refund = await FeeRefundModel.create(validRefund({
    refund_reference: 'REF-INTEGRATION-DISBURSE-IMMUTABLE-0001',
    idempotency_key: 'admin-request-disburse-immutable-0001',
    payment_id: 'PAYMENT-INTEGRATION-DISBURSE-IMMUTABLE-0001',
    approval_status: 'Approved',
    reviewed_by_id: 'ADMIN-REVIEWER-IMMUTABLE-0001',
    reviewed_by_name: 'Approving Admin',
    reviewed_by_role: 'admin',
    reviewed_at: new Date('2026-12-02T09:00:00.000Z'),
    disbursement_status: 'Completed',
    disbursement_method: 'Bank Transfer',
    disbursement_reference: 'BANK-RETURN-IMMUTABLE-0001',
    disbursed_at: new Date('2026-12-02T10:00:00.000Z'),
    disbursed_by_id: 'ADMIN-DISBURSE-IMMUTABLE-0001',
    disbursed_by_name: 'Disbursement Admin',
    disbursed_by_role: 'admin',
  }));
  await assert.rejects(
    FeeRefundModel.findByIdAndUpdate(refund._id, { $set: {
      disbursement_status: 'Failed',
      disbursement_reference: 'REPLACED-REFERENCE-0001',
    } }, { new: true, runValidators: true }),
    /completed refund record is immutable/
  );
  const unchanged = await FeeRefundModel.findById(refund._id).lean();
  assert.equal(unchanged?.disbursement_status, 'Completed');
  assert.equal(unchanged?.disbursement_reference, 'BANK-RETURN-IMMUTABLE-0001');
  assert.equal(unchanged?.disbursed_by_id, 'ADMIN-DISBURSE-IMMUTABLE-0001');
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
  await assert.rejects(
    FeeRefundModel.findByIdAndUpdate(
      refund._id,
      { $inc: { refund_amount: 1 } },
      { new: true }
    ),
    /Fee refund updates may only use \$set and \$unset operators/
  );

  await assert.rejects(
    FeeRefundModel.findByIdAndUpdate(
      refund._id,
      [{ $set: { approval_status: 'Approved' } }],
      { new: true, updatePipeline: true }
    ),
    /Fee refund updates must use a supported update document/
  );

  const approved = await FeeRefundModel.findByIdAndUpdate(
    refund._id,
    {
      $set: {
        approval_status: 'Approved',
        reviewed_by_id: 'ADMIN-REVIEWER-GUARD-0001',
        reviewed_by_name: 'Guard Reviewer',
        reviewed_by_role: 'admin',
        reviewed_at: new Date('2026-12-02T12:00:00.000Z'),
      },
    },
    { new: true }
  );
  assert.equal(approved?.approval_status, 'Approved');

  await assert.rejects(
    FeeRefundModel.findByIdAndUpdate(
      refund._id,
      { $unset: { reviewed_by_id: 1 } },
      { new: true }
    ),
    /A refund decision requires the reviewer ID/
  );

  const approvedUnchanged = await FeeRefundModel.findById(refund._id).lean();
  assert.equal(approvedUnchanged?.approval_status, 'Approved');
  assert.equal(approvedUnchanged?.reviewed_by_id, 'ADMIN-REVIEWER-GUARD-0001');
});


test('concurrent refund approval compare-and-set allows exactly one reviewer decision', async () => {
  const refund = await FeeRefundModel.create(validRefund({
    refund_reference: 'REF-INTEGRATION-CAS-0001',
    idempotency_key: 'admin-request-cas-0001',
    payment_id: 'PAYMENT-INTEGRATION-CAS-0001',
  }));

  const decide = (reviewerId: string) => FeeRefundModel.findOneAndUpdate(
    { _id: refund._id, approval_status: 'Pending' },
    {
      $set: {
        approval_status: 'Approved',
        reviewed_by_id: reviewerId,
        reviewed_by_name: `Reviewer ${reviewerId}`,
        reviewed_by_role: 'admin',
        reviewed_at: new Date('2026-12-02T11:00:00.000Z'),
      },
    },
    { new: true, runValidators: true }
  );

  const decisions = await Promise.all([decide('REVIEWER-CAS-A'), decide('REVIEWER-CAS-B')]);
  assert.equal(decisions.filter(Boolean).length, 1, 'only one pending-to-approved compare-and-set may win');
  const stored = await FeeRefundModel.findById(refund._id).lean();
  assert.equal(stored?.approval_status, 'Approved');
  assert.ok(['REVIEWER-CAS-A', 'REVIEWER-CAS-B'].includes(stored?.reviewed_by_id || ''));
});

test('MongoDB transaction rollback leaves refund, payment and voucher unchanged', async () => {
  const paymentReference = 'PAY-INTEGRATION-ROLLBACK-0001';
  const voucherId = 'VCH-INTEGRATION-ROLLBACK-0001';
  const payment = await FeePaymentModel.create({
    fee_id: voucherId,
    student_id: 'STU-INTEGRATION-ROLLBACK-0001',
    payment_reference: paymentReference,
    receipt_no: 'REC-INTEGRATION-ROLLBACK-0001',
    date: '2026-12-02',
    amount: 1000,
    method: 'Cash',
    status: 'Paid',
    verification_status: 'Verified',
  });
  const voucher = await FeeModel.create({
    voucher_id: voucherId,
    student_id: 'STU-INTEGRATION-ROLLBACK-0001',
    student_name: 'Refund Rollback Student',
    class_name: 'Class 5',
    fee_month: 'December',
    year: 2026,
    total_amount: 1000,
    paid_amount: 1000,
    pending_amount: 0,
    due_date: '2026-12-31',
    status: 'Paid',
    payment_history: [{
      receipt_no: 'REC-INTEGRATION-ROLLBACK-0001',
      date: '2026-12-02',
      amount: 1000,
      method: 'Cash',
    }],
  });

  const session = await mongoose.startSession();
  try {
    await session.startTransaction();
    await FeeRefundModel.create([validRefund({
      refund_reference: 'REF-INTEGRATION-ROLLBACK-0001',
      idempotency_key: 'admin-request-rollback-0001',
      payment_id: String(payment._id),
      payment_reference: payment.payment_reference,
      original_receipt_no: payment.receipt_no,
      fee_id: voucher.voucher_id,
      student_id: payment.student_id,
      refund_amount: 250,
    })], { session });
    const paymentWrite = await FeePaymentModel.updateOne(
      { _id: payment._id, status: 'Paid', verification_status: 'Verified' },
      { $set: { status: 'Refunded' } },
      { session }
    );
    assert.equal(paymentWrite.modifiedCount, 1);
    const voucherWrite = await FeeModel.updateOne(
      { _id: voucher._id, paid_amount: 1000, pending_amount: 0 },
      { $set: { paid_amount: 750, pending_amount: 250, status: 'Partial' } },
      { session }
    );
    assert.equal(voucherWrite.modifiedCount, 1);

    await session.abortTransaction();
  } finally {
    await session.endSession();
  }

  assert.equal(await FeeRefundModel.countDocuments({ refund_reference: 'REF-INTEGRATION-ROLLBACK-0001' }), 0);
  const storedPayment = await FeePaymentModel.findById(payment._id).lean();
  const storedVoucher = await FeeModel.findById(voucher._id).lean();
  assert.equal(storedPayment?.status, 'Paid');
  assert.equal(storedVoucher?.paid_amount, 1000);
  assert.equal(storedVoucher?.pending_amount, 0);
  assert.equal(storedVoucher?.status, 'Paid');
  assert.equal(storedVoucher?.payment_history.length, 1);
});


test('concurrent transactional approvals cannot over-refund one payment or voucher', async () => {
  const payment = await FeePaymentModel.create({
    fee_id: 'VCH-INTEGRATION-APPROVAL-RACE-0001',
    student_id: 'STU-INTEGRATION-APPROVAL-RACE-0001',
    payment_reference: 'PAY-INTEGRATION-APPROVAL-RACE-0001',
    receipt_no: 'REC-INTEGRATION-APPROVAL-RACE-0001',
    date: '2026-12-02', amount: 1000, method: 'Cash',
    status: 'Paid', verification_status: 'Verified',
  });
  const voucher = await FeeModel.create({
    voucher_id: payment.fee_id, student_id: payment.student_id,
    student_name: 'Concurrent Refund Student', class_name: 'Class 8',
    fee_month: 'December', year: 2026, total_amount: 1000,
    paid_amount: 1000, pending_amount: 0, due_date: '2026-12-31',
    status: 'Paid', payment_history: [{
      receipt_no: payment.receipt_no, date: payment.date,
      amount: payment.amount, method: payment.method,
    }],
  });
  const refunds: IFeeRefund[] = await FeeRefundModel.create([
    validRefund({
      refund_reference: 'REF-INTEGRATION-APPROVAL-RACE-A',
      idempotency_key: 'approval-race-a', payment_id: String(payment._id),
      payment_reference: payment.payment_reference, original_receipt_no: payment.receipt_no,
      fee_id: voucher.voucher_id, student_id: payment.student_id, refund_amount: 700,
      requested_by_id: 'REQUESTER-APPROVAL-RACE-A',
    }),
    validRefund({
      refund_reference: 'REF-INTEGRATION-APPROVAL-RACE-B',
      idempotency_key: 'approval-race-b', payment_id: String(payment._id),
      payment_reference: payment.payment_reference, original_receipt_no: payment.receipt_no,
      fee_id: voucher.voucher_id, student_id: payment.student_id, refund_amount: 700,
      requested_by_id: 'REQUESTER-APPROVAL-RACE-B',
    }),
  ]);

  const approve = async (refundId: string, reviewerId: string) => {
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        await approveRefundInTransaction(refundId, {
          id: reviewerId, name: 'Independent Concurrent Reviewer', role: 'admin',
        }, session);
      });
      return true;
    } catch (error) {
      if (/exceeds the remaining refundable payment balance|no longer eligible/i.test(String((error as Error)?.message || error))) return false;
      throw error;
    } finally {
      await session.endSession();
    }
  };

  const outcomes = await Promise.all([
    approve(String(refunds[0]._id), 'APPROVER-APPROVAL-RACE-A'),
    approve(String(refunds[1]._id), 'APPROVER-APPROVAL-RACE-B'),
  ]);
  assert.equal(outcomes.filter(Boolean).length, 1, 'only one 700 PKR approval can fit into the 1000 PKR payment');

  const storedPayment = await FeePaymentModel.findById(payment._id).lean();
  const storedVoucher = await FeeModel.findById(voucher._id).lean();
  const storedRefunds = await FeeRefundModel.find({ _id: { $in: refunds.map(refund => refund._id) } }).lean();
  assert.equal(storedPayment?.refunded_amount, 700);
  assert.equal(storedPayment?.status, 'Paid');
  assert.equal(storedVoucher?.paid_amount, 300);
  assert.equal(storedVoucher?.pending_amount, 700);
  assert.equal(storedVoucher?.paid_amount + storedVoucher?.pending_amount, storedVoucher?.total_amount);
  assert.equal(storedRefunds.filter(refund => refund.approval_status === 'Approved').length, 1);
  assert.equal(storedRefunds.filter(refund => refund.approval_status === 'Pending').length, 1);
});


test('concurrent refund approval and rejection allow exactly one terminal decision with consistent accounting', async () => {
  const payment = await FeePaymentModel.create({
    fee_id: 'VCH-INTEGRATION-APPROVE-REJECT-RACE-0001',
    student_id: 'STU-INTEGRATION-APPROVE-REJECT-RACE-0001',
    payment_reference: 'PAY-INTEGRATION-APPROVE-REJECT-RACE-0001',
    receipt_no: 'REC-INTEGRATION-APPROVE-REJECT-RACE-0001',
    date: '2026-12-03',
    amount: 500,
    method: 'Cash',
    status: 'Paid',
    verification_status: 'Verified',
  });
  const voucher = await FeeModel.create({
    voucher_id: payment.fee_id,
    student_id: payment.student_id,
    student_name: 'Approval Rejection Race Student',
    class_name: 'Class 8',
    fee_month: 'December',
    year: 2026,
    total_amount: 500,
    paid_amount: 500,
    pending_amount: 0,
    due_date: '2026-12-31',
    status: 'Paid',
    payment_history: [{
      receipt_no: payment.receipt_no,
      date: payment.date,
      amount: payment.amount,
      method: payment.method,
    }],
  });
  const [refund] = await FeeRefundModel.create([validRefund({
    refund_reference: 'REF-INTEGRATION-APPROVE-REJECT-RACE-0001',
    idempotency_key: 'approve-reject-race-0001',
    payment_id: String(payment._id),
    payment_reference: payment.payment_reference,
    original_receipt_no: payment.receipt_no,
    fee_id: voucher.voucher_id,
    student_id: payment.student_id,
    refund_amount: 250,
    requested_by_id: 'REQUESTER-APPROVE-REJECT-RACE-0001',
  })]);

  const approve = async () => {
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        await approveRefundInTransaction(String(refund._id), {
          id: 'APPROVER-APPROVE-REJECT-RACE-0001',
          name: 'Concurrent Approval Reviewer',
          role: 'admin',
        }, session);
      });
      return true;
    } catch (error) {
      if (/Pending refund request not found or already reviewed|Refund request was reviewed concurrently/i.test(
        String((error as Error)?.message || error)
      )) return false;
      throw error;
    } finally {
      await session.endSession();
    }
  };

  // Mirrors the rejection endpoint's pending-state compare-and-set.
  const reject = async () => FeeRefundModel.findOneAndUpdate(
    { _id: refund._id, approval_status: 'Pending' },
    {
      $set: {
        approval_status: 'Rejected',
        reviewed_by_id: 'REJECTOR-APPROVE-REJECT-RACE-0001',
        reviewed_by_name: 'Concurrent Rejection Reviewer',
        reviewed_by_role: 'admin',
        reviewed_at: new Date('2026-12-03T12:00:00.000Z'),
        rejection_reason: 'Supporting documents were not sufficient.',
      },
    },
    { new: true, runValidators: true }
  ).exec();

  const [approvalWon, rejectionWon] = await Promise.all([approve(), reject()]);
  assert.equal(Number(approvalWon) + Number(Boolean(rejectionWon)), 1,
    'exactly one of approval or rejection must win the pending-state race');

  const storedRefund = await FeeRefundModel.findById(refund._id).lean();
  const storedPayment = await FeePaymentModel.findById(payment._id).lean();
  const storedVoucher = await FeeModel.findById(voucher._id).lean();

  if (approvalWon) {
    assert.equal(rejectionWon, null);
    assert.equal(storedRefund?.approval_status, 'Approved');
    assert.equal(storedRefund?.reviewed_by_id, 'APPROVER-APPROVE-REJECT-RACE-0001');
    assert.equal(storedRefund?.rejection_reason, undefined);
    assert.equal(storedPayment?.refunded_amount, 250);
    assert.equal(storedPayment?.status, 'Paid');
    assert.equal(storedVoucher?.paid_amount, 250);
    assert.equal(storedVoucher?.pending_amount, 250);
    assert.equal(storedVoucher?.status, 'Partial');
  } else {
    assert.equal(Boolean(rejectionWon), true);
    assert.equal(storedRefund?.approval_status, 'Rejected');
    assert.equal(storedRefund?.reviewed_by_id, 'REJECTOR-APPROVE-REJECT-RACE-0001');
    assert.equal(storedRefund?.rejection_reason, 'Supporting documents were not sufficient.');
    assert.equal(storedPayment?.refunded_amount || 0, 0,
      'a rejected request must not reserve or reverse payment funds');
    assert.equal(storedPayment?.status, 'Paid');
    assert.equal(storedVoucher?.paid_amount, 500,
      'a rejected request must not change the voucher paid balance');
    assert.equal(storedVoucher?.pending_amount, 0);
    assert.equal(storedVoucher?.status, 'Paid');
  }
});

test('different idempotency keys cannot concurrently reserve more than the verified payment amount', async () => {
  const payment = await FeePaymentModel.create({
    fee_id: 'VCH-INTEGRATION-CAPACITY-0001',
    student_id: 'STU-INTEGRATION-CAPACITY-0001',
    payment_reference: 'PAY-INTEGRATION-CAPACITY-0001',
    receipt_no: 'REC-INTEGRATION-CAPACITY-0001',
    date: '2026-12-02',
    amount: 1000,
    method: 'Cash',
    status: 'Paid',
    verification_status: 'Verified',
  });

  const reserveInTransaction = async (amount: number) => {
    const session = await mongoose.startSession();
    let reserved = false;
    try {
      await session.withTransaction(async () => {
        // withTransaction may retry the callback after a transient write conflict.
        reserved = false;
        const result = await reserveRefundCapacity(String(payment._id), amount, session);
        reserved = Boolean(result);
      });
      return reserved;
    } finally {
      await session.endSession();
    }
  };

  const competingRequests = await Promise.all([
    reserveInTransaction(700), // distinct request/idempotency key A
    reserveInTransaction(700), // distinct request/idempotency key B
  ]);
  assert.equal(competingRequests.filter(Boolean).length, 1, 'only one 700 PKR reservation may fit into a 1000 PKR payment');

  let stored = await FeePaymentModel.findById(payment._id).lean();
  assert.equal(stored?.refunded_amount, 700);
  assert.ok((stored?.refunded_amount || 0) <= (stored?.amount || 0));

  assert.equal(await reserveInTransaction(300), true, 'the exact remaining balance may be reserved');
  assert.equal(await reserveInTransaction(0.01), false, 'any amount above the original payment must be rejected');

  stored = await FeePaymentModel.findById(payment._id).lean();
  assert.equal(stored?.refunded_amount, 1000);
  assert.equal(stored?.status, 'Paid', 'capacity reservation alone must not mutate the payment lifecycle status');
});


test('transactional refund approval reverses voucher balances and preserves the original receipt', async () => {
  const payment = await FeePaymentModel.create({
    fee_id: 'VCH-INTEGRATION-APPROVE-0001',
    student_id: 'STU-INTEGRATION-APPROVE-0001',
    payment_reference: 'PAY-INTEGRATION-APPROVE-0001',
    receipt_no: 'REC-INTEGRATION-APPROVE-0001',
    date: '2026-12-02',
    amount: 1000,
    method: 'Cash',
    status: 'Paid',
    verification_status: 'Verified',
  });
  const voucher = await FeeModel.create({
    voucher_id: payment.fee_id,
    student_id: payment.student_id,
    student_name: 'Refund Approval Student',
    class_name: 'Class 6',
    fee_month: 'December',
    year: 2026,
    total_amount: 1000,
    paid_amount: 1000,
    pending_amount: 0,
    due_date: '2026-12-31',
    status: 'Paid',
    payment_history: [{
      receipt_no: payment.receipt_no,
      date: payment.date,
      amount: payment.amount,
      method: payment.method,
    }],
  });
  const [refund] = await FeeRefundModel.create([validRefund({
    refund_reference: 'REF-INTEGRATION-APPROVE-0001',
    idempotency_key: 'admin-request-approve-0001',
    payment_id: String(payment._id),
    payment_reference: payment.payment_reference,
    original_receipt_no: payment.receipt_no,
    fee_id: voucher.voucher_id,
    student_id: payment.student_id,
    refund_amount: 250,
  })]);

  const session = await mongoose.startSession();
  const resultRef: { current: Awaited<ReturnType<typeof approveRefundInTransaction>> | null } = { current: null };
  try {
    await session.withTransaction(async () => {
      resultRef.current = await approveRefundInTransaction(String(refund._id), {
        id: 'ADMIN-APPROVER-0001',
        name: 'Refund Approver',
        role: 'admin',
      }, session, new Date('2026-12-02T13:00:00.000Z'));
    });
  } finally {
    await session.endSession();
  }

  const result = resultRef.current;
  assert.ok(result, 'refund approval transaction must return its committed result');
  assert.equal(result.refund.approval_status, 'Approved');
  assert.equal(result.refund.reviewed_by_id, 'ADMIN-APPROVER-0001');
  assert.equal(result.payment.refunded_amount, 250);
  assert.equal(result.remainingRefundable, 750);
  assert.equal(result.voucher.paid_amount, 750);
  assert.equal(result.voucher.pending_amount, 250);
  assert.equal(result.voucher.status, 'Partial');

  const storedPayment = await FeePaymentModel.findById(payment._id).lean();
  const storedVoucher = await FeeModel.findById(voucher._id).lean();
  const storedRefund = await FeeRefundModel.findById(refund._id).lean();
  assert.equal(storedPayment?.status, 'Paid', 'a partial refund must not be marked fully refunded');
  assert.equal(storedPayment?.refunded_amount, 250);
  assert.equal(storedVoucher?.payment_history.length, 1);
  assert.equal(storedVoucher?.payment_history[0].receipt_no, 'REC-INTEGRATION-APPROVE-0001');
  assert.equal(storedVoucher?.payment_history[0].amount, 1000);
  assert.equal(storedRefund?.approval_status, 'Approved');
  assert.equal(storedRefund?.disbursement_status, 'Not Ready', 'approval is not proof of external disbursement');
});

test('transactional refund approval marks payment Refunded only after the exact final balance', async () => {
  const payment = await FeePaymentModel.create({
    fee_id: 'VCH-INTEGRATION-FULL-0001',
    student_id: 'STU-INTEGRATION-FULL-0001',
    payment_reference: 'PAY-INTEGRATION-FULL-0001',
    receipt_no: 'REC-INTEGRATION-FULL-0001',
    date: '2026-12-02',
    amount: 500,
    method: 'Cash',
    status: 'Paid',
    verification_status: 'Verified',
    refunded_amount: 200,
  });
  const voucher = await FeeModel.create({
    voucher_id: payment.fee_id,
    student_id: payment.student_id,
    student_name: 'Full Refund Student',
    class_name: 'Class 7',
    fee_month: 'December',
    year: 2026,
    total_amount: 500,
    paid_amount: 300,
    pending_amount: 200,
    due_date: '2026-12-31',
    status: 'Partial',
    payment_history: [{
      receipt_no: payment.receipt_no,
      date: payment.date,
      amount: payment.amount,
      method: payment.method,
    }],
  });
  const [refund] = await FeeRefundModel.create([validRefund({
    refund_reference: 'REF-INTEGRATION-FULL-0001',
    idempotency_key: 'admin-request-full-0001',
    payment_id: String(payment._id),
    payment_reference: payment.payment_reference,
    original_receipt_no: payment.receipt_no,
    fee_id: voucher.voucher_id,
    student_id: payment.student_id,
    refund_amount: 300,
  })]);

  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      await approveRefundInTransaction(String(refund._id), {
        id: 'ADMIN-APPROVER-FULL-0001',
        name: 'Full Refund Approver',
        role: 'super_admin',
      }, session, new Date('2026-12-02T14:00:00.000Z'));
    });
  } finally {
    await session.endSession();
  }

  const storedPayment = await FeePaymentModel.findById(payment._id).lean();
  const storedVoucher = await FeeModel.findById(voucher._id).lean();
  assert.equal(storedPayment?.refunded_amount, 500);
  assert.equal(storedPayment?.status, 'Refunded');
  assert.equal(storedVoucher?.paid_amount, 0);
  assert.equal(storedVoucher?.pending_amount, 500);
  assert.equal(storedVoucher?.status, 'Unpaid');
  assert.equal(storedVoucher?.payment_history.length, 1);
});

test('transactional refund approval rolls back all three records when a later write fails', async () => {
  const payment = await FeePaymentModel.create({
    fee_id: 'VCH-INTEGRATION-APPROVE-ROLLBACK-0001',
    student_id: 'STU-INTEGRATION-APPROVE-ROLLBACK-0001',
    payment_reference: 'PAY-INTEGRATION-APPROVE-ROLLBACK-0001',
    receipt_no: 'REC-INTEGRATION-APPROVE-ROLLBACK-0001',
    date: '2026-12-02',
    amount: 800,
    method: 'Cash',
    status: 'Paid',
    verification_status: 'Verified',
  });
  const voucher = await FeeModel.create({
    voucher_id: payment.fee_id,
    student_id: payment.student_id,
    student_name: 'Refund Rollback Student',
    class_name: 'Class 8',
    fee_month: 'December',
    year: 2026,
    total_amount: 800,
    paid_amount: 800,
    pending_amount: 0,
    due_date: '2026-12-31',
    status: 'Paid',
    payment_history: [{
      receipt_no: payment.receipt_no,
      date: payment.date,
      amount: payment.amount,
      method: payment.method,
    }],
  });
  const [refund] = await FeeRefundModel.create([validRefund({
    refund_reference: 'REF-INTEGRATION-APPROVE-ROLLBACK-0001',
    idempotency_key: 'admin-request-approve-rollback-0001',
    payment_id: String(payment._id),
    payment_reference: payment.payment_reference,
    original_receipt_no: payment.receipt_no,
    fee_id: voucher.voucher_id,
    student_id: payment.student_id,
    refund_amount: 300,
  })]);

  const session = await mongoose.startSession();
  try {
    await assert.rejects(session.withTransaction(async () => {
      await approveRefundInTransaction(String(refund._id), {
        id: 'ADMIN-APPROVER-ROLLBACK-0001',
        name: 'Rollback Approver',
        role: 'admin',
      }, session);
      throw new Error('injected failure after refund approval writes');
    }), /injected failure/);
  } finally {
    await session.endSession();
  }

  const storedPayment = await FeePaymentModel.findById(payment._id).lean();
  const storedVoucher = await FeeModel.findById(voucher._id).lean();
  const storedRefund = await FeeRefundModel.findById(refund._id).lean();
  assert.equal(storedPayment?.refunded_amount, 0);
  assert.equal(storedPayment?.status, 'Paid');
  assert.equal(storedVoucher?.paid_amount, 800);
  assert.equal(storedVoucher?.pending_amount, 0);
  assert.equal(storedVoucher?.payment_history.length, 1);
  assert.equal(storedRefund?.approval_status, 'Pending');
  assert.equal(storedRefund?.reviewed_by_id, undefined);
});


test('real MongoDB bulk deletion cannot remove a completed refund when pending rows also match', async () => {
  const paymentId = 'PAYMENT-INTEGRATION-BULK-DELETE-GUARD-0001';
  await FeeRefundModel.create(validRefund({
    refund_reference: 'REF-INTEGRATION-BULK-DELETE-PENDING-0001',
    idempotency_key: 'bulk-delete-pending-0001',
    payment_id: paymentId,
  }));
  await FeeRefundModel.create(validRefund({
    refund_reference: 'REF-INTEGRATION-BULK-DELETE-COMPLETED-0001',
    idempotency_key: 'bulk-delete-completed-0001',
    payment_id: paymentId,
    approval_status: 'Approved',
    reviewed_by_id: 'ADMIN-REVIEWER-BULK-DELETE-0001',
    reviewed_by_name: 'Bulk Delete Reviewer',
    reviewed_by_role: 'admin',
    reviewed_at: new Date('2026-12-02T09:00:00.000Z'),
    disbursement_status: 'Completed',
    disbursement_method: 'Bank Transfer',
    disbursement_reference: 'BANK-RETURN-BULK-DELETE-0001',
    disbursed_at: new Date('2026-12-02T10:00:00.000Z'),
    disbursed_by_id: 'ADMIN-DISBURSE-BULK-DELETE-0001',
    disbursed_by_name: 'Bulk Delete Disbursement Admin',
    disbursed_by_role: 'admin',
  }));

  await assert.rejects(
    FeeRefundModel.deleteMany({ payment_id: paymentId }),
    /completed refund record is immutable and cannot be deleted/i
  );
  assert.equal(await FeeRefundModel.countDocuments({ payment_id: paymentId }), 2);
});


test('real MongoDB bulkWrite cannot bypass refund lifecycle guards', async () => {
  const refund = await FeeRefundModel.create(validRefund({
    refund_reference: 'REF-INTEGRATION-BULK-WRITE-0001',
    idempotency_key: 'bulk-write-guard-0001',
    payment_id: 'PAYMENT-INTEGRATION-BULK-WRITE-0001',
    refund_amount: 175,
  }));

  await assert.rejects(
    FeeRefundModel.bulkWrite([
      { updateOne: { filter: { _id: refund._id }, update: { $set: { refund_amount: 1 } } } },
    ]),
    /Bulk refund writes are not supported/i
  );
  await assert.rejects(
    FeeRefundModel.bulkWrite([
      { deleteOne: { filter: { _id: refund._id } } },
    ]),
    /Bulk refund writes are not supported/i
  );

  const unchanged = await FeeRefundModel.findById(refund._id).lean();
  assert.equal(unchanged?.refund_amount, 175);
  assert.equal(await FeeRefundModel.countDocuments({ _id: refund._id }), 1);
});

test('real MongoDB refund query updates cannot rewrite immutable request identity or amount', async () => {
  const refund = await FeeRefundModel.create(validRefund({
    refund_reference: 'REF-INTEGRATION-IMMUTABLE-QUERY-0001',
    idempotency_key: 'immutable-query-0001',
    payment_id: 'PAYMENT-INTEGRATION-IMMUTABLE-QUERY-0001',
    refund_amount: 125,
  }));

  await assert.rejects(
    FeeRefundModel.updateOne(
      { _id: refund._id },
      { $set: { refund_amount: 999 } },
      { runValidators: true, overwriteImmutable: true }
    ),
    /Fee refund identity, amount, and request details are immutable/i
  );
  await assert.rejects(
    FeeRefundModel.findOneAndUpdate(
      { _id: refund._id },
      { $set: { 'payment_reference': 'PAYMENT-REWRITTEN' } },
      { new: true, runValidators: true, overwriteImmutable: true }
    ),
    /Fee refund identity, amount, and request details are immutable/i
  );

  const unchanged = await FeeRefundModel.findById(refund._id).lean();
  assert.equal(unchanged?.refund_amount, 125);
  assert.equal(unchanged?.payment_reference, 'PAYMENT-INTEGRATION-IMMUTABLE-QUERY-0001');
});

test('real MongoDB approval helper independently blocks requester self-approval', async () => {
  const requesterId = 'ADMIN-SELF-APPROVAL-0001';
  const refund = await FeeRefundModel.create(validRefund({
    refund_reference: 'REF-INTEGRATION-SELF-APPROVAL-0001',
    idempotency_key: 'self-approval-guard-0001',
    payment_id: 'PAYMENT-INTEGRATION-SELF-APPROVAL-0001',
    requested_by_id: requesterId,
  }));
  const session = await mongoose.startSession();
  try {
    await assert.rejects(session.withTransaction(async () => {
      await approveRefundInTransaction(String(refund._id), {
        id: requesterId, name: 'Requesting Admin', role: 'admin',
      }, session);
    }), /Requester cannot approve their own refund request/i);
  } finally {
    await session.endSession();
  }
  const unchanged = await FeeRefundModel.findById(refund._id).lean();
  assert.equal(unchanged?.approval_status, 'Pending');
  assert.equal(unchanged?.reviewed_by_id, undefined);
});

test('real MongoDB refund query upserts are rejected instead of bypassing document validation', async () => {
  const updateOneReference = 'REF-INTEGRATION-UPSERT-UPDATE-0001';
  const findOneReference = 'REF-INTEGRATION-UPSERT-FIND-0001';

  await assert.rejects(
    FeeRefundModel.updateOne(
      { refund_reference: updateOneReference },
      { $set: { approval_status: 'Approved', disbursement_status: 'Completed' } },
      { upsert: true, runValidators: true }
    ),
    /Fee refund upserts are not supported/i
  );
  await assert.rejects(
    FeeRefundModel.findOneAndUpdate(
      { refund_reference: findOneReference },
      { $set: { approval_status: 'Approved', disbursement_status: 'Completed' } },
      { upsert: true, new: true, runValidators: true }
    ),
    /Fee refund upserts are not supported/i
  );

  assert.equal(await FeeRefundModel.countDocuments({
    refund_reference: { $in: [updateOneReference, findOneReference] },
  }), 0);
});


test('real MongoDB revokes refund-history access immediately after parent unlinks a child, even with stale JWT claims', async () => {
  const suffix = String(process.pid);
  const parentUserId = `PARENT-UNLINK-REFUND-${suffix}`;
  const studentRecordId = `STU-UNLINK-REFUND-${suffix}`;
  const email = `parent-refund-unlink-${suffix}@example.test`;
  const admissionNo = `ADM-REFUND-UNLINK-${suffix}`;

  await UserModel.create({
    record_id: parentUserId,
    email,
    password_hash: 'integration-only',
    name: 'Refund History Parent',
    role: 'parent',
    status: 'active',
  });
  await ParentModel.create({
    user_id: parentUserId,
    name: 'Refund History Parent',
    phone: '03000000000',
    email,
    linked_students: [studentRecordId],
  });
  const student = await StudentModel.create({
    record_id: studentRecordId,
    admission_no: admissionNo,
    roll_no: `ROLL-${suffix}`,
    full_name: 'Refund History Student',
    father_name: 'Refund History Parent',
    gender: 'Male',
    class_name: '10',
    section: 'A',
    parent_user_id: parentUserId,
  });

  const staleJwtIdentity = {
    id: parentUserId,
    email,
    linked_id: studentRecordId,
    linked_student_ids: [studentRecordId],
  };
  const beforeUnlink = await getCurrentLinkedStudentIdsForParent(staleJwtIdentity);
  assert.ok(beforeUnlink.has(studentRecordId));
  assert.ok(beforeUnlink.has(student._id.toString()));

  await ParentModel.updateMany(
    { $or: [{ user_id: parentUserId }, { email }] },
    { $pull: { linked_students: { $in: [studentRecordId, student._id.toString(), admissionNo] } } },
  );
  await StudentModel.updateOne(
    { _id: student._id, parent_user_id: parentUserId },
    { $set: { parent_user_id: '' } },
  );

  // The same stale JWT still carries the old link claims, but the resolver receives only current DB ownership.
  const afterUnlink = await getCurrentLinkedStudentIdsForParent(staleJwtIdentity);
  assert.deepEqual(Array.from(afterUnlink), []);
});


test('real MongoDB: stale legacy parent aliases cannot expose refund history after a child is transferred', async () => {
  const suffix = String(process.pid);
  const formerParentId = `PARENT-REFUND-FORMER-${suffix}`;
  const currentParentId = `PARENT-REFUND-CURRENT-${suffix}`;
  const studentRecordId = `STU-REFUND-TRANSFER-${suffix}`;
  const email = `former-refund-parent-${suffix}@example.test`;

  await UserModel.create({
    record_id: formerParentId,
    email,
    password_hash: 'integration-only',
    name: 'Former Refund Guardian',
    role: 'parent',
    status: 'active',
  });
  await ParentModel.create({
    user_id: formerParentId,
    name: 'Former Refund Guardian',
    phone: '03000000000',
    email,
    linked_students: [studentRecordId],
  });
  await StudentModel.create({
    record_id: studentRecordId,
    admission_no: `ADM-REFUND-TRANSFER-${suffix}`,
    roll_no: `ROLL-REFUND-TRANSFER-${suffix}`,
    full_name: 'Transferred Refund Student',
    father_name: 'Current Guardian',
    gender: 'Female',
    class_name: '8',
    section: 'B',
    parent_user_id: currentParentId,
  });

  const staleJwtIdentity = {
    id: formerParentId,
    email,
    linked_id: studentRecordId,
    linked_student_ids: [studentRecordId],
  };
  const formerParentIds = await getCurrentLinkedStudentIdsForParent(staleJwtIdentity);
  assert.deepEqual(Array.from(formerParentIds), []);
});


test('real MongoDB: refund history requires an active parent and supports canonical MongoDB account IDs', async () => {
  const suffix = String(process.pid);
  const inactiveId = `PARENT-REFUND-INACTIVE-${suffix}`;
  const inactiveEmail = `inactive-refund-parent-${suffix}@example.test`;
  await UserModel.create({
    record_id: inactiveId,
    email: inactiveEmail,
    password_hash: 'integration-only',
    name: 'Inactive Refund Parent',
    role: 'parent',
    status: 'inactive',
  });
  await StudentModel.create({
    record_id: `STU-REFUND-INACTIVE-${suffix}`,
    admission_no: `ADM-REFUND-INACTIVE-${suffix}`,
    roll_no: `ROLL-REFUND-INACTIVE-${suffix}`,
    full_name: 'Inactive Parent Child',
    father_name: 'Inactive Refund Parent',
    gender: 'Female',
    class_name: '7',
    section: 'A',
    parent_user_id: inactiveId,
  });
  const inactiveScope = await getCurrentLinkedStudentIdsForParent({ id: inactiveId, email: inactiveEmail });
  assert.deepEqual(Array.from(inactiveScope), []);

  const activeParent = await UserModel.create({
    record_id: `PARENT-REFUND-OID-${suffix}`,
    email: `oid-refund-parent-${suffix}@example.test`,
    password_hash: 'integration-only',
    name: 'Object ID Refund Parent',
    role: 'parent',
    status: 'active',
  });
  const childId = `STU-REFUND-OID-${suffix}`;
  await StudentModel.create({
    record_id: childId,
    admission_no: `ADM-REFUND-OID-${suffix}`,
    roll_no: `ROLL-REFUND-OID-${suffix}`,
    full_name: 'Object ID Parent Child',
    father_name: 'Object ID Refund Parent',
    gender: 'Male',
    class_name: '7',
    section: 'B',
    parent_user_id: activeParent.record_id,
  });
  const mongoIdScope = await getCurrentLinkedStudentIdsForParent({ id: activeParent._id.toString() });
  assert.ok(mongoIdScope.has(childId));
});
