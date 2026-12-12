import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import type { Server } from 'node:http';
import { router } from './routes.ts';
import { generateToken } from './auth.ts';
import { UserModel } from './models/User.ts';
import { FeeModel } from './models/Fee.ts';
import { FeePaymentModel, type IFeePayment } from './models/FeePayment.ts';
import { FeeRefundModel } from './models/FeeRefund.ts';
import { AuditLogModel } from './models/AuditLog.ts';

const BASE_TEST_DATABASE_NAME = 'school_management_integration_test';
const TEST_DATABASE_NAME = `school_mgmt_fee_refund_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: Server | null = null;
let baseUrl = '';

function authToken(user: { id: string; email: string; role: 'parent' | 'super_admin'; name: string }) {
  return generateToken(user);
}

async function request(path: string, token: string, init: { method?: string; body?: unknown } = {}) {
  const response = await fetch(baseUrl + path, {
    method: init.method || 'GET',
    headers: {
      Authorization: 'Bearer ' + token,
      ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const text = await response.text();
  let body: unknown = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: response.status, body };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function objectBody(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error('Expected a JSON object response.');
  return value;
}

before(async () => {
  if (!mongoUri) throw new Error('MONGODB_TEST_URI is required for the real MongoDB integration suite.');
  const parsed = new URL(mongoUri);
  const databaseName = parsed.pathname.replace(/^\//, '');
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || databaseName !== BASE_TEST_DATABASE_NAME) {
    throw new Error('Fee refund integration tests may only use the dedicated localhost MongoDB test URI.');
  }
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    throw new Error('A dedicated 32+ character test JWT_SECRET must be provided by CI.');
  }

  parsed.pathname = '/' + TEST_DATABASE_NAME;
  await mongoose.connect(parsed.toString());
  await Promise.all([
    UserModel.init(),
    FeeModel.init(),
    FeePaymentModel.init(),
    FeeRefundModel.init(),
    AuditLogModel.init(),
  ]);

  const app = express();
  app.use(express.json());
  app.use(router);
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    if (!server) return reject(new Error('Test server failed to start.'));
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server address was unavailable.');
  baseUrl = 'http://127.0.0.1:' + address.port;
});

after(async () => {
  if (server) {
    const activeServer = server;
    await new Promise<void>((resolve, reject) => activeServer.close(error => error ? reject(error) : resolve()));
  }
  await mongoose.disconnect();
});

test('real MongoDB: admin refunds are atomic, idempotent, role-protected, and reflected in fee balances', async () => {
  const admin = await UserModel.create({
    record_id: 'REFUND-ADMIN-1',
    email: 'refund.admin@example.test',
    password_hash: 'integration-only-hash',
    name: 'Refund Administrator',
    role: 'super_admin',
    status: 'active',
  });
  const parent = await UserModel.create({
    record_id: 'REFUND-PARENT-1',
    email: 'refund.parent@example.test',
    password_hash: 'integration-only-hash',
    name: 'Refund Parent',
    role: 'parent',
    status: 'active',
  });
  const adminToken = authToken({ id: admin.record_id, email: admin.email, role: 'super_admin', name: admin.name });
  const parentToken = authToken({ id: parent.record_id, email: parent.email, role: 'parent', name: parent.name });

  const fee = await FeeModel.create({
    voucher_id: 'VCH-REFUND-1',
    student_id: 'STU-REFUND-1',
    student_name: 'Refund Test Student',
    class_name: 'Class 5',
    fee_month: 'December',
    year: 2026,
    total_amount: 5000,
    paid_amount: 5000,
    pending_amount: 0,
    due_date: '2026-12-31',
    status: 'Paid',
    payment_history: [{
      receipt_no: 'REC-REFUND-1',
      date: '2026-12-10',
      amount: 5000,
      method: 'Bank Deposit',
      transaction_id: 'SLIP-REFUND-1',
    }],
  });
  const payment = await FeePaymentModel.create({
    fee_id: 'VCH-REFUND-1',
    student_id: 'STU-REFUND-1',
    payment_reference: 'PAY-REFUND-1',
    receipt_no: 'REC-REFUND-1',
    date: '2026-12-10',
    amount: 5000,
    refunded_amount: 0,
    method: 'Bank Deposit',
    status: 'Paid',
    verification_status: 'Verified',
    student_name: 'Refund Test Student',
    class_name: 'Class 5',
  });

  const first = await request('/admin/payments/' + payment._id + '/refunds', adminToken, {
    method: 'POST',
    body: { amount: 1500, reason: 'Duplicate payment adjustment', idempotency_key: 'refund-idem-key-00000001' },
  });
  assert.equal(first.status, 201);
  const firstBody = objectBody(first.body);
  const firstRefund = objectBody(firstBody.refund);
  assert.equal(firstRefund.amount, 1500);

  const replay = await request('/admin/payments/' + payment._id + '/refunds', adminToken, {
    method: 'POST',
    body: { amount: 1500, reason: 'Duplicate payment adjustment', idempotency_key: 'refund-idem-key-00000001' },
  });
  assert.equal(replay.status, 200);
  assert.equal(objectBody(objectBody(replay.body).refund).refund_id, firstRefund.refund_id);
  assert.equal(await FeeRefundModel.countDocuments({ payment_id: String(payment._id) }), 1);

  const conflictingReplay = await request('/admin/payments/' + payment._id + '/refunds', adminToken, {
    method: 'POST',
    body: { amount: 1200, reason: 'Different request payload', idempotency_key: 'refund-idem-key-00000001' },
  });
  assert.equal(conflictingReplay.status, 409);
  assert.equal(await FeeRefundModel.countDocuments({ payment_id: String(payment._id) }), 1);

  const forbidden = await request('/admin/payments/' + payment._id + '/refunds', parentToken, {
    method: 'POST',
    body: { amount: 100, reason: 'Unauthorized attempt', idempotency_key: 'refund-idem-key-00000002' },
  });
  assert.equal(forbidden.status, 403);

  const overRefund = await request('/admin/payments/' + payment._id + '/refunds', adminToken, {
    method: 'POST',
    body: { amount: 4000, reason: 'Exceeds remaining balance', idempotency_key: 'refund-idem-key-00000003' },
  });
  assert.equal(overRefund.status, 409);

  const finalRefund = await request('/admin/payments/' + payment._id + '/refunds', adminToken, {
    method: 'POST',
    body: { amount: 3500, reason: 'Remaining balance refund', idempotency_key: 'refund-idem-key-00000004' },
  });
  assert.equal(finalRefund.status, 201);
  const finalBody = objectBody(finalRefund.body);
  const finalPayment = objectBody(finalBody.payment);
  const finalFee = objectBody(finalBody.fee);
  assert.equal(finalPayment.status, 'Refunded');
  assert.equal(finalPayment.refunded_amount, 5000);
  assert.equal(finalFee.paid_amount, 0);
  assert.equal(finalFee.pending_amount, 5000);
  assert.equal(finalFee.status, 'Unpaid');

  const history = await request('/admin/payments/' + payment._id + '/refunds', adminToken);
  assert.equal(history.status, 200);
  assert.equal(Array.isArray(history.body), true);
  if (!Array.isArray(history.body)) throw new Error('Refund history response was not an array.');
  assert.equal(history.body.length, 2);
  assert.equal(await AuditLogModel.countDocuments({ target_type: 'FeePayment', target_id: String(payment._id) }), 2);
});


test('real MongoDB: concurrent manual approvals atomically credit one voucher payment exactly once', async () => {
  const admin = await UserModel.create({
    record_id: 'APPROVAL-ADMIN-ATOMIC-1',
    email: 'approval.atomic.admin@example.test',
    password_hash: 'integration-only-hash',
    name: 'Atomic Approval Administrator',
    role: 'super_admin',
    status: 'active',
  });
  const adminToken = authToken({
    id: admin.record_id!,
    email: admin.email,
    role: 'super_admin',
    name: admin.name,
  });

  const fee = await FeeModel.create({
    voucher_id: 'VCH-APPROVAL-ATOMIC-1',
    student_id: 'STU-APPROVAL-ATOMIC-1',
    student_name: 'Atomic Approval Student',
    class_name: 'Class 5',
    fee_month: 'December',
    year: 2026,
    total_amount: 2000,
    paid_amount: 0,
    pending_amount: 2000,
    due_date: '2026-12-31',
    status: 'Unpaid',
    payment_history: [],
  });
  const payment = await FeePaymentModel.create({
    fee_id: 'VCH-APPROVAL-ATOMIC-1',
    student_id: 'STU-APPROVAL-ATOMIC-1',
    payment_reference: 'PAY-APPROVAL-ATOMIC-1',
    receipt_no: '',
    date: '2026-12-12',
    amount: 1000,
    method: 'Bank Deposit',
    status: 'Pending Verification',
    verification_status: 'Pending',
    student_name: 'Atomic Approval Student',
    class_name: 'Class 5',
    parent_user_id: '',
  });

  const approvals = await Promise.all([
    request('/admin/payments/' + payment._id + '/approve', adminToken, { method: 'POST' }),
    request('/admin/payments/' + payment._id + '/approve', adminToken, { method: 'POST' }),
  ]);
  assert.equal(approvals.filter(result => result.status === 200).length, 1);
  assert.equal(approvals.filter(result => result.status === 409).length, 1);

  const [storedPayment, storedFee] = await Promise.all([
    FeePaymentModel.findById(payment._id).lean(),
    FeeModel.findById(fee._id).lean(),
  ]);
  assert.equal(storedPayment?.status, 'Paid');
  assert.equal(storedPayment?.verification_status, 'Verified');
  assert.equal(storedFee?.paid_amount, 1000);
  assert.equal(storedFee?.pending_amount, 1000);
  assert.equal(storedFee?.payment_history.length, 1);
  assert.equal(await AuditLogModel.countDocuments({
    target_type: 'FeePayment',
    target_id: storedPayment?.payment_reference,
    action: 'Approved Fee Payment',
  }), 1);
});


test('real MongoDB: concurrent refunds cannot over-refund one payment and serialize shared voucher balances', async () => {
  const admin = await UserModel.create({
    record_id: 'REFUND-CONCURRENCY-ADMIN-1',
    email: 'refund.concurrency.admin@example.test',
    password_hash: 'integration-only-hash',
    name: 'Refund Concurrency Administrator',
    role: 'super_admin',
    status: 'active',
  });
  const adminToken = authToken({
    id: admin.record_id!,
    email: admin.email,
    role: 'super_admin',
    name: admin.name,
  });

  const singleFee = await FeeModel.create({
    voucher_id: 'VCH-REFUND-CONCURRENT-SINGLE',
    student_id: 'STU-REFUND-CONCURRENT-SINGLE',
    student_name: 'Concurrent Refund Student',
    class_name: 'Class 6',
    fee_month: 'January',
    year: 2027,
    total_amount: 5000,
    paid_amount: 5000,
    pending_amount: 0,
    due_date: '2027-01-31',
    status: 'Paid',
    payment_history: [{
      receipt_no: 'REC-REFUND-CONCURRENT-SINGLE',
      date: '2026-12-12',
      amount: 5000,
      method: 'Bank Deposit',
    }],
  });
  const singlePayment = await FeePaymentModel.create({
    fee_id: 'VCH-REFUND-CONCURRENT-SINGLE',
    student_id: 'STU-REFUND-CONCURRENT-SINGLE',
    payment_reference: 'PAY-REFUND-CONCURRENT-SINGLE',
    receipt_no: 'REC-REFUND-CONCURRENT-SINGLE',
    date: '2026-12-12',
    amount: 5000,
    refunded_amount: 0,
    method: 'Bank Deposit',
    status: 'Paid',
    verification_status: 'Verified',
    student_name: 'Concurrent Refund Student',
    class_name: 'Class 6',
  });

  const samePaymentResults = await Promise.all([
    request('/admin/payments/' + singlePayment._id + '/refunds', adminToken, {
      method: 'POST',
      body: { amount: 3000, reason: 'Concurrent refund request A', idempotency_key: 'refund-concurrent-single-a-001' },
    }),
    request('/admin/payments/' + singlePayment._id + '/refunds', adminToken, {
      method: 'POST',
      body: { amount: 3000, reason: 'Concurrent refund request B', idempotency_key: 'refund-concurrent-single-b-001' },
    }),
  ]);
  assert.equal(samePaymentResults.filter(result => result.status === 201).length, 1);
  assert.equal(samePaymentResults.filter(result => result.status === 409).length, 1);

  const [storedSinglePayment, storedSingleFee] = await Promise.all([
    FeePaymentModel.findById(singlePayment._id).lean(),
    FeeModel.findById(singleFee._id).lean(),
  ]);
  assert.equal(storedSinglePayment?.refunded_amount, 3000);
  assert.equal(storedSinglePayment?.status, 'Partially Refunded');
  assert.equal(storedSingleFee?.paid_amount, 2000);
  assert.equal(storedSingleFee?.pending_amount, 3000);
  assert.equal(await FeeRefundModel.countDocuments({ payment_id: String(singlePayment._id) }), 1);
  assert.equal(await AuditLogModel.countDocuments({
    target_type: 'FeePayment',
    target_id: String(singlePayment._id),
    action: 'Issued Fee Refund',
  }), 1);

  const sharedFee = await FeeModel.create({
    voucher_id: 'VCH-REFUND-CONCURRENT-SHARED',
    student_id: 'STU-REFUND-CONCURRENT-SHARED',
    student_name: 'Shared Voucher Refund Student',
    class_name: 'Class 7',
    fee_month: 'February',
    year: 2027,
    total_amount: 6000,
    paid_amount: 6000,
    pending_amount: 0,
    due_date: '2027-02-28',
    status: 'Paid',
    payment_history: [
      { receipt_no: 'REC-REFUND-SHARED-A', date: '2026-12-12', amount: 3000, method: 'Bank Deposit' },
      { receipt_no: 'REC-REFUND-SHARED-B', date: '2026-12-12', amount: 3000, method: 'Bank Deposit' },
    ],
  });
  const sharedPayments: IFeePayment[] = await FeePaymentModel.create([
    {
      fee_id: 'VCH-REFUND-CONCURRENT-SHARED',
      student_id: 'STU-REFUND-CONCURRENT-SHARED',
      payment_reference: 'PAY-REFUND-SHARED-A',
      receipt_no: 'REC-REFUND-SHARED-A',
      date: '2026-12-12',
      amount: 3000,
      refunded_amount: 0,
      method: 'Bank Deposit',
      status: 'Paid',
      verification_status: 'Verified',
      student_name: 'Shared Voucher Refund Student',
      class_name: 'Class 7',
    },
    {
      fee_id: 'VCH-REFUND-CONCURRENT-SHARED',
      student_id: 'STU-REFUND-CONCURRENT-SHARED',
      payment_reference: 'PAY-REFUND-SHARED-B',
      receipt_no: 'REC-REFUND-SHARED-B',
      date: '2026-12-12',
      amount: 3000,
      refunded_amount: 0,
      method: 'Bank Deposit',
      status: 'Paid',
      verification_status: 'Verified',
      student_name: 'Shared Voucher Refund Student',
      class_name: 'Class 7',
    },
  ]);

  const sharedVoucherResults = await Promise.all(
    sharedPayments.map((payment, index) =>
      request('/admin/payments/' + payment._id + '/refunds', adminToken, {
        method: 'POST',
        body: {
          amount: 3000,
          reason: 'Concurrent shared voucher refund ' + index,
          idempotency_key: 'refund-concurrent-shared-' + index + '-0001',
        },
      }),
    ),
  );
  assert.equal(sharedVoucherResults.filter(result => result.status === 201).length, 2);

  const [storedSharedFee, storedSharedPayments] = await Promise.all([
    FeeModel.findById(sharedFee._id).lean(),
    FeePaymentModel.find({ _id: { $in: sharedPayments.map(payment => payment._id) } })
      .select('refunded_amount')
      .lean<Array<{ refunded_amount?: number }>>(),
  ]);
  assert.equal(storedSharedFee?.paid_amount, 0);
  assert.equal(storedSharedFee?.pending_amount, 6000);
  assert.equal(storedSharedFee?.status, 'Unpaid');
  assert.equal(storedSharedFee?.refund_history.length, 2);
  assert.equal(storedSharedPayments.reduce((sum, payment) => sum + Number(payment.refunded_amount || 0), 0), 6000);
  assert.equal(await FeeRefundModel.countDocuments({ fee_id: 'VCH-REFUND-CONCURRENT-SHARED' }), 2);
  assert.equal(await AuditLogModel.countDocuments({
    target_type: 'FeePayment',
    target_id: { $in: sharedPayments.map(payment => String(payment._id)) },
    action: 'Issued Fee Refund',
  }), 2);
});


test('real MongoDB: concurrent approval and refund preserve one shared voucher balance', async () => {
  const admin = await UserModel.create({
    record_id: 'APPROVAL-REFUND-CONCURRENCY-ADMIN-1',
    email: 'approval.refund.concurrency.admin@example.test',
    password_hash: 'integration-only-hash',
    name: 'Approval Refund Concurrency Administrator',
    role: 'super_admin',
    status: 'active',
  });
  const adminToken = authToken({
    id: admin.record_id!,
    email: admin.email,
    role: 'super_admin',
    name: admin.name,
  });

  const fee = await FeeModel.create({
    voucher_id: 'VCH-APPROVAL-REFUND-CONCURRENT-1',
    student_id: 'STU-APPROVAL-REFUND-CONCURRENT-1',
    student_name: 'Approval Refund Concurrency Student',
    class_name: 'Class 8',
    fee_month: 'March',
    year: 2027,
    total_amount: 10000,
    paid_amount: 5000,
    pending_amount: 5000,
    due_date: '2027-03-31',
    status: 'Partial',
    payment_history: [{
      receipt_no: 'REC-APPROVAL-REFUND-EXISTING',
      date: '2026-12-12',
      amount: 5000,
      method: 'Bank Deposit',
    }],
  });
  const verifiedPayment = await FeePaymentModel.create({
    fee_id: 'VCH-APPROVAL-REFUND-CONCURRENT-1',
    student_id: 'STU-APPROVAL-REFUND-CONCURRENT-1',
    payment_reference: 'PAY-APPROVAL-REFUND-VERIFIED',
    receipt_no: 'REC-APPROVAL-REFUND-EXISTING',
    date: '2026-12-12',
    amount: 5000,
    refunded_amount: 0,
    method: 'Bank Deposit',
    status: 'Paid',
    verification_status: 'Verified',
    student_name: 'Approval Refund Concurrency Student',
    class_name: 'Class 8',
  });
  const pendingPayment = await FeePaymentModel.create({
    fee_id: 'VCH-APPROVAL-REFUND-CONCURRENT-1',
    student_id: 'STU-APPROVAL-REFUND-CONCURRENT-1',
    payment_reference: 'PAY-APPROVAL-REFUND-PENDING',
    receipt_no: '',
    date: '2026-12-12',
    amount: 5000,
    refunded_amount: 0,
    method: 'Bank Deposit',
    status: 'Pending Verification',
    verification_status: 'Pending',
    student_name: 'Approval Refund Concurrency Student',
    class_name: 'Class 8',
  });

  const [refundResult, approvalResult] = await Promise.all([
    request('/admin/payments/' + verifiedPayment._id + '/refunds', adminToken, {
      method: 'POST',
      body: {
        amount: 3000,
        reason: 'Concurrent voucher balance refund',
        idempotency_key: 'approval-refund-concurrent-0001',
      },
    }),
    request('/admin/payments/' + pendingPayment._id + '/approve', adminToken, { method: 'POST' }),
  ]);

  assert.equal(refundResult.status, 201);
  assert.equal(approvalResult.status, 200);

  const [storedFee, storedVerifiedPayment, storedPendingPayment] = await Promise.all([
    FeeModel.findById(fee._id).lean(),
    FeePaymentModel.findById(verifiedPayment._id).lean(),
    FeePaymentModel.findById(pendingPayment._id).lean(),
  ]);
  assert.equal(storedFee?.paid_amount, 7000);
  assert.equal(storedFee?.pending_amount, 3000);
  assert.equal(storedFee?.status, 'Partial');
  assert.equal(storedFee?.payment_history.length, 2);
  assert.equal(storedFee?.refund_history.length, 1);
  assert.equal(storedVerifiedPayment?.refunded_amount, 3000);
  assert.equal(storedVerifiedPayment?.status, 'Partially Refunded');
  assert.equal(storedPendingPayment?.verification_status, 'Verified');
  assert.equal(storedPendingPayment?.status, 'Paid');
  assert.equal(await FeeRefundModel.countDocuments({ payment_id: String(verifiedPayment._id) }), 1);
  assert.equal(await AuditLogModel.countDocuments({
    target_type: 'FeePayment',
    target_id: String(verifiedPayment._id),
    action: 'Issued Fee Refund',
  }), 1);
  assert.equal(await AuditLogModel.countDocuments({
    target_type: 'FeePayment',
    target_id: pendingPayment.payment_reference,
    action: 'Approved Fee Payment',
  }), 1);
});
