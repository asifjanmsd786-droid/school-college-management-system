import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import { router } from './routes.ts';
import { generateToken, revokeToken } from './auth.ts';
import { UserModel } from './models/User.ts';
import { ParentModel } from './models/Parent.ts';
import { StudentModel } from './models/Student.ts';
import { FeeModel } from './models/Fee.ts';
import { FeePaymentModel } from './models/FeePayment.ts';
import { NotificationModel } from './models/Notification.ts';
import { TeacherModel } from './models/Teacher.ts';
import { TeacherAssignmentModel } from './models/TeacherAssignment.ts';
import { AttendanceModel } from './models/Attendance.ts';
import { AttendanceCorrectionRequestModel } from './models/AttendanceCorrectionRequest.ts';
import { ExamModel } from './models/Exam.ts';
import { ResultModel } from './models/Result.ts';
import { ExpenseModel } from './models/Expense.ts';
import { PayrollModel } from './models/Payroll.ts';
import { TeacherLeaveRequestModel } from './models/TeacherLeaveRequest.ts';
import { TeacherSubstitutionModel } from './models/TeacherSubstitution.ts';
import { StudentExitRequestModel } from './models/StudentExitRequest.ts';
import { StudentPickupContactModel } from './models/StudentPickupContact.ts';
import { AuditLogModel } from './models/AuditLog.ts';

const BASE_TEST_DATABASE_NAME = 'school_management_integration_test';
const TEST_DATABASE_NAME = `school_mgmt_it_student_exit_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: any;
let baseUrl = '';

function authToken(user: { id: string; email: string; role: 'parent' | 'super_admin' | 'teacher' | 'student'; name: string; linked_id?: string; linked_student_ids?: string[] }) {
  return generateToken({ ...user, linked_student_ids: user.linked_student_ids || [] });
}

async function request(path: string, token: string, init: { method?: string; body?: unknown } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: init.method || 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const text = await response.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: response.status, body, cacheControl: response.headers.get('cache-control') || '' };
}

before(async () => {
  if (!mongoUri) throw new Error('MONGODB_TEST_URI is required for the real MongoDB integration suite.');
  const parsed = new URL(mongoUri);
  const databaseName = parsed.pathname.replace(/^\//, '');
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || databaseName !== BASE_TEST_DATABASE_NAME) {
    throw new Error(`Integration tests may only use localhost database "${BASE_TEST_DATABASE_NAME}". Refusing to connect to any other database.`);
  }
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    throw new Error('A dedicated 32+ character test JWT_SECRET must be provided by CI.');
  }

  parsed.pathname = '/' + TEST_DATABASE_NAME;
  await mongoose.connect(parsed.toString());
  await mongoose.connection.db!.dropDatabase();
  // Build the sparse unique transaction_id index before concurrent duplicate-slip tests start.
  await FeePaymentModel.createIndexes();
  await TeacherLeaveRequestModel.createIndexes();
  await TeacherSubstitutionModel.createIndexes();
  await StudentExitRequestModel.createIndexes();

  const app = express();
  app.use(express.json());
  app.use(router);
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const address = server.address();
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve, reject) => server.close((err: Error | undefined) => err ? reject(err) : resolve()));
  }
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.db!.dropDatabase();
    await mongoose.disconnect();
  }
});

test('real MongoDB: stale parent session loses unlinked-child access and payment workflows remain isolated', async () => {
  const parent = await UserModel.create({
    record_id: 'PARENT-INTEGRATION-1',
    email: 'parent.integration@example.test',
    password_hash: 'integration-only-hash',
    name: 'Integration Parent',
    role: 'parent',
    phone: '03000000000',
    status: 'active',
    linked_id: 'STU-INTEGRATION-A',
    linked_student_ids: ['STU-INTEGRATION-A', 'STU-INTEGRATION-B'],
  });
  await UserModel.create({
    record_id: 'ADMIN-INTEGRATION-1',
    email: 'admin.integration@example.test',
    password_hash: 'integration-only-hash',
    name: 'Integration Admin',
    role: 'super_admin',
    status: 'active',
  });

  await ParentModel.create({
    user_id: parent.record_id,
    name: parent.name,
    phone: parent.phone,
    email: parent.email,
    linked_students: ['STU-INTEGRATION-A', 'STU-INTEGRATION-B'],
  });

  await StudentModel.create([
    {
      record_id: 'STU-INTEGRATION-A',
      admission_no: 'ADM-INTEGRATION-A',
      roll_no: '01',
      full_name: 'Integration Student A',
      father_name: 'Integration Parent',
      gender: 'Male',
      class_name: 'Class 5',
      section: 'A',
      parent_user_id: parent.record_id,
      academic_status: 'Active',
    },
    {
      record_id: 'STU-INTEGRATION-B',
      admission_no: 'ADM-INTEGRATION-B',
      roll_no: '02',
      full_name: 'Integration Student B',
      father_name: 'Integration Parent',
      gender: 'Female',
      class_name: 'Class 6',
      section: 'B',
      parent_user_id: parent.record_id,
      academic_status: 'Active',
    },
  ]);

  await FeeModel.create([
    {
      voucher_id: 'VCH-INTEGRATION-A',
      student_id: 'STU-INTEGRATION-A',
      student_name: 'Integration Student A',
      class_name: 'Class 5',
      fee_month: 'November',
      year: 2026,
      total_amount: 4000,
      paid_amount: 0,
      pending_amount: 4000,
      due_date: '2026-11-30',
      status: 'Unpaid',
      payment_history: [],
    },
    {
      voucher_id: 'VCH-INTEGRATION-B',
      student_id: 'STU-INTEGRATION-B',
      student_name: 'Integration Student B',
      class_name: 'Class 6',
      fee_month: 'November',
      year: 2026,
      total_amount: 3000,
      paid_amount: 0,
      pending_amount: 3000,
      due_date: '2026-11-30',
      status: 'Unpaid',
      payment_history: [],
    },
  ]);

  await FeePaymentModel.create([
    {
      fee_id: 'VCH-INTEGRATION-A',
      student_id: 'STU-INTEGRATION-A',
      payment_reference: 'PAY-INTEGRATION-OLD-A',
      receipt_no: 'REC-INTEGRATION-OLD-A',
      date: '2026-11-01',
      amount: 250,
      method: 'Bank Deposit',
      status: 'Paid',
      verification_status: 'Verified',
      parent_user_id: parent.record_id,
      student_name: 'Integration Student A',
    },
    {
      fee_id: 'VCH-INTEGRATION-B',
      student_id: 'STU-INTEGRATION-B',
      payment_reference: 'PAY-INTEGRATION-OLD-B',
      receipt_no: 'REC-INTEGRATION-OLD-B',
      date: '2026-11-02',
      amount: 300,
      method: 'Bank Deposit',
      status: 'Paid',
      verification_status: 'Verified',
      parent_user_id: parent.record_id,
      student_name: 'Integration Student B',
    },
  ]);

  // This token deliberately carries both child IDs. Authentication must reload the live user from MongoDB.
  const parentToken = authToken({
    id: parent.record_id!,
    email: parent.email,
    role: 'parent',
    name: parent.name,
    linked_id: 'STU-INTEGRATION-A',
    linked_student_ids: ['STU-INTEGRATION-A', 'STU-INTEGRATION-B'],
  });
  const adminToken = authToken({
    id: 'ADMIN-INTEGRATION-1',
    email: 'admin.integration@example.test',
    role: 'super_admin',
    name: 'Integration Admin',
  });
  const intruder = await UserModel.create({
    record_id: 'PARENT-INTEGRATION-INTRUDER',
    email: 'parent.intruder@example.test',
    password_hash: 'integration-only-hash',
    name: 'Unrelated Guardian',
    role: 'parent',
    status: 'active',
  });
  const intruderToken = authToken({
    id: intruder.record_id!,
    email: intruder.email,
    role: 'parent',
    name: intruder.name,
  });
  const intruderDiscovery = await request('/parents/find-child', intruderToken, {
    method: 'POST',
    body: {
      father_name: 'Integration Parent',
      student_name: 'Integration Student A',
      class_name: 'Class 5',
      roll_no: '01',
    },
  });
  assert.equal(intruderDiscovery.status, 404);
  assert.equal(intruderDiscovery.body.matches, undefined);
  const adminCannotReassignClaimedStudent = await request('/admin/parent-links/link', adminToken, {
    method: 'POST',
    body: { parent_id: intruder.record_id, student_id: 'STU-INTEGRATION-A' },
  });
  assert.equal(adminCannotReassignClaimedStudent.status, 409);
  const intruderAfterBlockedAdminLink = await UserModel.findOne({ record_id: intruder.record_id }).lean();
  assert.deepEqual(intruderAfterBlockedAdminLink?.linked_student_ids || [], []);
  assert.equal((await StudentModel.findOne({ record_id: 'STU-INTEGRATION-A' }).lean())?.parent_user_id, parent.record_id);

  await StudentModel.create({
    record_id: 'STU-INTEGRATION-ADMIN-UNCLAIMED',
    admission_no: 'ADM-INTEGRATION-ADMIN-UNCLAIMED',
    roll_no: '03',
    full_name: 'Admin Link Unclaimed Student',
    father_name: 'Unrelated Guardian',
    gender: 'Male',
    class_name: 'Class 7',
    section: 'A',
    parent_user_id: '',
    academic_status: 'Active',
  });
  const allowedAdminLink = await request('/admin/parent-links/link', adminToken, {
    method: 'POST',
    body: { parent_id: intruder.record_id, student_id: 'STU-INTEGRATION-ADMIN-UNCLAIMED' },
  });
  assert.equal(allowedAdminLink.status, 200, JSON.stringify(allowedAdminLink.body));
  assert.equal((await StudentModel.findOne({ record_id: 'STU-INTEGRATION-ADMIN-UNCLAIMED' }).lean())?.parent_user_id, intruder.record_id);

  const portalBeforeUnlink = await request('/portal/ai/query', parentToken, {
    method: 'POST',
    body: { prompt: 'Give me an overview of my children' },
  });
  assert.equal(portalBeforeUnlink.status, 200, JSON.stringify(portalBeforeUnlink.body));
  assert.match(portalBeforeUnlink.body.text, /Integration Student A/);
  assert.match(portalBeforeUnlink.body.text, /Integration Student B/);
  assert.doesNotMatch(portalBeforeUnlink.body.text, /Unlinked Student/);

  const initialHistory = await request('/parent/payments/history', parentToken);
  assert.equal(initialHistory.status, 200);
  assert.match(initialHistory.cacheControl, /no-store/i);
  assert.deepEqual(
    new Set(initialHistory.body.map((payment: any) => payment.student_id)),
    new Set(['STU-INTEGRATION-A', 'STU-INTEGRATION-B'])
  );

  const unlink = await request('/parents/unlink-child', parentToken, {
    method: 'POST',
    body: { student_id: 'STU-INTEGRATION-A' },
  });
  assert.equal(unlink.status, 200, JSON.stringify(unlink.body));

  const storedParent = await UserModel.findOne({ record_id: parent.record_id }).lean();
  const storedStudentA = await StudentModel.findOne({ record_id: 'STU-INTEGRATION-A' }).lean();
  assert.deepEqual(storedParent?.linked_student_ids, ['STU-INTEGRATION-B']);
  assert.equal(storedParent?.linked_id, 'STU-INTEGRATION-B');
  assert.equal(storedStudentA?.parent_user_id, '');

  // The same pre-unlink JWT must no longer authorize any A records or historical A payments.
  const portalAfterUnlink = await request('/portal/ai/query', parentToken, {
    method: 'POST',
    body: { prompt: 'Give me an overview of my children' },
  });
  assert.equal(portalAfterUnlink.status, 200, JSON.stringify(portalAfterUnlink.body));
  assert.doesNotMatch(portalAfterUnlink.body.text, /Integration Student A/);
  assert.match(portalAfterUnlink.body.text, /Integration Student B/);

  const historyAfterUnlink = await request('/parent/payments/history', parentToken);
  assert.equal(historyAfterUnlink.status, 200);
  assert.deepEqual(new Set(historyAfterUnlink.body.map((payment: any) => payment.student_id)), new Set(['STU-INTEGRATION-B']));
  assert.equal(historyAfterUnlink.body.some((payment: any) => payment.student_id === 'STU-INTEGRATION-A'), false);

  const blockedFeeRead = await request('/fees?student_id=STU-INTEGRATION-A', parentToken);
  assert.equal(blockedFeeRead.status, 403);
  const allowedFeeRead = await request('/fees?student_id=STU-INTEGRATION-B', parentToken);
  assert.equal(allowedFeeRead.status, 200);
  assert.deepEqual(allowedFeeRead.body.map((fee: any) => fee.student_id), ['STU-INTEGRATION-B']);

  const summary = await request('/parent/fees/summary', parentToken);
  assert.equal(summary.status, 200);
  assert.equal(summary.body.total_outstanding, 3000);

  // Administrator counter collection writes both the embedded fee history and the standalone ledger.
  const counterPayment = await request('/fees/VCH-INTEGRATION-A/pay', adminToken, {
    method: 'PUT',
    body: { amount: 500, method: 'Cash', transaction_id: 'COUNTER-INTEGRATION-A' },
  });
  assert.equal(counterPayment.status, 200, JSON.stringify(counterPayment.body));
  assert.ok(counterPayment.body.receipt_no);
  const counterLedger = await FeePaymentModel.findOne({ transaction_id: 'COUNTER-INTEGRATION-A' }).lean();
  assert.ok(counterLedger);
  assert.equal(counterLedger?.payment_reference, counterPayment.body.receipt_no);
  let feeA = await FeeModel.findOne({ voucher_id: 'VCH-INTEGRATION-A' }).lean();
  assert.equal(feeA?.paid_amount, 500);
  assert.equal(feeA?.pending_amount, 3500);
  assert.equal(feeA?.payment_history.length, 1);

  const duplicateCounterPayment = await request('/fees/VCH-INTEGRATION-A/pay', adminToken, {
    method: 'PUT',
    body: { amount: 500, method: 'Cash', transaction_id: 'COUNTER-INTEGRATION-A' },
  });
  assert.equal(duplicateCounterPayment.status, 409);
  feeA = await FeeModel.findOne({ voucher_id: 'VCH-INTEGRATION-A' }).lean();
  assert.equal(feeA?.paid_amount, 500);
  assert.equal(feeA?.payment_history.length, 1);

  const blockedPayment = await request('/parent/payments/initiate', parentToken, {
    method: 'POST',
    body: {
      fee_id: 'VCH-INTEGRATION-A',
      student_id: 'STU-INTEGRATION-A',
      amount: 1000,
      method: 'Bank Deposit',
      deposit_slip_ref: 'SLIP-INTEGRATION-UNLINKED',
    },
  });
  assert.equal(blockedPayment.status, 403);

  // A still-linked child can submit a manual deposit, but the voucher is not credited before admin approval.
  const submitted = await request('/parent/payments/initiate', parentToken, {
    method: 'POST',
    body: {
      fee_id: 'VCH-INTEGRATION-B',
      student_id: 'STU-INTEGRATION-B',
      amount: 1000,
      method: 'Bank Deposit',
      bank_name: 'Integration Test Bank',
      deposit_date: '2026-11-13',
      deposit_slip_ref: 'SLIP-INTEGRATION-APPROVE',
    },
  });
  assert.equal(submitted.status, 201, JSON.stringify(submitted.body));
  assert.equal(submitted.body.payment.status, 'Pending Verification');
  assert.equal(submitted.body.payment.verification_status, 'Pending');
  let feeB = await FeeModel.findOne({ voucher_id: 'VCH-INTEGRATION-B' }).lean();
  assert.equal(feeB?.paid_amount, 0);
  assert.equal(feeB?.pending_amount, 3000);

  // Client claims of online payment must not create or settle a payment record.
  const onlineAttempt = await request('/parent/payments/initiate', parentToken, {
    method: 'POST',
    body: {
      fee_id: 'VCH-INTEGRATION-B',
      student_id: 'STU-INTEGRATION-B',
      amount: 1000,
      method: 'JazzCash',
    },
  });
  assert.equal(onlineAttempt.status, 503);
  assert.equal(await FeePaymentModel.countDocuments({ transaction_id: 'SLIP-INTEGRATION-APPROVE' }), 1);

  const approved = await request(`/admin/payments/${submitted.body.payment.id}/approve`, adminToken, { method: 'POST', body: {} });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  assert.equal(approved.body.payment.status, 'Paid');
  assert.equal(approved.body.payment.verification_status, 'Verified');
  assert.ok(approved.body.receipt_no);
  feeB = await FeeModel.findOne({ voucher_id: 'VCH-INTEGRATION-B' }).lean();
  assert.equal(feeB?.paid_amount, 1000);
  assert.equal(feeB?.pending_amount, 2000);
  assert.equal(feeB?.status, 'Partial');
  assert.equal(feeB?.payment_history.length, 1);

  const duplicateApproval = await request(`/admin/payments/${submitted.body.payment.id}/approve`, adminToken, { method: 'POST', body: {} });
  assert.equal(duplicateApproval.status, 409);
  assert.equal(await NotificationModel.countDocuments({
    user_id: parent.record_id,
    title: 'Fee Payment Approved & Receipt Issued',
  }), 1);
  assert.equal(await NotificationModel.countDocuments({
    user_id: parent.record_id,
    title: 'Payment Submission Received',
  }), 1);
  feeB = await FeeModel.findOne({ voucher_id: 'VCH-INTEGRATION-B' }).lean();
  assert.equal(feeB?.paid_amount, 1000);
  assert.equal(feeB?.payment_history.length, 1);

  const rejectedSubmission = await request('/parent/payments/initiate', parentToken, {
    method: 'POST',
    body: {
      fee_id: 'VCH-INTEGRATION-B',
      student_id: 'STU-INTEGRATION-B',
      amount: 1000,
      method: 'Bank Deposit',
      deposit_slip_ref: 'SLIP-INTEGRATION-REJECT',
    },
  });
  assert.equal(rejectedSubmission.status, 201, JSON.stringify(rejectedSubmission.body));

  const rejected = await request(`/admin/payments/${rejectedSubmission.body.payment.id}/reject`, adminToken, {
    method: 'POST',
    body: { reason: 'Integration test rejection' },
  });
  assert.equal(rejected.status, 200, JSON.stringify(rejected.body));
  assert.equal(rejected.body.payment.status, 'Rejected');
  assert.equal(rejected.body.payment.verification_status, 'Rejected');

  const duplicateRejection = await request(`/admin/payments/${rejectedSubmission.body.payment.id}/reject`, adminToken, {
    method: 'POST',
    body: { reason: 'Duplicate rejection must be blocked' },
  });
  assert.equal(duplicateRejection.status, 409);
  assert.equal(await NotificationModel.countDocuments({
    user_id: parent.record_id,
    title: 'Fee Payment Rejected',
  }), 1);
  feeB = await FeeModel.findOne({ voucher_id: 'VCH-INTEGRATION-B' }).lean();
  assert.equal(feeB?.paid_amount, 1000);
  assert.equal(feeB?.pending_amount, 2000);
  assert.equal(feeB?.payment_history.length, 1);

  // Reusing an already settled deposit slip / transaction ID must be rejected.
  const duplicateSlip = await request('/parent/payments/initiate', parentToken, {
    method: 'POST',
    body: {
      fee_id: 'VCH-INTEGRATION-B',
      student_id: 'STU-INTEGRATION-B',
      amount: 1000,
      method: 'Bank Deposit',
      deposit_slip_ref: 'SLIP-INTEGRATION-APPROVE',
    },
  });
  assert.equal(duplicateSlip.status, 409);

  // Concurrent approvals must have exactly one winner and must credit the voucher only once.
  const concurrentSubmission = await request('/parent/payments/initiate', parentToken, {
    method: 'POST',
    body: {
      fee_id: 'VCH-INTEGRATION-B',
      student_id: 'STU-INTEGRATION-B',
      amount: 1000,
      method: 'Bank Deposit',
      deposit_slip_ref: 'SLIP-INTEGRATION-CONCURRENT',
    },
  });
  assert.equal(concurrentSubmission.status, 201, JSON.stringify(concurrentSubmission.body));
  const concurrentApprovals = await Promise.all([
    request(`/admin/payments/${concurrentSubmission.body.payment.id}/approve`, adminToken, { method: 'POST', body: {} }),
    request(`/admin/payments/${concurrentSubmission.body.payment.id}/approve`, adminToken, { method: 'POST', body: {} }),
  ]);
  assert.deepEqual(concurrentApprovals.map(result => result.status).sort((a, b) => a - b), [200, 409]);
  feeB = await FeeModel.findOne({ voucher_id: 'VCH-INTEGRATION-B' }).lean();
  assert.equal(feeB?.paid_amount, 2000);
  assert.equal(feeB?.pending_amount, 1000);
  assert.equal(feeB?.payment_history.length, 2);

  const finalHistory = await request('/parent/payments/history', parentToken);
  assert.equal(finalHistory.status, 200);
  assert.equal(finalHistory.body.some((payment: any) => payment.student_id === 'STU-INTEGRATION-A'), false);
  assert.ok(finalHistory.body.some((payment: any) => payment.payment_reference === submitted.body.payment.payment_reference));
  assert.ok(finalHistory.body.some((payment: any) => payment.payment_reference === rejectedSubmission.body.payment.payment_reference));
});


test('real MongoDB: notification reads, unread counts, and read mutations stay within user scope', async () => {
  const parent = await UserModel.findOne({ email: 'parent.integration@example.test' }).lean();
  const admin = await UserModel.findOne({ email: 'admin.integration@example.test' }).lean();
  assert.ok(parent);
  assert.ok(admin);

  await NotificationModel.deleteMany({});
  const notifications = await NotificationModel.create([
    { user_id: 'STU-INTEGRATION-A', role: 'student', title: 'Unlinked child notice', message: 'Must not be visible after unlink.', read: false },
    { user_id: 'STU-INTEGRATION-B', role: 'student', title: 'Linked child notice', message: 'Visible to the linked parent.', read: false },
    { user_id: 'ADMIN-INTEGRATION-1', role: 'admin', title: 'Admin private notice', message: 'Only this administrator can see it.', read: false },
    { user_id: '', role: 'admin', title: 'Admin broadcast', message: 'Administrator-only broadcast.', read: false },
    { user_id: '', role: 'all', title: 'Shared notice', message: 'Visible to all authenticated roles.', read: false },
    { user_id: '', role: 'teacher', title: 'Teacher role notice', message: 'Role labels are not broadcasts.', read: false },
  ]);

  const parentToken = authToken({
    id: parent.record_id!,
    email: parent.email,
    role: 'parent',
    name: parent.name,
    linked_student_ids: ['STU-INTEGRATION-A', 'STU-INTEGRATION-B'],
  });
  const adminToken = authToken({
    id: admin.record_id!,
    email: admin.email,
    role: 'super_admin',
    name: admin.name,
  });

  const parentList = await request('/notifications', parentToken);
  assert.equal(parentList.status, 200);
  const parentTitles = new Set(parentList.body.map((item: any) => item.title));
  assert.equal(parentTitles.has('Linked child notice'), true);
  assert.equal(parentTitles.has('Shared notice'), true);
  assert.equal(parentTitles.has('Unlinked child notice'), false);
  assert.equal(parentTitles.has('Admin private notice'), false);
  assert.equal(parentTitles.has('Admin broadcast'), false);
  assert.equal(parentTitles.has('Teacher role notice'), false);

  const parentUnread = await request('/notifications/unread-count', parentToken);
  assert.equal(parentUnread.status, 200);
  assert.equal(parentUnread.body.unreadCount, 2);

  const deniedRead = await request(`/notifications/${notifications[0]._id}/read`, parentToken, { method: 'PUT', body: {} });
  assert.equal(deniedRead.status, 403);
  const allowedRead = await request(`/notifications/${notifications[1]._id}/read`, parentToken, { method: 'PUT', body: {} });
  assert.equal(allowedRead.status, 200);

  const markAll = await request('/notifications/mark-all-read', parentToken, { method: 'PUT', body: {} });
  assert.equal(markAll.status, 200);
  const remainingPrivate = await NotificationModel.findById(notifications[0]._id).lean();
  const adminBroadcast = await NotificationModel.findById(notifications[3]._id).lean();
  const teacherBroadcast = await NotificationModel.findById(notifications[5]._id).lean();
  const sharedNotice = await NotificationModel.findById(notifications[4]._id).lean();
  assert.equal(remainingPrivate?.read, false);
  assert.equal(adminBroadcast?.read, false);
  assert.equal(teacherBroadcast?.read, false);
  assert.equal(sharedNotice?.read, true);

  const adminList = await request('/notifications', adminToken);
  assert.equal(adminList.status, 200);
  const adminTitles = new Set(adminList.body.map((item: any) => item.title));
  assert.equal(adminTitles.has('Admin private notice'), true);
  assert.equal(adminTitles.has('Admin broadcast'), true);
  assert.equal(adminTitles.has('Shared notice'), true);
  assert.equal(adminTitles.has('Linked child notice'), false);
  assert.equal(adminTitles.has('Unlinked child notice'), false);
});


test('real MongoDB: sessions honor live role, account status, password changes, and revocation', async () => {
  const sessionUser = await UserModel.create({
    record_id: 'SESSION-INTEGRATION-1',
    email: 'session.integration@example.test',
    password_hash: 'integration-only-hash',
    name: 'Session Integration User',
    role: 'parent',
    status: 'active',
    linked_student_ids: [],
  });

  const staleParentClaims = authToken({
    id: sessionUser.record_id!,
    email: sessionUser.email,
    role: 'parent',
    name: sessionUser.name,
  });

  // Parent token claims cannot access administrator routes.
  const initiallyDenied = await request('/parents', staleParentClaims);
  assert.equal(initiallyDenied.status, 403);

  // A role change in MongoDB is reflected immediately without trusting old JWT claims.
  await UserModel.updateOne({ _id: sessionUser._id }, { $set: { role: 'admin' } });
  const promotedByLiveRecord = await request('/parents', staleParentClaims);
  assert.equal(promotedByLiveRecord.status, 200, JSON.stringify(promotedByLiveRecord.body));

  const staleAdminClaims = authToken({
    id: sessionUser.record_id!,
    email: sessionUser.email,
    role: 'super_admin',
    name: sessionUser.name,
  });
  await UserModel.updateOne({ _id: sessionUser._id }, { $set: { role: 'parent' } });
  const demotedByLiveRecord = await request('/parents', staleAdminClaims);
  assert.equal(demotedByLiveRecord.status, 403);

  await UserModel.updateOne({ _id: sessionUser._id }, { $set: { password_changed_at: new Date(Date.now() + 1000) } });
  const invalidatedByPasswordChange = await request('/parent/fees/summary', staleParentClaims);
  assert.equal(invalidatedByPasswordChange.status, 401);

  await UserModel.updateOne({ _id: sessionUser._id }, { $set: { password_changed_at: null, status: 'inactive' } });
  const inactiveToken = authToken({
    id: sessionUser.record_id!,
    email: sessionUser.email,
    role: 'parent',
    name: sessionUser.name,
  });
  const inactiveAccountDenied = await request('/parent/fees/summary', inactiveToken);
  assert.equal(inactiveAccountDenied.status, 403);

  await UserModel.updateOne({ _id: sessionUser._id }, { $set: { status: 'active' } });
  const revokedToken = authToken({
    id: sessionUser.record_id!,
    email: sessionUser.email,
    role: 'parent',
    name: sessionUser.name,
  });
  await revokeToken(revokedToken, Math.floor(Date.now() / 1000) + 3600, 'integration-test');
  const revokedSessionDenied = await request('/parent/fees/summary', revokedToken);
  assert.equal(revokedSessionDenied.status, 401);
});


test('real MongoDB: concurrent parent link and confirmation claims have one owner', async () => {
  const parentA = await UserModel.create({
    record_id: 'CLAIM-PARENT-A',
    email: 'claim.parent.a@example.test',
    password_hash: 'integration-only-hash',
    name: 'Claim Parent A',
    role: 'parent',
    status: 'active',
  });
  const parentB = await UserModel.create({
    record_id: 'CLAIM-PARENT-B',
    email: 'claim.parent.b@example.test',
    password_hash: 'integration-only-hash',
    name: 'Claim Parent B',
    role: 'parent',
    status: 'active',
  });
  const tokenA = authToken({ id: parentA.record_id!, email: parentA.email, role: 'parent', name: parentA.name });
  const tokenB = authToken({ id: parentB.record_id!, email: parentB.email, role: 'parent', name: parentB.name });

  await StudentModel.create([
    {
      record_id: 'CLAIM-STUDENT-DOB',
      admission_no: 'CLAIM-ADM-DOB',
      roll_no: 'CLAIM-01',
      full_name: 'Claim Student DOB',
      father_name: 'Shared Guardian',
      dob: '2012-04-05',
      gender: 'Male',
      class_name: 'Class 4',
      section: 'A',
      academic_status: 'Active',
    },
    {
      record_id: 'CLAIM-STUDENT-CONFIRM',
      admission_no: 'CLAIM-ADM-CONFIRM',
      roll_no: 'CLAIM-02',
      full_name: 'Claim Student Confirm',
      father_name: 'Shared Guardian',
      dob: '2013-06-07',
      gender: 'Female',
      class_name: 'Class 5',
      section: 'B',
      academic_status: 'Active',
    },
  ]);

  const dobClaims = await Promise.all([
    request('/parents/link-student', tokenA, {
      method: 'POST',
      body: { admission_no: 'CLAIM-ADM-DOB', dob: '2012-04-05' },
    }),
    request('/parents/link-student', tokenB, {
      method: 'POST',
      body: { admission_no: 'CLAIM-ADM-DOB', dob: '2012-04-05' },
    }),
  ]);
  assert.deepEqual(dobClaims.map(result => result.status).sort((a, b) => a - b), [200, 409]);

  const dobStudent = await StudentModel.findOne({ record_id: 'CLAIM-STUDENT-DOB' }).lean();
  assert.ok(['CLAIM-PARENT-A', 'CLAIM-PARENT-B'].includes(String(dobStudent?.parent_user_id)));
  const dobOwners = await UserModel.countDocuments({
    record_id: { $in: ['CLAIM-PARENT-A', 'CLAIM-PARENT-B'] },
    linked_student_ids: 'CLAIM-STUDENT-DOB',
  });
  assert.equal(dobOwners, 1);

  const confirmClaims = await Promise.all([
    request('/parents/confirm-link-child', tokenA, {
      method: 'POST',
      body: { student_id: 'CLAIM-STUDENT-CONFIRM', father_name: 'Shared Guardian' },
    }),
    request('/parents/confirm-link-child', tokenB, {
      method: 'POST',
      body: { student_id: 'CLAIM-STUDENT-CONFIRM', father_name: 'Shared Guardian' },
    }),
  ]);
  assert.deepEqual(confirmClaims.map(result => result.status).sort((a, b) => a - b), [200, 409]);

  const confirmedStudent = await StudentModel.findOne({ record_id: 'CLAIM-STUDENT-CONFIRM' }).lean();
  assert.ok(['CLAIM-PARENT-A', 'CLAIM-PARENT-B'].includes(String(confirmedStudent?.parent_user_id)));
  const confirmedOwners = await UserModel.countDocuments({
    record_id: { $in: ['CLAIM-PARENT-A', 'CLAIM-PARENT-B'] },
    linked_student_ids: 'CLAIM-STUDENT-CONFIRM',
  });
  assert.equal(confirmedOwners, 1);
});


test('real MongoDB: concurrent public parent signup cannot overwrite a child claim', async () => {
  await StudentModel.create({
    record_id: 'SIGNUP-CLAIM-STUDENT',
    admission_no: 'SIGNUP-CLAIM-ADM',
    roll_no: 'SIGNUP-01',
    full_name: 'Signup Claim Student',
    father_name: 'Signup Guardian',
    dob: '2014-08-09',
    gender: 'Male',
    class_name: 'Class 3',
    section: 'A',
    academic_status: 'Active',
  });

  const signup = (email: string, fullName: string) => request('/auth/register-parent', '', {
    method: 'POST',
    body: {
      full_name: fullName,
      email,
      password: 'IntegrationPass123!',
      confirm_password: 'IntegrationPass123!',
      child_admission_no: 'SIGNUP-CLAIM-ADM',
      child_dob: '2014-08-09',
    },
  });

  const attempts = await Promise.all([
    signup('signup.claim.a@example.test', 'Signup Parent A'),
    signup('signup.claim.b@example.test', 'Signup Parent B'),
  ]);
  assert.deepEqual(attempts.map(result => result.status).sort((a, b) => a - b), [201, 409]);

  const createdUsers = await UserModel.find({
    email: { $in: ['signup.claim.a@example.test', 'signup.claim.b@example.test'] },
  }).lean();
  assert.equal(createdUsers.length, 1);
  assert.equal(createdUsers[0].role, 'parent');
  assert.deepEqual(createdUsers[0].linked_student_ids, ['SIGNUP-CLAIM-STUDENT']);

  const claimedStudent = await StudentModel.findOne({ record_id: 'SIGNUP-CLAIM-STUDENT' }).lean();
  assert.equal(claimedStudent?.parent_user_id, createdUsers[0].record_id);
  const parentRecords = await ParentModel.countDocuments({ user_id: createdUsers[0].record_id });
  assert.equal(parentRecords, 1);
});


test('real MongoDB: concurrent duplicate deposit slip submissions return one success and one conflict', async () => {
  const parent = await UserModel.create({
    record_id: 'DUP-SLIP-PARENT',
    email: 'duplicate.slip.parent@example.test',
    password_hash: 'integration-only-hash',
    name: 'Duplicate Slip Parent',
    role: 'parent',
    status: 'active',
    linked_id: 'DUP-SLIP-STUDENT',
    linked_student_ids: ['DUP-SLIP-STUDENT'],
  });
  await StudentModel.create({
    record_id: 'DUP-SLIP-STUDENT',
    admission_no: 'DUP-SLIP-ADM',
    roll_no: 'DUP-01',
    full_name: 'Duplicate Slip Student',
    father_name: parent.name,
    gender: 'Male',
    class_name: 'Class 2',
    section: 'A',
    parent_user_id: parent.record_id,
    academic_status: 'Active',
  });
  await FeeModel.create({
    voucher_id: 'DUP-SLIP-VOUCHER',
    student_id: 'DUP-SLIP-STUDENT',
    student_name: 'Duplicate Slip Student',
    class_name: 'Class 2',
    fee_month: 'December',
    year: 2026,
    total_amount: 5000,
    paid_amount: 0,
    pending_amount: 5000,
    due_date: '2026-12-31',
    status: 'Unpaid',
    payment_history: [],
  });

  const token = authToken({
    id: parent.record_id!,
    email: parent.email,
    role: 'parent',
    name: parent.name,
    linked_student_ids: ['DUP-SLIP-STUDENT'],
  });
  const submit = () => request('/parent/payments/initiate', token, {
    method: 'POST',
    body: {
      fee_id: 'DUP-SLIP-VOUCHER',
      student_id: 'DUP-SLIP-STUDENT',
      amount: 5000,
      method: 'Bank Deposit',
      bank_name: 'Integration Test Bank',
      deposit_date: '2026-11-13',
      deposit_slip_ref: 'DUPLICATE-SLIP-CONCURRENT-1',
    },
  });

  const attempts = await Promise.all([submit(), submit()]);
  assert.deepEqual(attempts.map(result => result.status).sort((a, b) => a - b), [201, 409]);
  const ledgerEntries = await FeePaymentModel.find({
    transaction_id: 'DUPLICATE-SLIP-CONCURRENT-1',
  }).lean();
  assert.equal(ledgerEntries.length, 1);
  assert.equal(ledgerEntries[0].status, 'Pending Verification');
  assert.equal(ledgerEntries[0].verification_status, 'Pending');

  const fee = await FeeModel.findOne({ voucher_id: 'DUP-SLIP-VOUCHER' }).lean();
  assert.equal(fee?.paid_amount, 0);
  assert.equal(fee?.pending_amount, 5000);
  assert.equal(fee?.payment_history.length, 0);
});

test('real MongoDB: failed approval releases its lock and can be safely retried after voucher correction', async () => {
  const admin = await UserModel.findOne({ email: 'admin.integration@example.test' }).lean();
  const parent = await UserModel.findOne({ email: 'parent.integration@example.test' }).lean();
  assert.ok(admin);
  assert.ok(parent);

  await StudentModel.create({
    record_id: 'RECOVERY-STUDENT-1',
    admission_no: 'RECOVERY-ADM-1',
    roll_no: 'REC-01',
    full_name: 'Recovery Integration Student',
    father_name: parent.name,
    gender: 'Male',
    class_name: 'Class 7',
    section: 'A',
    parent_user_id: parent.record_id,
    academic_status: 'Active',
  });
  await FeeModel.create({
    voucher_id: 'RECOVERY-VOUCHER-1',
    student_id: 'RECOVERY-STUDENT-1',
    student_name: 'Recovery Integration Student',
    class_name: 'Class 7',
    fee_month: 'December',
    year: 2026,
    total_amount: 1000,
    paid_amount: 0,
    pending_amount: 1000,
    due_date: '2026-12-31',
    status: 'Unpaid',
    payment_history: [],
  });
  const payment = await FeePaymentModel.create({
    fee_id: 'RECOVERY-VOUCHER-1',
    student_id: 'RECOVERY-STUDENT-1',
    payment_reference: 'PAY-RECOVERY-RETRY-1',
    receipt_no: '',
    date: '2026-11-13',
    amount: 1500,
    method: 'Bank Deposit',
    status: 'Pending Verification',
    verification_status: 'Pending',
    parent_user_id: parent.record_id,
    student_name: 'Recovery Integration Student',
  });
  const adminToken = authToken({
    id: admin.record_id!,
    email: admin.email,
    role: 'super_admin',
    name: admin.name,
  });

  const rejectedForBalance = await request(`/admin/payments/${payment._id}/approve`, adminToken, {
    method: 'POST',
    body: {},
  });
  assert.equal(rejectedForBalance.status, 400);
  let storedPayment = await FeePaymentModel.findById(payment._id).lean();
  let storedFee = await FeeModel.findOne({ voucher_id: 'RECOVERY-VOUCHER-1' }).lean();
  assert.equal(storedPayment?.status, 'Pending Verification');
  assert.equal(storedPayment?.verification_status, 'Pending');
  assert.equal(storedFee?.paid_amount, 0);
  assert.equal(storedFee?.pending_amount, 1000);
  assert.equal(storedFee?.payment_history.length, 0);

  // A legitimate voucher correction makes the pending payment approvable.
  await FeeModel.updateOne(
    { voucher_id: 'RECOVERY-VOUCHER-1' },
    { $set: { total_amount: 2000, pending_amount: 2000 } }
  );
  const retried = await request(`/admin/payments/${payment._id}/approve`, adminToken, {
    method: 'POST',
    body: {},
  });
  assert.equal(retried.status, 200, JSON.stringify(retried.body));
  assert.equal(retried.body.payment.status, 'Paid');
  assert.ok(retried.body.receipt_no);

  storedPayment = await FeePaymentModel.findById(payment._id).lean();
  storedFee = await FeeModel.findOne({ voucher_id: 'RECOVERY-VOUCHER-1' }).lean();
  assert.equal(storedPayment?.status, 'Paid');
  assert.equal(storedPayment?.verification_status, 'Verified');
  assert.equal(storedPayment?.receipt_no, retried.body.receipt_no);
  assert.equal(storedFee?.paid_amount, 1500);
  assert.equal(storedFee?.pending_amount, 500);
  assert.equal(storedFee?.payment_history.length, 1);

  const duplicateRetry = await request(`/admin/payments/${payment._id}/approve`, adminToken, {
    method: 'POST',
    body: {},
  });
  assert.equal(duplicateRetry.status, 409);
  storedFee = await FeeModel.findOne({ voucher_id: 'RECOVERY-VOUCHER-1' }).lean();
  assert.equal(storedFee?.paid_amount, 1500);
  assert.equal(storedFee?.payment_history.length, 1);
});


test('real MongoDB: teacher dashboards and attendance are scoped to exact assigned class sections', async () => {
  const teacherUser = await UserModel.create({
    record_id: 'TEACHER-SCOPE-USER-1',
    email: 'teacher.scope@example.test',
    password_hash: 'integration-only-hash',
    name: 'Scoped Teacher',
    role: 'teacher',
    status: 'active',
    linked_id: 'TEACHER-SCOPE-PROFILE-1',
  });
  await TeacherModel.create({
    record_id: 'TEACHER-SCOPE-PROFILE-1',
    user_id: teacherUser.record_id,
    name: 'Scoped Teacher',
    subject: 'Mathematics',
    classes: ['ScopeClass-Regression-5'],
    status: 'Active',
    email: teacherUser.email,
  });
  await TeacherAssignmentModel.create({
    record_id: 'TEACHER-SCOPE-ASG-1',
    teacher_id: 'TEACHER-SCOPE-PROFILE-1',
    teacher_name: 'Scoped Teacher',
    class_name: 'ScopeClass-Regression-5',
    section: 'A',
    subject: 'Mathematics',
    academic_session: '2026-2027',
  });

  await StudentModel.create([
    {
      record_id: 'TEACHER-SCOPE-STUDENT-A',
      admission_no: 'TEACHER-SCOPE-ADM-A',
      roll_no: 'SCOPE-A',
      full_name: 'Assigned Section Student',
      father_name: 'Scope Guardian',
      gender: 'Male',
      class_name: 'ScopeClass-Regression-5',
      section: 'A',
      academic_status: 'Active',
    },
    {
      record_id: 'TEACHER-SCOPE-STUDENT-B',
      admission_no: 'TEACHER-SCOPE-ADM-B',
      roll_no: 'SCOPE-B',
      full_name: 'Unassigned Section Student',
      father_name: 'Scope Guardian',
      gender: 'Female',
      class_name: 'ScopeClass-Regression-5',
      section: 'B',
      academic_status: 'Active',
    },
    {
      record_id: 'TEACHER-SCOPE-STUDENT-10',
      admission_no: 'TEACHER-SCOPE-ADM-10',
      roll_no: 'SCOPE-10',
      full_name: 'Different Class Student',
      father_name: 'Scope Guardian',
      gender: 'Male',
      class_name: 'ScopeClass-Regression-10',
      section: 'A',
      academic_status: 'Active',
    },
  ]);

  const today = new Date().toISOString().split('T')[0];
  await AttendanceModel.create([
    {
      record_id: 'TEACHER-SCOPE-ATT-A',
      student_id: 'TEACHER-SCOPE-STUDENT-A',
      student_name: 'Assigned Section Student',
      class_name: 'ScopeClass-Regression-5',
      section: 'A',
      date: today,
      status: 'Present',
      marked_by: 'Integration Fixture',
    },
    {
      record_id: 'TEACHER-SCOPE-ATT-B',
      student_id: 'TEACHER-SCOPE-STUDENT-B',
      student_name: 'Unassigned Section Student',
      class_name: 'ScopeClass-Regression-5',
      section: 'B',
      date: today,
      status: 'Absent',
      marked_by: 'Integration Fixture',
    },
    {
      record_id: 'TEACHER-SCOPE-ATT-10',
      student_id: 'TEACHER-SCOPE-STUDENT-10',
      student_name: 'Different Class Student',
      class_name: 'ScopeClass-Regression-10',
      section: 'A',
      date: today,
      status: 'Absent',
      marked_by: 'Integration Fixture',
    },
  ]);

  const teacherToken = authToken({
    id: teacherUser.record_id!,
    email: teacherUser.email,
    role: 'teacher',
    name: teacherUser.name,
    linked_id: 'TEACHER-SCOPE-PROFILE-1',
  });

  const teacherAiOverview = await request('/teacher/ai/query', teacherToken, {
    method: 'POST',
    body: { prompt: 'How many students are enrolled?' },
  });
  assert.equal(teacherAiOverview.status, 200, JSON.stringify(teacherAiOverview.body));
  assert.match(teacherAiOverview.body.text, /Total Students Across Your Classes:\*\* \*\*1\*\*/);
  assert.doesNotMatch(teacherAiOverview.body.text, /Unassigned Section Student|Different Class Student/);

  const assignedStudentAiAction = await request('/teacher/ai/query', teacherToken, {
    method: 'POST',
    body: { prompt: 'Mark Absent for Assigned Section Student' },
  });
  assert.equal(assignedStudentAiAction.status, 200, JSON.stringify(assignedStudentAiAction.body));
  assert.equal(assignedStudentAiAction.body.requiresConfirmation, true);
  assert.equal(assignedStudentAiAction.body.pendingAction.payload.student_id, 'TEACHER-SCOPE-STUDENT-A');

  const unassignedStudentAiAction = await request('/teacher/ai/query', teacherToken, {
    method: 'POST',
    body: { prompt: 'Mark Absent for Unassigned Section Student' },
  });
  assert.equal(unassignedStudentAiAction.status, 200, JSON.stringify(unassignedStudentAiAction.body));
  assert.notEqual(unassignedStudentAiAction.body.requiresConfirmation, true);
  assert.doesNotMatch(unassignedStudentAiAction.body.text, /Unassigned Section Student/);

  const teacherAiLowAttendance = await request('/teacher/ai/query', teacherToken, {
    method: 'POST',
    body: { prompt: 'Show attendance today' },
  });
  assert.equal(teacherAiLowAttendance.status, 200, JSON.stringify(teacherAiLowAttendance.body));
  assert.match(teacherAiLowAttendance.body.text, /100%/);
  assert.doesNotMatch(teacherAiLowAttendance.body.text, /Unassigned Section Student|Different Class Student/);

  const unconfirmedAiAttendance = await request('/teacher/ai/execute-action', teacherToken, {
    method: 'POST',
    body: {
      actionType: 'MARK_ATTENDANCE',
      confirmed: false,
      payload: { student_id: 'TEACHER-SCOPE-STUDENT-A', section: 'A', date: today, status: 'Absent' },
    },
  });
  assert.equal(unconfirmedAiAttendance.status, 400);
  assert.equal(
    (await AttendanceModel.findOne({ student_id: 'TEACHER-SCOPE-STUDENT-A', date: today }).lean())?.status,
    'Present'
  );

  const wrongSectionAiAttendance = await request('/teacher/ai/execute-action', teacherToken, {
    method: 'POST',
    body: {
      actionType: 'MARK_ATTENDANCE',
      confirmed: true,
      payload: { student_id: 'TEACHER-SCOPE-STUDENT-A', section: 'B', date: today, status: 'Absent' },
    },
  });
  assert.equal(wrongSectionAiAttendance.status, 403);

  const confirmedAiAttendance = await request('/teacher/ai/execute-action', teacherToken, {
    method: 'POST',
    body: {
      actionType: 'MARK_ATTENDANCE',
      confirmed: true,
      payload: { student_id: 'TEACHER-SCOPE-STUDENT-A', section: 'A', date: today, status: 'Present' },
    },
  });
  assert.equal(confirmedAiAttendance.status, 200, JSON.stringify(confirmedAiAttendance.body));
  assert.equal(
    (await AttendanceModel.findOne({ student_id: 'TEACHER-SCOPE-STUDENT-A', date: today }).lean())?.status,
    'Present'
  );

  const wrongSectionAiMarks = await request('/teacher/ai/execute-action', teacherToken, {
    method: 'POST',
    body: {
      actionType: 'RECORD_MARKS',
      confirmed: true,
      payload: {
        student_id: 'TEACHER-SCOPE-STUDENT-B',
        exam_id: 'AI-SCOPE-TEST-EXAM',
        subject_name: 'Mathematics',
        total_marks: 100,
        obtained_marks: 80,
      },
    },
  });
  assert.equal(wrongSectionAiMarks.status, 403);
  assert.equal(await ResultModel.countDocuments({ exam_id: 'AI-SCOPE-TEST-EXAM' }), 0);

  const wrongSubjectAiMarks = await request('/teacher/ai/execute-action', teacherToken, {
    method: 'POST',
    body: {
      actionType: 'RECORD_MARKS',
      confirmed: true,
      payload: {
        student_id: 'TEACHER-SCOPE-STUDENT-A',
        exam_id: 'AI-SCOPE-TEST-EXAM',
        subject_name: 'Science',
        total_marks: 100,
        obtained_marks: 80,
      },
    },
  });
  assert.equal(wrongSubjectAiMarks.status, 403);
  assert.equal(await ResultModel.countDocuments({ exam_id: 'AI-SCOPE-TEST-EXAM' }), 0);

  const confirmedAiMarks = await request('/teacher/ai/execute-action', teacherToken, {
    method: 'POST',
    body: {
      actionType: 'RECORD_MARKS',
      confirmed: true,
      payload: {
        student_id: 'TEACHER-SCOPE-STUDENT-A',
        exam_id: 'AI-SCOPE-TEST-EXAM',
        exam_title: 'AI Scope Test',
        subject_name: 'Mathematics',
        total_marks: 100,
        obtained_marks: 80,
      },
    },
  });
  assert.equal(confirmedAiMarks.status, 200, JSON.stringify(confirmedAiMarks.body));
  assert.equal(await ResultModel.countDocuments({
    exam_id: 'AI-SCOPE-TEST-EXAM',
    student_id: 'TEACHER-SCOPE-STUDENT-A',
  }), 1);

  const stats = await request('/dashboard/stats', teacherToken);
  assert.equal(stats.status, 200, JSON.stringify(stats.body));
  assert.equal(stats.body.totalStudents, 1);
  assert.equal(stats.body.totalTeachers, 0);
  assert.equal(stats.body.totalParents, 0);
  assert.equal(stats.body.totalClasses, 1);
  assert.equal(stats.body.totalSections, 1);
  assert.equal(stats.body.todayMarked, 1);
  assert.equal(stats.body.presentToday, 1);
  assert.equal(stats.body.absentToday, 0);
  assert.equal(stats.body.totalPendingFee, 0);
  assert.deepEqual(stats.body.recentFees, []);

  const teacherDashboard = await request('/teacher/dashboard', teacherToken);
  assert.equal(teacherDashboard.status, 200, JSON.stringify(teacherDashboard.body));
  assert.equal(teacherDashboard.body.totalStudents, 1);
  assert.deepEqual(
    teacherDashboard.body.recentActivity.attendance.map((entry: any) => entry.student_id),
    ['TEACHER-SCOPE-STUDENT-A']
  );

  const studentList = await request('/students', teacherToken);
  assert.equal(studentList.status, 200);
  assert.deepEqual(studentList.body.map((student: any) => student.id), ['TEACHER-SCOPE-STUDENT-A']);

  const attendanceList = await request('/attendance', teacherToken);
  assert.equal(attendanceList.status, 200);
  assert.deepEqual(
    attendanceList.body.map((entry: any) => entry.student_id).sort(),
    ['TEACHER-SCOPE-STUDENT-A']
  );

  const deniedAttendanceWrite = await request('/teacher/attendance', teacherToken, {
    method: 'POST',
    body: {
      date: today,
      class_name: 'ScopeClass-Regression-5',
      section: 'B',
      records: [{ student_id: 'TEACHER-SCOPE-STUDENT-B', status: 'Present' }],
    },
  });
  assert.equal(deniedAttendanceWrite.status, 403);
  const unassignedAttendance = await AttendanceModel.findOne({ student_id: 'TEACHER-SCOPE-STUDENT-B', date: today }).lean();
  assert.equal(unassignedAttendance?.status, 'Absent');

  const allowedAttendanceWrite = await request('/teacher/attendance', teacherToken, {
    method: 'POST',
    body: {
      date: today,
      class_name: 'ScopeClass-Regression-5',
      section: 'A',
      records: [{ student_id: 'TEACHER-SCOPE-STUDENT-A', status: 'Late' }],
    },
  });
  assert.equal(allowedAttendanceWrite.status, 200, JSON.stringify(allowedAttendanceWrite.body));
  const updatedAttendance = await AttendanceModel.findOne({ student_id: 'TEACHER-SCOPE-STUDENT-A', date: today }).lean();
  assert.equal(updatedAttendance?.status, 'Late');

  const deniedGenericBatchAttendance = await request('/attendance/batch', teacherToken, {
    method: 'POST',
    body: {
      date: today,
      records: [{
        student_id: 'TEACHER-SCOPE-STUDENT-B',
        class_name: 'ScopeClass-Regression-5',
        section: 'B',
        status: 'Present',
      }],
    },
  });
  assert.equal(deniedGenericBatchAttendance.status, 403);
  const unchangedGenericBatchAttendance = await AttendanceModel.findOne({
    student_id: 'TEACHER-SCOPE-STUDENT-B',
    date: today,
  }).lean();
  assert.equal(unchangedGenericBatchAttendance?.status, 'Absent');

  const deniedAdmissionsList = await request('/admissions', teacherToken);
  assert.equal(deniedAdmissionsList.status, 403);
  const deniedAdmissionStatusChange = await request('/admissions/ADMISSION-DOES-NOT-MATTER/status', teacherToken, {
    method: 'PUT',
    body: { status: 'Approved' },
  });
  assert.equal(deniedAdmissionStatusChange.status, 403);

  const exam = await ExamModel.create({
    title: 'Teacher Scope Regression Exam',
    term: 'Term 1',
    academic_year: '2026-2027',
    start_date: today,
    end_date: today,
    classes: ['ScopeClass-Regression-5'],
    status: 'Ongoing',
  });
  const examId = exam._id.toString();

  const wrongSectionMarks = await request('/results', teacherToken, {
    method: 'POST',
    body: {
      exam_id: examId,
      student_id: 'TEACHER-SCOPE-STUDENT-B',
      subjects: [{ subject_name: 'Mathematics', total_marks: 100, obtained_marks: 85 }],
    },
  });
  assert.equal(wrongSectionMarks.status, 403);
  assert.equal(await ResultModel.countDocuments({ exam_id: examId, student_id: 'TEACHER-SCOPE-STUDENT-B' }), 0);

  const wrongSubjectMarks = await request('/results', teacherToken, {
    method: 'POST',
    body: {
      exam_id: examId,
      student_id: 'TEACHER-SCOPE-STUDENT-A',
      subjects: [{ subject_name: 'Science', total_marks: 100, obtained_marks: 85 }],
    },
  });
  assert.equal(wrongSubjectMarks.status, 403);
  assert.equal(await ResultModel.countDocuments({ exam_id: examId, student_id: 'TEACHER-SCOPE-STUDENT-A' }), 0);

  const allowedMarks = await request('/results', teacherToken, {
    method: 'POST',
    body: {
      exam_id: examId,
      student_id: 'TEACHER-SCOPE-STUDENT-A',
      subjects: [{ subject_name: 'Mathematics', total_marks: 100, obtained_marks: 85 }],
    },
  });
  assert.equal(allowedMarks.status, 201, JSON.stringify(allowedMarks.body));
  assert.equal(allowedMarks.body.subjects[0].subject_name, 'Mathematics');

  const unassignedSectionResult = await ResultModel.create({
    record_id: 'TEACHER-SCOPE-RESULT-B',
    exam_id: examId,
    exam_title: 'Teacher Scope Regression Exam',
    student_id: 'TEACHER-SCOPE-STUDENT-B',
    student_name: 'Unassigned Section Student',
    class_name: 'ScopeClass-Regression-5',
    section: 'B',
    subjects: [{ subject_name: 'Mathematics', total_marks: 100, obtained_marks: 80, grade: 'A' }],
    total_marks: 100,
    obtained_marks: 80,
    percentage: 80,
    overall_grade: 'A',
    published: true,
  });

  const deniedDelete = await request('/results/TEACHER-SCOPE-RESULT-B', teacherToken, { method: 'DELETE' });
  assert.equal(deniedDelete.status, 403);
  const deniedPublish = await request('/results/TEACHER-SCOPE-RESULT-B/publish', teacherToken, {
    method: 'PATCH',
    body: { published: false },
  });
  assert.equal(deniedPublish.status, 403);
  const protectedResult = await ResultModel.findById(unassignedSectionResult._id).lean();
  assert.ok(protectedResult);
  assert.equal(protectedResult?.published, true);

  const deniedFeeCreation = await request('/fees', teacherToken, {
    method: 'POST',
    body: { student_id: 'TEACHER-SCOPE-STUDENT-A', fee_month: 'December', year: 2026, tuition_fee: 1000 },
  });
  assert.equal(deniedFeeCreation.status, 403);

  const deniedAdminAi = await request('/admin/ai/query', teacherToken, {
    method: 'POST',
    body: { prompt: 'Show all school fee records' },
  });
  assert.equal(deniedAdminAi.status, 403);
  const deniedAssignmentManagement = await request('/admin/teacher-assignments', teacherToken);
  assert.equal(deniedAssignmentManagement.status, 403);
  const deniedTeacherCreation = await request('/teachers', teacherToken, {
    method: 'POST',
    body: { name: 'Unauthorized Teacher', qualification: 'MSc', subject: 'Physics' },
  });
  assert.equal(deniedTeacherCreation.status, 403);

  const admin = await UserModel.findOne({ email: 'admin.integration@example.test' }).lean();
  assert.ok(admin);
  const adminToken = authToken({
    id: admin.record_id!,
    email: admin.email,
    role: 'super_admin',
    name: admin.name,
  });

  const createdStudent = await request('/students', adminToken, {
    method: 'POST',
    body: {
      admission_no: 'ADMIN-WORKFLOW-ADM-1',
      roll_no: 'ADMIN-WORKFLOW-01',
      full_name: 'Admin Workflow Student',
      father_name: 'Admin Workflow Guardian',
      gender: 'Female',
      class_name: 'Admin Workflow Class',
      section: 'A',
      academic_status: 'Active',
    },
  });
  assert.equal(createdStudent.status, 201, JSON.stringify(createdStudent.body));
  assert.equal(createdStudent.body.admission_no, 'ADMIN-WORKFLOW-ADM-1');
  assert.ok(await StudentModel.findOne({ admission_no: 'ADMIN-WORKFLOW-ADM-1' }));

  const createdTeacher = await request('/teachers', adminToken, {
    method: 'POST',
    body: {
      name: 'Admin Workflow Teacher',
      qualification: 'MSc Mathematics',
      subject: 'Mathematics',
      classes: ['Admin Workflow Class'],
      contact_no: '03000000001',
    },
  });
  assert.equal(createdTeacher.status, 201, JSON.stringify(createdTeacher.body));
  assert.equal(createdTeacher.body.teacher.name, 'Admin Workflow Teacher');
  assert.ok(await TeacherModel.findOne({ record_id: createdTeacher.body.teacher.id }));

  const issuedVoucher = await request('/fees', adminToken, {
    method: 'POST',
    body: {
      student_id: createdStudent.body.id,
      fee_month: 'December',
      year: 2026,
      tuition_fee: 2500,
      due_date: '2026-12-31',
    },
  });
  assert.equal(issuedVoucher.status, 201, JSON.stringify(issuedVoucher.body));
  assert.equal(issuedVoucher.body.total_amount, 2500);
  assert.equal(issuedVoucher.body.pending_amount, 2500);
});


test('real MongoDB: finance reports, expense CRUD, and idempotent payroll payments are enforced', async () => {
  const admin = await UserModel.create({
    record_id: 'FINANCE-INTEGRATION-ADMIN',
    email: 'finance.admin@example.test',
    password_hash: 'integration-only-hash',
    name: 'Finance Integration Admin',
    role: 'super_admin',
    status: 'active',
  });
  const teacher = await UserModel.create({
    record_id: 'FINANCE-INTEGRATION-TEACHER-USER',
    email: 'finance.teacher@example.test',
    password_hash: 'integration-only-hash',
    name: 'Finance Integration Teacher',
    role: 'teacher',
    status: 'active',
  });
  const staff = await TeacherModel.create({
    record_id: 'FINANCE-INTEGRATION-STAFF',
    name: 'Finance Integration Teacher',
    subject: 'Mathematics',
    status: 'Active',
    contact_no: '03000000009',
  });
  const adminToken = authToken({ id: admin.record_id!, email: admin.email, role: 'super_admin', name: admin.name });
  const teacherToken = authToken({ id: teacher.record_id!, email: teacher.email, role: 'teacher', name: teacher.name });

  const teacherFinanceDenied = await request('/finance/expenses', teacherToken);
  assert.equal(teacherFinanceDenied.status, 403);

  await FeePaymentModel.create([
    {
      fee_id: 'FINANCE-COLLECTION-VERIFIED-FEE',
      student_id: 'FINANCE-COLLECTION-STUDENT',
      payment_reference: 'FINANCE-COLLECTION-VERIFIED',
      receipt_no: 'FINANCE-REC-VERIFIED',
      date: '2026-11-13',
      amount: 2400,
      method: 'Cash',
      status: 'Paid',
      verification_status: 'Verified',
      student_name: 'Finance Collection Student',
      class_name: 'Finance Integration Class',
      fee_month: 'November',
      year: 2026,
    },
    {
      fee_id: 'FINANCE-COLLECTION-PENDING-FEE',
      student_id: 'FINANCE-COLLECTION-STUDENT',
      payment_reference: 'FINANCE-COLLECTION-PENDING',
      receipt_no: 'FINANCE-REC-PENDING',
      date: '2026-11-13',
      amount: 900,
      method: 'Cash',
      status: 'Pending Verification',
      verification_status: 'Pending',
      student_name: 'Finance Collection Student',
      class_name: 'Finance Integration Class',
      fee_month: 'November',
      year: 2026,
    },
  ]);
  const verifiedCollections = await request('/finance/collections?month=2026-11&class_name=Finance%20Integration%20Class', adminToken);
  assert.equal(verifiedCollections.status, 200);
  assert.deepEqual(verifiedCollections.body.map((row: any) => row.receipt_no), ['FINANCE-REC-VERIFIED']);
  const invalidCollectionMonth = await request('/finance/collections?month=2026-13', adminToken);
  assert.equal(invalidCollectionMonth.status, 400);

  const invalidExpense = await request('/finance/expenses', adminToken, {
    method: 'POST',
    body: { title: 'Invalid date', category: 'Supplies', amount: 100, expense_date: '2026-02-30', payment_method: 'Cash' },
  });
  assert.equal(invalidExpense.status, 400);
  const createdExpense = await request('/finance/expenses', adminToken, {
    method: 'POST',
    body: { title: 'Integration Supplies', category: 'Supplies', amount: 1250.25, expense_date: '2026-11-13', payment_method: 'Cash' },
  });
  assert.equal(createdExpense.status, 201, JSON.stringify(createdExpense.body));
  assert.equal(createdExpense.body.amount, 1250.25);
  const updatedExpense = await request(`/finance/expenses/${encodeURIComponent(createdExpense.body.id)}`, adminToken, {
    method: 'PUT',
    body: { amount: 1750.75 },
  });
  assert.equal(updatedExpense.status, 200);
  assert.equal(updatedExpense.body.amount, 1750.75);
  assert.equal((await request('/finance/expenses?from=2026-02-30', adminToken)).status, 400);
  assert.equal((await request('/finance/expenses?from=2026-11-30&to=2026-11-01', adminToken)).status, 400);
  const listedExpenses = await request('/finance/expenses?from=2026-11-01&to=2026-11-30', adminToken);
  assert.equal(listedExpenses.status, 200);
  assert.ok(listedExpenses.body.some((row: any) => row.id === createdExpense.body.id));
  const deletedExpense = await request(`/finance/expenses/${encodeURIComponent(createdExpense.body.id)}`, adminToken, { method: 'DELETE' });
  assert.equal(deletedExpense.status, 200);
  assert.equal(await ExpenseModel.countDocuments({ record_id: createdExpense.body.id }), 0);

  const invalidYear = await request('/finance/payroll?year=20xx', adminToken);
  const invalidMonth = await request('/finance/payroll?month=13', adminToken);
  const invalidStatus = await request('/finance/payroll?status=Everything', adminToken);
  assert.equal(invalidYear.status, 400);
  assert.equal(invalidMonth.status, 400);
  assert.equal(invalidStatus.status, 400);

  const payroll = await request('/finance/payroll', adminToken, {
    method: 'POST',
    body: {
      staff_id: staff.record_id,
      staff_name: 'Untrusted Name',
      designation: 'Untrusted Designation',
      salary_month: 11,
      salary_year: 2026,
      basic_salary: 50000,
      allowances: 5000,
      deductions: 5000,
    },
  });
  assert.equal(payroll.status, 201, JSON.stringify(payroll.body));
  assert.equal(payroll.body.staff_name, 'Finance Integration Teacher');
  assert.equal(payroll.body.designation, 'Mathematics');
  assert.equal(payroll.body.net_salary, 50000);
  const payrollId = payroll.body.id as string;

  const missingKey = await request(`/finance/payroll/${encodeURIComponent(payrollId)}/payment`, adminToken, {
    method: 'POST',
    body: { amount: 20000, payment_date: '2026-11-13', payment_method: 'Bank Transfer' },
  });
  assert.equal(missingKey.status, 400);

  const paymentPayload = {
    amount: 20000,
    payment_date: '2026-11-13',
    payment_method: 'Bank Transfer',
    idempotency_key: 'finance-integration-payment-1',
  };
  const firstPayment = await request(`/finance/payroll/${encodeURIComponent(payrollId)}/payment`, adminToken, { method: 'POST', body: paymentPayload });
  assert.equal(firstPayment.status, 200, JSON.stringify(firstPayment.body));
  assert.equal(firstPayment.body.paid_amount, 20000);
  const duplicatePayment = await request(`/finance/payroll/${encodeURIComponent(payrollId)}/payment`, adminToken, { method: 'POST', body: paymentPayload });
  assert.equal(duplicatePayment.status, 409);
  const afterDuplicate = await PayrollModel.findOne({ record_id: payrollId }).lean();
  assert.equal(afterDuplicate?.paid_amount, 20000);
  assert.equal(afterDuplicate?.payment_history.length, 1);

  const finalPayment = await request(`/finance/payroll/${encodeURIComponent(payrollId)}/payment`, adminToken, {
    method: 'POST',
    body: { amount: 30000, payment_date: '2026-11-13', payment_method: 'Bank Transfer', idempotency_key: 'finance-integration-payment-2' },
  });
  assert.equal(finalPayment.status, 200);
  assert.equal(finalPayment.body.paid_amount, 50000);
  assert.equal(finalPayment.body.status, 'Paid');
  const replayAfterFullPayment = await request(`/finance/payroll/${encodeURIComponent(payrollId)}/payment`, adminToken, {
    method: 'POST',
    body: paymentPayload,
  });
  assert.equal(replayAfterFullPayment.status, 409);

  const concurrentPayroll = await request('/finance/payroll', adminToken, {
    method: 'POST',
    body: {
      staff_id: staff.record_id,
      staff_name: staff.name,
      designation: staff.subject,
      salary_month: 12,
      salary_year: 2026,
      basic_salary: 10000,
      allowances: 0,
      deductions: 0,
    },
  });
  assert.equal(concurrentPayroll.status, 201);
  const concurrentId = concurrentPayroll.body.id as string;
  const concurrentPayments = await Promise.all([
    request(`/finance/payroll/${encodeURIComponent(concurrentId)}/payment`, adminToken, {
      method: 'POST',
      body: { amount: 6000, payment_date: '2026-12-13', payment_method: 'Cash', idempotency_key: 'finance-concurrent-payment-a' },
    }),
    request(`/finance/payroll/${encodeURIComponent(concurrentId)}/payment`, adminToken, {
      method: 'POST',
      body: { amount: 6000, payment_date: '2026-12-13', payment_method: 'Cash', idempotency_key: 'finance-concurrent-payment-b' },
    }),
  ]);
  assert.equal(concurrentPayments.filter(result => result.status === 200).length, 1);
  assert.ok(concurrentPayments.every(result => [200, 400, 409].includes(result.status)));
  const concurrentStored = await PayrollModel.findOne({ record_id: concurrentId }).lean();
  assert.equal(concurrentStored?.paid_amount, 6000);
  assert.equal(concurrentStored?.payment_history.length, 1);
});


test('real MongoDB: permission consents are scoped to linked parents and students', async () => {
  const parent = await UserModel.create({
    record_id: 'CONSENT-PARENT-1', email: 'consent.parent@example.test',
    password_hash: 'integration-only-hash', name: 'Consent Parent', role: 'parent',
    phone: '03000000000', status: 'active', linked_id: 'CONSENT-STUDENT-1',
    linked_student_ids: ['CONSENT-STUDENT-1'],
  });
  const admin = await UserModel.create({
    record_id: 'CONSENT-ADMIN-1', email: 'consent.admin@example.test',
    password_hash: 'integration-only-hash', name: 'Consent Admin', role: 'super_admin', status: 'active',
  });
  const studentUser = await UserModel.create({
    record_id: 'CONSENT-STUDENT-USER-1', email: 'consent.student@example.test',
    password_hash: 'integration-only-hash', name: 'Consent Student', role: 'student',
    status: 'active', linked_id: 'CONSENT-STUDENT-1',
  });
  const unrelatedParent = await UserModel.create({
    record_id: 'CONSENT-PARENT-OTHER', email: 'consent.other@example.test',
    password_hash: 'integration-only-hash', name: 'Unrelated Parent', role: 'parent', status: 'active',
  });
  await StudentModel.create({
    record_id: 'CONSENT-STUDENT-1', admission_no: 'CONSENT-ADM-1',
    roll_no: '21', full_name: 'Consent Test Student', father_name: 'Consent Parent',
    gender: 'Female', class_name: 'Class 6', section: 'B', user_id: studentUser.record_id,
    parent_user_id: parent.record_id, academic_status: 'Active',
  });
  const parentToken = authToken({
    id: parent.record_id!, email: parent.email, role: 'parent', name: parent.name,
    linked_id: 'CONSENT-STUDENT-1', linked_student_ids: ['CONSENT-STUDENT-1'],
  });
  const adminToken = authToken({ id: admin.record_id!, email: admin.email, role: 'super_admin', name: admin.name });
  const studentToken = authToken({
    id: studentUser.record_id!, email: studentUser.email, role: 'student', name: studentUser.name,
    linked_id: 'CONSENT-STUDENT-1',
  });
  const unrelatedToken = authToken({
    id: unrelatedParent.record_id!, email: unrelatedParent.email, role: 'parent', name: unrelatedParent.name,
  });
  const plusDays = (days: number) => {
    const date = new Date();
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  };
  const eventDate = plusDays(5);
  const dueDate = plusDays(3);
  const created = await request('/admin/permission-consents', adminToken, {
    method: 'POST',
    body: {
      student_id: 'CONSENT-STUDENT-1', consent_type: 'Trip',
      title: 'Science Museum Visit', description: 'Educational visit with class teacher.',
      event_date: eventDate, due_date: dueDate,
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const originalAuditCreate=(AuditLogModel as any).create;
  (AuditLogModel as any).create=async()=>{throw new Error('simulated pickup review audit failure');};
  try{
    const failedReview=await request('/admin/pickup-contacts/'+encodeURIComponent(created.body.contact.contact_id)+'/review',adminToken,{method:'PATCH',body:{status:'Approved',review_note:'Must roll back.'}});
    assert.equal(failedReview.status,500);
  }finally{(AuditLogModel as any).create=originalAuditCreate;}
  assert.equal((await StudentPickupContactModel.findOne({contact_id:created.body.contact.contact_id}).lean())?.status,'Pending','Failed audit must roll back pickup approval.');
  const consentId = created.body.consent.consent_id as string;
  assert.equal(created.body.consent.status, 'Pending');

  const parentList = await request('/student/permission-consents', parentToken);
  assert.equal(parentList.status, 200);
  assert.ok(parentList.body.consents.some((row: any) => row.consent_id === consentId));

  const studentList = await request('/student/permission-consents', studentToken);
  assert.equal(studentList.status, 200);
  assert.ok(studentList.body.consents.some((row: any) => row.consent_id === consentId));

  const unrelatedList = await request('/student/permission-consents', unrelatedToken);
  assert.equal(unrelatedList.status, 200);
  assert.equal(unrelatedList.body.consents.some((row: any) => row.consent_id === consentId), false);
  const unrelatedResponse = await request('/parent/permission-consents/' + encodeURIComponent(consentId) + '/respond', unrelatedToken, {
    method: 'POST', body: { response: 'Granted', note: 'Not my child' },
  });
  assert.equal(unrelatedResponse.status, 403);

  const parentResponse = await request('/parent/permission-consents/' + encodeURIComponent(consentId) + '/respond', parentToken, {
    method: 'POST', body: { response: 'Granted', note: 'I approve this school visit.' },
  });
  assert.equal(parentResponse.status, 200, JSON.stringify(parentResponse.body));
  assert.equal(parentResponse.body.consent.status, 'Granted');
  assert.equal(parentResponse.body.consent.parent_response_note, 'I approve this school visit.');

  const studentCannotRespond = await request('/parent/permission-consents/' + encodeURIComponent(consentId) + '/respond', studentToken, {
    method: 'POST', body: { response: 'Declined' },
  });
  assert.equal(studentCannotRespond.status, 403);

  const adminList = await request('/admin/permission-consents', adminToken);
  assert.equal(adminList.status, 200);
  const stored = adminList.body.consents.find((row: any) => row.consent_id === consentId);
  assert.equal(stored.status, 'Granted');
  assert.equal(stored.parent_user_id, parent.record_id);
});


test('real MongoDB: behavior records require assigned teachers and admin approval', async () => {
  const parent = await UserModel.create({
    record_id: 'BEHAVIOR-PARENT-1', email: 'behavior.parent@example.test',
    password_hash: 'integration-only-hash', name: 'Behavior Parent', role: 'parent',
    status: 'active', linked_id: 'BEHAVIOR-STUDENT-1', linked_student_ids: ['BEHAVIOR-STUDENT-1'],
  });
  const teacherUser = await UserModel.create({
    record_id: 'BEHAVIOR-TEACHER-USER-1', email: 'behavior.teacher@example.test',
    password_hash: 'integration-only-hash', name: 'Behavior Teacher', role: 'teacher', status: 'active',
    linked_id: 'BEHAVIOR-TEACHER-1',
  });
  const admin = await UserModel.create({
    record_id: 'BEHAVIOR-ADMIN-1', email: 'behavior.admin@example.test',
    password_hash: 'integration-only-hash', name: 'Behavior Admin', role: 'super_admin', status: 'active',
  });
  const studentUser = await UserModel.create({
    record_id: 'BEHAVIOR-STUDENT-USER-1', email: 'behavior.student@example.test',
    password_hash: 'integration-only-hash', name: 'Behavior Student', role: 'student',
    status: 'active', linked_id: 'BEHAVIOR-STUDENT-1',
  });
  const unrelatedParent = await UserModel.create({
    record_id: 'BEHAVIOR-PARENT-OTHER', email: 'behavior.other@example.test',
    password_hash: 'integration-only-hash', name: 'Other Parent', role: 'parent', status: 'active',
  });
  await TeacherModel.create({
    record_id: 'BEHAVIOR-TEACHER-1', user_id: teacherUser.record_id,
    name: 'Behavior Teacher', subject: 'Mathematics', classes: ['Class 6'], status: 'Active',
  });
  await StudentModel.create([
    {
      record_id: 'BEHAVIOR-STUDENT-1', admission_no: 'BEHAVIOR-ADM-1',
      roll_no: '31', full_name: 'Behavior Test Student', father_name: 'Behavior Parent',
      gender: 'Female', class_name: 'Class 6', section: 'B', user_id: studentUser.record_id,
      parent_user_id: parent.record_id, academic_status: 'Active',
    },
    {
      record_id: 'BEHAVIOR-STUDENT-OUTSIDE', admission_no: 'BEHAVIOR-ADM-OUTSIDE',
      roll_no: '32', full_name: 'Outside Class Student', father_name: 'Other Parent',
      gender: 'Male', class_name: 'Class 7', section: 'A', academic_status: 'Active',
    },
  ]);
  const parentToken = authToken({ id: parent.record_id!, email: parent.email, role: 'parent', name: parent.name, linked_id: 'BEHAVIOR-STUDENT-1', linked_student_ids: ['BEHAVIOR-STUDENT-1'] });
  const teacherToken = authToken({ id: teacherUser.record_id!, email: teacherUser.email, role: 'teacher', name: teacherUser.name, linked_id: 'BEHAVIOR-TEACHER-1' });
  const adminToken = authToken({ id: admin.record_id!, email: admin.email, role: 'super_admin', name: admin.name });
  const studentToken = authToken({ id: studentUser.record_id!, email: studentUser.email, role: 'student', name: studentUser.name, linked_id: 'BEHAVIOR-STUDENT-1' });
  const otherParentToken = authToken({ id: unrelatedParent.record_id!, email: unrelatedParent.email, role: 'parent', name: unrelatedParent.name });

  const payload = {
    student_id: 'BEHAVIOR-STUDENT-1', category: 'Merit', record_type: 'Achievement',
    severity: 'Low', title: 'Excellent Class Participation',
    description: 'Consistently contributed thoughtful answers during lessons.',
    record_date: new Date().toISOString().slice(0, 10),
  };
  const created = await request('/teacher/behavior-records', teacherToken, { method: 'POST', body: payload });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const recordId = created.body.record.record_id as string;
  assert.equal(created.body.record.status, 'PendingReview');

  const outsideClass = await request('/teacher/behavior-records', teacherToken, {
    method: 'POST', body: { ...payload, student_id: 'BEHAVIOR-STUDENT-OUTSIDE', title: 'Out of class access test' },
  });
  assert.equal(outsideClass.status, 403);

  const pendingFamilyList = await request('/student/behavior-records', parentToken);
  assert.equal(pendingFamilyList.status, 200);
  assert.equal(pendingFamilyList.body.records.some((row: any) => row.record_id === recordId), false);

  const adminReview = await request('/admin/behavior-records/' + encodeURIComponent(recordId) + '/review', adminToken, {
    method: 'PATCH', body: { status: 'Approved', reviewer_note: 'Verified by school administration.' },
  });
  assert.equal(adminReview.status, 200, JSON.stringify(adminReview.body));
  assert.equal(adminReview.body.record.status, 'Approved');

  const parentRecords = await request('/student/behavior-records', parentToken);
  assert.ok(parentRecords.body.records.some((row: any) => row.record_id === recordId));
  const studentRecords = await request('/student/behavior-records', studentToken);
  assert.ok(studentRecords.body.records.some((row: any) => row.record_id === recordId));
  const unrelatedRecords = await request('/student/behavior-records', otherParentToken);
  assert.equal(unrelatedRecords.body.records.some((row: any) => row.record_id === recordId), false);

  const teacherRecords = await request('/teacher/behavior-records', teacherToken);
  assert.ok(teacherRecords.body.records.some((row: any) => row.record_id === recordId));
});


test('real MongoDB: scholarship and fee concession requests enforce ownership and review', async () => {
  const parent = await UserModel.create({
    record_id: 'SUPPORT-PARENT-1', email: 'support.parent@example.test',
    password_hash: 'integration-only-hash', name: 'Support Parent', role: 'parent',
    status: 'active', linked_id: 'SUPPORT-STUDENT-1', linked_student_ids: ['SUPPORT-STUDENT-1'],
  });
  const studentUser = await UserModel.create({
    record_id: 'SUPPORT-STUDENT-USER-1', email: 'support.student@example.test',
    password_hash: 'integration-only-hash', name: 'Support Student', role: 'student',
    status: 'active', linked_id: 'SUPPORT-STUDENT-1',
  });
  const admin = await UserModel.create({
    record_id: 'SUPPORT-ADMIN-1', email: 'support.admin@example.test',
    password_hash: 'integration-only-hash', name: 'Support Admin', role: 'super_admin', status: 'active',
  });
  const unrelatedParent = await UserModel.create({
    record_id: 'SUPPORT-PARENT-OTHER', email: 'support.other@example.test',
    password_hash: 'integration-only-hash', name: 'Other Support Parent', role: 'parent', status: 'active',
  });
  await StudentModel.create({
    record_id: 'SUPPORT-STUDENT-1', admission_no: 'SUPPORT-ADM-1',
    roll_no: '41', full_name: 'Support Test Student', father_name: 'Support Parent',
    gender: 'Male', class_name: 'Class 8', section: 'A', user_id: studentUser.record_id,
    parent_user_id: parent.record_id, academic_status: 'Active',
  });
  const parentToken = authToken({ id: parent.record_id!, email: parent.email, role: 'parent', name: parent.name, linked_id: 'SUPPORT-STUDENT-1', linked_student_ids: ['SUPPORT-STUDENT-1'] });
  const studentToken = authToken({ id: studentUser.record_id!, email: studentUser.email, role: 'student', name: studentUser.name, linked_id: 'SUPPORT-STUDENT-1' });
  const adminToken = authToken({ id: admin.record_id!, email: admin.email, role: 'super_admin', name: admin.name });
  const unrelatedToken = authToken({ id: unrelatedParent.record_id!, email: unrelatedParent.email, role: 'parent', name: unrelatedParent.name });

  const payload = {
    student_id: 'SUPPORT-STUDENT-1', request_type: 'FeeConcession',
    academic_year: '2026-2027', reason: 'Our family needs temporary fee assistance due to a recent income change.',
    requested_support: 'Please consider a partial concession.',
  };
  const created = await request('/student/support-requests', parentToken, { method: 'POST', body: payload });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const requestId = created.body.request.request_id as string;
  const duplicate = await request('/student/support-requests', parentToken, { method: 'POST', body: payload });
  assert.equal(duplicate.status, 409);

  const unrelatedAttempt = await request('/student/support-requests', unrelatedToken, { method: 'POST', body: payload });
  assert.equal(unrelatedAttempt.status, 403);
  const unrelatedList = await request('/student/support-requests', unrelatedToken);
  assert.equal(unrelatedList.status, 200);
  assert.equal(unrelatedList.body.requests.some((row: any) => row.request_id === requestId), false);

  const withdrawn = await request('/student/support-requests/' + encodeURIComponent(requestId) + '/withdraw', parentToken, { method: 'PATCH' });
  assert.equal(withdrawn.status, 200);
  assert.equal(withdrawn.body.request.status, 'Withdrawn');

  const resubmitted = await request('/student/support-requests', parentToken, { method: 'POST', body: payload });
  assert.equal(resubmitted.status, 201, JSON.stringify(resubmitted.body));
  const approvedId = resubmitted.body.request.request_id as string;
  const adminReview = await request('/admin/support-requests/' + encodeURIComponent(approvedId) + '/review', adminToken, {
    method: 'PATCH', body: { status: 'Approved', review_note: 'Approved for school support review.' },
  });
  assert.equal(adminReview.status, 200, JSON.stringify(adminReview.body));
  assert.equal(adminReview.body.request.status, 'Approved');

  const parentHistory = await request('/student/support-requests', parentToken);
  assert.ok(parentHistory.body.requests.some((row: any) => row.request_id === approvedId));
  const adminList = await request('/admin/support-requests', adminToken);
  assert.ok(adminList.body.requests.some((row: any) => row.request_id === approvedId));
  assert.equal(await FeeModel.countDocuments({ student_id: 'SUPPORT-STUDENT-1' }), 0);

  const studentApplication = await request('/student/support-requests', studentToken, {
    method: 'POST',
    body: { ...payload, request_type: 'Scholarship', reason: 'I am applying for merit scholarship support for the new academic year.' },
  });
  assert.equal(studentApplication.status, 201, JSON.stringify(studentApplication.body));
  const studentHistory = await request('/student/support-requests', studentToken);
  assert.ok(studentHistory.body.requests.some((row: any) => row.request_id === studentApplication.body.request.request_id));
});


test('real MongoDB: teacher leave requests enforce teacher ownership and admin review', async () => {
  const teacherUser = await UserModel.create({
    record_id: 'LEAVE-TEACHER-USER-1', email: 'leave.teacher@example.test',
    password_hash: 'integration-only-hash', name: 'Leave Test Teacher', role: 'teacher',
    status: 'active', linked_id: 'LEAVE-TEACHER-1',
  });
  const admin = await UserModel.create({
    record_id: 'LEAVE-ADMIN-1', email: 'leave.admin@example.test',
    password_hash: 'integration-only-hash', name: 'Leave Admin', role: 'super_admin', status: 'active',
  });
  await TeacherModel.create({
    record_id: 'LEAVE-TEACHER-1', user_id: teacherUser.record_id,
    name: 'Leave Test Teacher', subject: 'English', classes: ['Class 9'], status: 'Active',
  });
  const teacherToken = authToken({
    id: teacherUser.record_id!, email: teacherUser.email, role: 'teacher',
    name: teacherUser.name, linked_id: 'LEAVE-TEACHER-1',
  });
  const adminToken = authToken({ id: admin.record_id!, email: admin.email, role: 'super_admin', name: admin.name });
  const plusDays = (days: number) => {
    const date = new Date();
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  };
  const fromDate = plusDays(4), toDate = plusDays(5);
  const payload = {
    leave_type: 'Casual', from_date: fromDate, to_date: toDate,
    reason: 'Personal family commitment requiring two school days away.',
  };
  const created = await request('/teacher/leave-requests', teacherToken, { method: 'POST', body: payload });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const requestId = created.body.request.request_id as string;
  assert.equal(created.body.request.total_days, 2);
  assert.equal(created.body.request.status, 'Pending');

  const overlapping = await request('/teacher/leave-requests', teacherToken, {
    method: 'POST', body: { ...payload, from_date: toDate, to_date: plusDays(6) },
  });
  assert.equal(overlapping.status, 409);

  const teacherCannotReadAdminQueue = await request('/admin/teacher-leave-requests', teacherToken);
  assert.equal(teacherCannotReadAdminQueue.status, 403);

  const adminReview = await request('/admin/teacher-leave-requests/' + encodeURIComponent(requestId) + '/review', adminToken, {
    method: 'PATCH', body: { status: 'Approved', review_note: 'Approved by administration.' },
  });
  assert.equal(adminReview.status, 200, JSON.stringify(adminReview.body));
  assert.equal(adminReview.body.request.status, 'Approved');

  const teacherHistory = await request('/teacher/leave-requests', teacherToken);
  assert.ok(teacherHistory.body.requests.some((row: any) => row.request_id === requestId && row.status === 'Approved'));
  const adminHistory = await request('/admin/teacher-leave-requests', adminToken);
  assert.ok(adminHistory.body.requests.some((row: any) => row.request_id === requestId));
  assert.equal((await TeacherModel.findOne({ record_id: 'LEAVE-TEACHER-1' }).lean())?.status, 'Active');
});


test('real MongoDB: class cover requires approved leave and assigned replacement', async () => {
  const absentUser = await UserModel.create({
    record_id: 'COVER-ABSENT-USER', email: 'cover.absent@example.test',
    password_hash: 'integration-only-hash', name: 'Absent Teacher', role: 'teacher',
    status: 'active', linked_id: 'COVER-ABSENT',
  });
  const substituteUser = await UserModel.create({
    record_id: 'COVER-SUB-USER', email: 'cover.substitute@example.test',
    password_hash: 'integration-only-hash', name: 'Substitute Teacher', role: 'teacher',
    status: 'active', linked_id: 'COVER-SUB',
  });
  const admin = await UserModel.create({
    record_id: 'COVER-ADMIN', email: 'cover.admin@example.test',
    password_hash: 'integration-only-hash', name: 'Cover Admin', role: 'super_admin', status: 'active',
  });
  await TeacherModel.create([
    { record_id: 'COVER-ABSENT', user_id: absentUser.record_id, name: 'Absent Teacher', subject: 'English', classes: ['Class 9'], status: 'Active' },
    // Legacy substitute profile intentionally has no user_id; the live user's linked_id is authoritative.
    { record_id: 'COVER-SUB', name: 'Substitute Teacher', subject: 'English', classes: ['Class 9'], status: 'Active' },
    { record_id: 'COVER-SUB-OTHER', name: 'Other Substitute', subject: 'English', classes: ['Class 9'], status: 'Active' },
  ]);
  const absentToken = authToken({ id: absentUser.record_id!, email: absentUser.email, role: 'teacher', name: absentUser.name, linked_id: 'COVER-ABSENT' });
  const substituteToken = authToken({ id: substituteUser.record_id!, email: substituteUser.email, role: 'teacher', name: substituteUser.name, linked_id: 'COVER-SUB' });
  const staleSubstituteToken = authToken({ id: substituteUser.record_id!, email: substituteUser.email, role: 'teacher', name: substituteUser.name, linked_id: 'COVER-SUB-OTHER' });
  const adminToken = authToken({ id: admin.record_id!, email: admin.email, role: 'super_admin', name: admin.name });
  const plusDays = (days: number) => {
    const date = new Date();
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  };
  const fromDate = plusDays(4), toDate = plusDays(5);
  const leave = await request('/teacher/leave-requests', absentToken, {
    method: 'POST', body: { leave_type: 'Sick', from_date: fromDate, to_date: toDate, reason: 'Medical appointment and recovery time.' },
  });
  assert.equal(leave.status, 201, JSON.stringify(leave.body));
  const leaveId = leave.body.request.request_id as string;
  const approvedLeave = await request('/admin/teacher-leave-requests/' + encodeURIComponent(leaveId) + '/review', adminToken, {
    method: 'PATCH', body: { status: 'Approved', review_note: 'Approved.' },
  });
  assert.equal(approvedLeave.status, 200);

  const payload = {
    leave_request_id: leaveId, absent_teacher_id: 'COVER-ABSENT', substitute_teacher_id: 'COVER-SUB',
    date: fromDate, start_time: '08:30', end_time: '09:15', period_label: 'Period 1',
    class_name: 'Class 9', section: 'A', subject: 'English', reason: 'Continue Unit 4 reading lesson.',
  };
  const pastToday = new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Karachi',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const pastPeriod = await request('/admin/substitutions',adminToken,{method:'POST',body:{...payload,date:pastToday,start_time:'00:00',end_time:'00:15'}});
  assert.equal(pastPeriod.status,400,'Same-day cover periods that have already started must be rejected.');
  const created = await request('/admin/substitutions', adminToken, { method: 'POST', body: payload });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const substitutionId = created.body.substitution.substitution_id as string;
  assert.equal(created.body.substitution.status, 'Assigned');

  const conflict = await request('/admin/substitutions', adminToken, { method: 'POST', body: payload });
  assert.equal(conflict.status, 409);

  const substituteList = await request('/teacher/substitutions', substituteToken);
  assert.match(substituteList.cacheControl, /no-store/i);
  assert.ok(substituteList.body.substitutions.some((row: any) => row.substitution_id === substitutionId));
  const absentList = await request('/teacher/substitutions', absentToken);
  assert.equal(absentList.body.substitutions.some((row: any) => row.substitution_id === substitutionId), false);

  const acknowledged = await request('/teacher/substitutions/' + encodeURIComponent(substitutionId), substituteToken, {
    method: 'PATCH', body: { status: 'Acknowledged', teacher_note: 'I will cover this period.' },
  });
  assert.equal(acknowledged.status, 200);
  const completed = await request('/teacher/substitutions/' + encodeURIComponent(substitutionId), substituteToken, {
    method: 'PATCH', body: { status: 'Completed', teacher_note: 'Class completed.' },
  });
  assert.equal(completed.status, 200);
  assert.equal(completed.body.substitution.status, 'Completed');

  const adminList = await request('/admin/substitutions', adminToken);
  assert.match(adminList.cacheControl, /no-store/i);
  assert.ok(adminList.body.substitutions.some((row: any) => row.substitution_id === substitutionId && row.status === 'Completed'));
});



test('real MongoDB: class cover minute-slot conflicts, status races and audit rollback are atomic', async () => {
  const absentUser = await UserModel.findOne({ record_id: 'COVER-ABSENT-USER' });
  const substituteUser = await UserModel.findOne({ record_id: 'COVER-SUB-USER' });
  const admin = await UserModel.findOne({ record_id: 'COVER-ADMIN' });
  assert.ok(absentUser && substituteUser && admin, 'The base substitution integration test must seed the teacher profiles.');
  const absentToken = authToken({ id: absentUser.record_id!, email: absentUser.email, role: 'teacher', name: absentUser.name, linked_id: 'COVER-ABSENT' });
  const substituteToken = authToken({ id: substituteUser.record_id!, email: substituteUser.email, role: 'teacher', name: substituteUser.name, linked_id: 'COVER-SUB' });
  const staleSubstituteToken = authToken({ id: substituteUser.record_id!, email: substituteUser.email, role: 'teacher', name: substituteUser.name, linked_id: 'COVER-SUB-OTHER' });
  const adminToken = authToken({ id: admin.record_id!, email: admin.email, role: 'super_admin', name: admin.name });
  const plusDays = (days: number) => {
    const date = new Date();
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  };
  const fromDate = plusDays(6), toDate = plusDays(7);
  const leave = await request('/teacher/leave-requests', absentToken, {
    method: 'POST', body: { leave_type: 'Sick', from_date: fromDate, to_date: toDate, reason: 'Medical leave for follow-up and recovery.' },
  });
  assert.equal(leave.status, 201, JSON.stringify(leave.body));
  const leaveId = leave.body.request.request_id;
  const approved = await request('/admin/teacher-leave-requests/' + leaveId + '/review', adminToken, { method: 'PATCH', body: { status: 'Approved', review_note: 'Approved.' } });
  assert.equal(approved.status, 200);

  const payload = (start: string, end: string, date = fromDate) => ({
    leave_request_id: leaveId, absent_teacher_id: 'COVER-ABSENT', substitute_teacher_id: 'COVER-SUB',
    date, start_time: start, end_time: end, period_label: 'Coverage period',
    class_name: 'Class 9', section: 'A', subject: 'English', reason: 'Cover scheduled lesson.',
  });
  const originalAuditCreate = (AuditLogModel as any).create;
  (AuditLogModel as any).create = async () => { throw new Error('simulated substitution creation audit failure'); };
  try {
    const failedCreate = await request('/admin/substitutions', adminToken, { method: 'POST', body: payload('08:30', '09:15') });
    assert.equal(failedCreate.status, 500);
  } finally {
    (AuditLogModel as any).create = originalAuditCreate;
  }
  assert.equal(await TeacherSubstitutionModel.countDocuments({ date: fromDate }), 0, 'Failed audit must roll back cover assignment creation.');

  const overlapRace = await Promise.all([
    request('/admin/substitutions', adminToken, { method: 'POST', body: payload('09:30', '10:15') }),
    request('/admin/substitutions', adminToken, { method: 'POST', body: payload('10:00', '10:45') }),
  ]);
  assert.deepEqual(overlapRace.map(result => result.status).sort(), [201, 409], JSON.stringify(overlapRace));
  const winner = overlapRace.find(result => result.status === 201)!;
  const winnerId = winner.body.substitution.substitution_id;

  // A different substitute must still be blocked from the same class/section minute.
  const classConflict = await request('/admin/substitutions', adminToken, { method: 'POST', body: { ...payload('09:45', '10:00'), substitute_teacher_id: 'COVER-SUB-OTHER' } });
  assert.equal(classConflict.status, 409, 'Class/section overlap must be rejected even for a different substitute.');
  // The same substitute must not be booked for a different class during an overlapping minute.
  const teacherConflict = await request('/admin/substitutions', adminToken, { method: 'POST', body: { ...payload('09:45', '10:00'), class_name: 'Class 10' } });
  assert.equal(teacherConflict.status, 409, 'Substitute-teacher overlap must be rejected even for a different class.');

  (AuditLogModel as any).create = async () => { throw new Error('simulated substitution acknowledgement audit failure'); };
  try {
    const failedAck = await request('/teacher/substitutions/' + winnerId, substituteToken, { method: 'PATCH', body: { status: 'Acknowledged', teacher_note: 'Will cover.' } });
    assert.equal(failedAck.status, 500);
  } finally {
    (AuditLogModel as any).create = originalAuditCreate;
  }
  let winnerRow = await TeacherSubstitutionModel.findOne({ substitution_id: winnerId }).lean();
  assert.equal(winnerRow?.status, 'Assigned', 'Failed acknowledgement audit must roll back status.');

  const ackRace = await Promise.all([
    request('/teacher/substitutions/' + winnerId, substituteToken, { method: 'PATCH', body: { status: 'Acknowledged', teacher_note: 'Ready.' } }),
    request('/teacher/substitutions/' + winnerId, substituteToken, { method: 'PATCH', body: { status: 'Acknowledged', teacher_note: 'Second acknowledgement.' } }),
  ]);
  assert.deepEqual(ackRace.map(result => result.status).sort(), [200, 409], JSON.stringify(ackRace));
  const completed = await request('/teacher/substitutions/' + winnerId, substituteToken, { method: 'PATCH', body: { status: 'Completed', teacher_note: 'Period completed.' } });
  assert.equal(completed.status, 200);

  const otherTeacherAssignment = await request('/admin/substitutions',adminToken,{method:'POST',body:{...payload,substitute_teacher_id:'COVER-SUB-OTHER',start_time:'12:00',end_time:'12:45'}});
  assert.equal(otherTeacherAssignment.status,201,JSON.stringify(otherTeacherAssignment.body));
  const staleTeacherAttempt=await request('/teacher/substitutions/'+encodeURIComponent(otherTeacherAssignment.body.substitution.substitution_id),staleSubstituteToken,{method:'PATCH',body:{status:'Acknowledged',teacher_note:'Stale token must not act as another teacher.'}});
  assert.equal(staleTeacherAttempt.status,404,JSON.stringify(staleTeacherAttempt.body));

  const cancelRaceCreate = await request('/admin/substitutions', adminToken, { method: 'POST', body: payload('11:00', '11:45', toDate) });
  assert.equal(cancelRaceCreate.status, 201);
  const cancelRaceId = cancelRaceCreate.body.substitution.substitution_id;
  const cancelAckRace = await Promise.all([
    request('/admin/substitutions/' + cancelRaceId + '/cancel', adminToken, { method: 'PATCH' }),
    request('/teacher/substitutions/' + cancelRaceId, substituteToken, { method: 'PATCH', body: { status: 'Acknowledged', teacher_note: 'Ready.' } }),
  ]);
  assert.equal(cancelAckRace.filter(result => result.status === 200).length, 1, JSON.stringify(cancelAckRace));
  assert.ok(cancelAckRace.every(result => [200, 409].includes(result.status)));
  const finalRow = await TeacherSubstitutionModel.findOne({ substitution_id: cancelRaceId }).lean();
  assert.ok(['Cancelled', 'Acknowledged'].includes(finalRow?.status || ''));

  const teacherUnique = TeacherSubstitutionModel.schema.indexes().some(([keys, options]: any) =>
    keys.substitute_teacher_id === 1 && keys.date === 1 && keys.minute_slots === 1 && options.unique === true
  );
  const classUnique = TeacherSubstitutionModel.schema.indexes().some(([keys, options]: any) =>
    keys.date === 1 && keys.class_name === 1 && keys.section === 1 && keys.minute_slots === 1 && options.unique === true
  );
  assert.ok(teacherUnique && classUnique, 'Unique minute-slot indexes must protect substitute and class availability.');
});


test('real MongoDB: student exit requests require all clearances before approval', async () => {
  const parent = await UserModel.create({
    record_id: 'EXIT-PARENT-1', email: 'exit.parent@example.test',
    password_hash: 'integration-only-hash', name: 'Exit Parent', role: 'parent',
    status: 'active', linked_id: 'EXIT-STUDENT-1', linked_student_ids: ['EXIT-STUDENT-1'],
  });
  const studentUser = await UserModel.create({
    record_id: 'EXIT-STUDENT-USER-1', email: 'exit.student@example.test',
    password_hash: 'integration-only-hash', name: 'Exit Student', role: 'student',
    status: 'active', linked_id: 'EXIT-STUDENT-1',
  });
  const admin = await UserModel.create({
    record_id: 'EXIT-ADMIN-1', email: 'exit.admin@example.test',
    password_hash: 'integration-only-hash', name: 'Exit Admin', role: 'super_admin', status: 'active',
  });
  const otherParent = await UserModel.create({
    record_id: 'EXIT-PARENT-OTHER', email: 'exit.other@example.test',
    password_hash: 'integration-only-hash', name: 'Other Exit Parent', role: 'parent', status: 'active',
  });
  await StudentModel.create({
    record_id: 'EXIT-STUDENT-1', admission_no: 'EXIT-ADM-1',
    roll_no: '51', full_name: 'Exit Test Student', father_name: 'Exit Parent',
    gender: 'Female', class_name: 'Class 10', section: 'A', user_id: studentUser.record_id,
    parent_user_id: parent.record_id, academic_status: 'Active',
  });
  await StudentModel.create({
    record_id: 'EXIT-STUDENT-2', admission_no: 'EXIT-ADM-2', roll_no: '52',
    full_name: 'Unlinked Exit Student', father_name: 'Other Parent', gender: 'Male',
    class_name: 'Class 9', section: 'B', academic_status: 'Active',
  });
  const parentToken = authToken({ id: parent.record_id!, email: parent.email, role: 'parent', name: parent.name, linked_id: 'EXIT-STUDENT-1', linked_student_ids: ['EXIT-STUDENT-1'] });
  const studentToken = authToken({ id: studentUser.record_id!, email: studentUser.email, role: 'student', name: studentUser.name, linked_id: 'EXIT-STUDENT-1' });
  const staleStudentToken = authToken({ id: studentUser.record_id!, email: studentUser.email, role: 'student', name: studentUser.name, linked_id: 'EXIT-STUDENT-2' });
  const adminToken = authToken({ id: admin.record_id!, email: admin.email, role: 'super_admin', name: admin.name });
  const otherToken = authToken({ id: otherParent.record_id!, email: otherParent.email, role: 'parent', name: otherParent.name });
  const effectiveDate = (() => { const d = new Date(); d.setUTCDate(d.getUTCDate()+7); return d.toISOString().slice(0,10); })();
  const payload = {
    student_id: 'EXIT-STUDENT-1', exit_type: 'Transfer', effective_date: effectiveDate,
    destination_school: 'New Test School', reason: 'Family is relocating to another city next month.',
  };
  const originalAuditCreate=(AuditLogModel as any).create;
  (AuditLogModel as any).create=async()=>{throw new Error('simulated exit submission audit failure');};
  try{
    const failedSubmit=await request('/student/exit-requests',parentToken,{method:'POST',body:{...payload,effective_date:plusDays(8)}});
    assert.equal(failedSubmit.status,500);
  }finally{(AuditLogModel as any).create=originalAuditCreate;}
  assert.equal(await StudentExitRequestModel.countDocuments({student_id:'EXIT-STUDENT-1'}),0,'Failed audit must roll back exit submission.');
  const staleLinkDenied = await request('/student/exit-requests', staleStudentToken, { method: 'POST', body: { ...payload, student_id: 'EXIT-STUDENT-2' } });
  assert.equal(staleLinkDenied.status, 403, JSON.stringify(staleLinkDenied.body));
  const concurrentSubmissions = await Promise.all([
    request('/student/exit-requests', parentToken, { method: 'POST', body: payload }),
    request('/student/exit-requests', parentToken, { method: 'POST', body: payload }),
  ]);
  assert.deepEqual(concurrentSubmissions.map(result => result.status).sort((a,b)=>a-b), [201,409], JSON.stringify(concurrentSubmissions));
  const created = concurrentSubmissions.find(result => result.status === 201)!;
  const duplicate = concurrentSubmissions.find(result => result.status === 409)!;
  const requestId = created.body.request.request_id as string;
  assert.equal(duplicate.status, 409);
  const unrelated = await request('/student/exit-requests', otherToken, { method: 'POST', body: payload });
  assert.equal(unrelated.status, 403);

  const earlyApproval = await request('/admin/student-exit-requests/' + encodeURIComponent(requestId) + '/decision', adminToken, {
    method: 'PATCH', body: { status: 'Approved' },
  });
  assert.equal(earlyApproval.status, 409);

  (AuditLogModel as any).create=async()=>{throw new Error('simulated exit clearance audit failure');};
  try{
    const failedFinance=await request('/admin/student-exit-requests/'+encodeURIComponent(requestId)+'/clearance',adminToken,{method:'PATCH',body:{department:'finance',status:'Cleared',note:'Must roll back.'}});
    assert.equal(failedFinance.status,500);
  }finally{(AuditLogModel as any).create=originalAuditCreate;}
  assert.equal((await StudentExitRequestModel.findOne({request_id:requestId}).lean())?.clearances.finance.status,'Pending','Failed audit must roll back clearance.');
  const finance = await request('/admin/student-exit-requests/' + encodeURIComponent(requestId) + '/clearance', adminToken, {
    method: 'PATCH', body: { department: 'finance', status: 'Cleared', note: 'No outstanding balance.' },
  });
  assert.equal(finance.status, 200);
  const library = await request('/admin/student-exit-requests/' + encodeURIComponent(requestId) + '/clearance', adminToken, {
    method: 'PATCH', body: { department: 'library', status: 'Cleared', note: 'No active library items.' },
  });
  assert.equal(library.status, 200);
  const waiveWithoutReason = await request('/admin/student-exit-requests/' + encodeURIComponent(requestId) + '/clearance', adminToken, {
    method: 'PATCH', body: { department: 'transport', status: 'Waived' },
  });
  assert.equal(waiveWithoutReason.status, 400);
  const [transport, academic] = await Promise.all([
    request('/admin/student-exit-requests/' + encodeURIComponent(requestId) + '/clearance', adminToken, {
      method: 'PATCH', body: { department: 'transport', status: 'Waived', note: 'No transport assignment on record.' },
    }),
    request('/admin/student-exit-requests/' + encodeURIComponent(requestId) + '/clearance', adminToken, {
      method: 'PATCH', body: { department: 'academic', status: 'Cleared', note: 'Academic file checked.' },
    }),
  ]);
  assert.equal(transport.status, 200, JSON.stringify(transport.body));
  assert.equal(academic.status, 200, JSON.stringify(academic.body));
  const fullyCleared = await StudentExitRequestModel.findOne({ request_id: requestId }).lean();
  assert.equal(fullyCleared?.status, 'ReadyForApproval');
  assert.equal(fullyCleared?.clearances.transport.status, 'Waived');
  assert.equal(fullyCleared?.clearances.academic.status, 'Cleared');

  (AuditLogModel as any).create=async()=>{throw new Error('simulated exit decision audit failure');};
  try{
    const failedDecision=await request('/admin/student-exit-requests/'+encodeURIComponent(requestId)+'/decision',adminToken,{method:'PATCH',body:{status:'Approved',decision_note:'Must roll back.'}});
    assert.equal(failedDecision.status,500);
  }finally{(AuditLogModel as any).create=originalAuditCreate;}
  assert.equal((await StudentExitRequestModel.findOne({request_id:requestId}).lean())?.status,'ReadyForApproval','Failed audit must roll back final decision.');

  const finalDecisions = await Promise.all([
    request('/admin/student-exit-requests/' + encodeURIComponent(requestId) + '/decision', adminToken, {
      method: 'PATCH', body: { status: 'Approved', decision_note: 'All departments have completed clearance.' },
    }),
    request('/admin/student-exit-requests/' + encodeURIComponent(requestId) + '/decision', adminToken, {
      method: 'PATCH', body: { status: 'Approved', decision_note: 'Concurrent approval must not be duplicated.' },
    }),
  ]);
  assert.deepEqual(finalDecisions.map(result => result.status).sort((a,b)=>a-b), [200,409], JSON.stringify(finalDecisions));
  const finalApproval = finalDecisions.find(result => result.status === 200)!;
  assert.equal(finalApproval.body.request.status, 'Approved');

  const parentHistory = await request('/student/exit-requests', parentToken);
  assert.match(parentHistory.cacheControl, /no-store/i);
  assert.ok(parentHistory.body.requests.some((row: any) => row.request_id === requestId));
  const studentHistory = await request('/student/exit-requests', studentToken);
  assert.match(studentHistory.cacheControl, /no-store/i);
  assert.ok(studentHistory.body.requests.some((row: any) => row.request_id === requestId));
  const adminHistory = await request('/admin/student-exit-requests', adminToken);
  assert.match(adminHistory.cacheControl, /no-store/i);
  assert.ok(adminHistory.body.requests.some((row: any) => row.request_id === requestId));
  assert.equal((await StudentModel.findOne({ record_id: 'EXIT-STUDENT-1' }).lean())?.academic_status, 'Active');

  const secondRequest = await request('/student/exit-requests', parentToken, {
    method: 'POST',
    body: { ...payload, exit_type: 'Withdrawal', effective_date: (() => { const d = new Date(); d.setUTCDate(d.getUTCDate()+10); return d.toISOString().slice(0,10); })() },
  });
  assert.equal(secondRequest.status, 201, JSON.stringify(secondRequest.body));
  const secondRequestId=secondRequest.body.request.request_id as string;
  (AuditLogModel as any).create=async()=>{throw new Error('simulated exit cancellation audit failure');};
  try{
    const failedCancel=await request('/student/exit-requests/'+encodeURIComponent(secondRequestId)+'/cancel',parentToken,{method:'PATCH'});
    assert.equal(failedCancel.status,500);
  }finally{(AuditLogModel as any).create=originalAuditCreate;}
  assert.equal((await StudentExitRequestModel.findOne({request_id:secondRequestId}).lean())?.status,'PendingClearance','Failed audit must roll back cancellation.');
  await UserModel.updateOne({ _id: parent._id }, { $set: { linked_student_ids: [], linked_id: '' } });
  await StudentModel.updateOne({ record_id: 'EXIT-STUDENT-1' }, { $set: { parent_user_id: '' } });
  const historyAfterUnlink = await request('/student/exit-requests', parentToken);
  assert.equal(historyAfterUnlink.status, 200);
  assert.equal(historyAfterUnlink.body.requests.length, 0);
  const submitAfterUnlink = await request('/student/exit-requests', parentToken, {
    method: 'POST',
    body: { ...payload, effective_date: (() => { const d = new Date(); d.setUTCDate(d.getUTCDate()+12); return d.toISOString().slice(0,10); })() },
  });
  assert.equal(submitAfterUnlink.status, 403);
  const cancelAfterUnlink = await request('/student/exit-requests/' + encodeURIComponent(secondRequest.body.request.request_id) + '/cancel', parentToken, { method: 'PATCH' });
  assert.equal(cancelAfterUnlink.status, 403);
});


test('real MongoDB: authorized pickup contacts require parent link and admin approval', async () => {
  await StudentPickupContactModel.createIndexes();
  const parent = await UserModel.create({
    record_id: 'PICKUP-PARENT-1', email: 'pickup.parent@example.test',
    password_hash: 'integration-only-hash', name: 'Pickup Parent', role: 'parent',
    status: 'active', linked_id: 'PICKUP-STUDENT-1', linked_student_ids: ['PICKUP-STUDENT-1'],
  });
  const studentUser = await UserModel.create({
    record_id: 'PICKUP-STUDENT-USER-1', email: 'pickup.student@example.test',
    password_hash: 'integration-only-hash', name: 'Pickup Student', role: 'student',
    status: 'active', linked_id: 'PICKUP-STUDENT-1',
  });
  const admin = await UserModel.create({
    record_id: 'PICKUP-ADMIN-1', email: 'pickup.admin@example.test',
    password_hash: 'integration-only-hash', name: 'Pickup Admin', role: 'super_admin', status: 'active',
  });
  const otherParent = await UserModel.create({
    record_id: 'PICKUP-PARENT-OTHER', email: 'pickup.other@example.test',
    password_hash: 'integration-only-hash', name: 'Other Pickup Parent', role: 'parent', status: 'active',
  });
  await StudentModel.create({
    record_id: 'PICKUP-STUDENT-1', admission_no: 'PICKUP-ADM-1',
    roll_no: '61', full_name: 'Pickup Test Student', father_name: 'Pickup Parent',
    gender: 'Male', class_name: 'Class 4', section: 'C', user_id: studentUser.record_id,
    parent_user_id: parent.record_id, academic_status: 'Active',
  });
  await StudentModel.create({
    record_id: 'PICKUP-STUDENT-2', admission_no: 'PICKUP-ADM-2', roll_no: '62',
    full_name: 'Unlinked Pickup Student', father_name: 'Other Parent', gender: 'Female',
    class_name: 'Class 5', section: 'A', academic_status: 'Active',
  });
  const parentToken = authToken({ id: parent.record_id!, email: parent.email, role: 'parent', name: parent.name, linked_id: 'PICKUP-STUDENT-1', linked_student_ids: ['PICKUP-STUDENT-1'] });
  const studentToken = authToken({ id: studentUser.record_id!, email: studentUser.email, role: 'student', name: studentUser.name, linked_id: 'PICKUP-STUDENT-1' });
  const staleStudentToken = authToken({ id: studentUser.record_id!, email: studentUser.email, role: 'student', name: studentUser.name, linked_id: 'PICKUP-STUDENT-2' });
  const adminToken = authToken({ id: admin.record_id!, email: admin.email, role: 'super_admin', name: admin.name });
  const otherToken = authToken({ id: otherParent.record_id!, email: otherParent.email, role: 'parent', name: otherParent.name });
  const payload = {
    student_id: 'PICKUP-STUDENT-1', contact_name: 'Ahmed Khan', relationship: 'Uncle',
    phone: '03001234567', note: 'Authorized for regular school pickup.',
  };
  const originalAuditCreate=(AuditLogModel as any).create;
  (AuditLogModel as any).create=async()=>{throw new Error('simulated pickup create audit failure');};
  try{
    const failedCreate=await request('/parent/pickup-contacts',parentToken,{method:'POST',body:{...payload,phone:'03008887766'}});
    assert.equal(failedCreate.status,500);
  }finally{(AuditLogModel as any).create=originalAuditCreate;}
  assert.equal(await StudentPickupContactModel.countDocuments({phone:'03008887766'}),0,'Failed audit must roll back pickup contact creation.');
  await StudentPickupContactModel.create({
    contact_id: 'pickup_unlinked_student_fixture', student_id: 'PICKUP-STUDENT-2',
    student_name: 'Unlinked Pickup Student', class_name: 'Class 5', section: 'A',
    contact_name: 'Other Authorized Contact', relationship: 'Aunt', phone: '03009998877',
    note: '', status: 'Approved', created_by_user_id: 'OTHER-PARENT', created_by_name: 'Other Parent',
  });
  const created = await request('/parent/pickup-contacts', parentToken, { method: 'POST', body: payload });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const contactId = created.body.contact.contact_id as string;
  const duplicate = await request('/parent/pickup-contacts', parentToken, { method: 'POST', body: payload });
  assert.equal(duplicate.status, 409);
  const racePayload={...payload,phone:'03006665555',contact_name:'Concurrent Contact'};
  const race=await Promise.all([
    request('/parent/pickup-contacts',parentToken,{method:'POST',body:racePayload}),
    request('/parent/pickup-contacts',parentToken,{method:'POST',body:racePayload}),
  ]);
  assert.deepEqual(race.map((row:any)=>row.status).sort(),[201,409],'The unique active-contact index must prevent concurrent duplicates.');
  const invalidPhone = await request('/parent/pickup-contacts', parentToken, { method: 'POST', body: { ...payload, phone: '12345' } });
  assert.equal(invalidPhone.status, 400);
  const unrelated = await request('/parent/pickup-contacts', otherToken, { method: 'POST', body: payload });
  assert.equal(unrelated.status, 403);
  const studentCannotAdd = await request('/parent/pickup-contacts', studentToken, { method: 'POST', body: payload });
  assert.equal(studentCannotAdd.status, 403);

  const pendingStudentList = await request('/student/pickup-contacts', studentToken);
  assert.equal(pendingStudentList.status, 200);
  assert.equal(pendingStudentList.body.contacts.some((row: any) => row.contact_id === contactId), false);
  const staleStudentList=await request('/student/pickup-contacts',staleStudentToken);
  assert.equal(staleStudentList.status,200);
  assert.equal(staleStudentList.body.contacts.some((row:any)=>row.contact_id==='pickup_unlinked_student_fixture'),false,'A stale JWT linked_id must not expose another student pickup contacts.');

  (AuditLogModel as any).create=async()=>{throw new Error('simulated pickup review audit failure');};
  try{
    const failedReview=await request('/admin/pickup-contacts/'+encodeURIComponent(contactId)+'/review',adminToken,{method:'PATCH',body:{status:'Approved',review_note:'Must roll back.'}});
    assert.equal(failedReview.status,500);
  }finally{(AuditLogModel as any).create=originalAuditCreate;}
  assert.equal((await StudentPickupContactModel.findOne({contact_id:contactId}).lean())?.status,'Pending','Failed audit must roll back pickup approval.');
  const approved = await request('/admin/pickup-contacts/' + encodeURIComponent(contactId) + '/review', adminToken, {
    method: 'PATCH', body: { status: 'Approved', review_note: 'Parent relationship verified.' },
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  const studentList = await request('/student/pickup-contacts', studentToken);
  assert.match(studentList.cacheControl, /no-store/i);
  assert.ok(studentList.body.contacts.some((row: any) => row.contact_id === contactId));
  assert.equal(studentList.body.contacts[0].created_by_user_id, undefined);
  assert.equal(studentList.body.contacts[0].note, undefined);
  const parentList = await request('/student/pickup-contacts', parentToken);
  assert.match(parentList.cacheControl, /no-store/i);
  assert.ok(parentList.body.contacts.some((row: any) => row.contact_id === contactId));
  assert.equal(parentList.body.contacts[0].created_by_user_id, undefined);

  (AuditLogModel as any).create=async()=>{throw new Error('simulated pickup revoke audit failure');};
  try{
    const failedRevoke=await request('/parent/pickup-contacts/'+encodeURIComponent(contactId)+'/revoke',parentToken,{method:'PATCH'});
    assert.equal(failedRevoke.status,500);
  }finally{(AuditLogModel as any).create=originalAuditCreate;}
  assert.equal((await StudentPickupContactModel.findOne({contact_id:contactId}).lean())?.status,'Approved','Failed audit must roll back pickup revocation.');
  const revoked = await request('/parent/pickup-contacts/' + encodeURIComponent(contactId) + '/revoke', parentToken, { method: 'PATCH' });
  assert.equal(revoked.status, 200);
  assert.equal(revoked.body.contact.status, 'Revoked');
  const afterRevoke = await request('/student/pickup-contacts', studentToken);
  assert.equal(afterRevoke.body.contacts.some((row: any) => row.contact_id === contactId), false);

  const secondContact = await request('/parent/pickup-contacts', parentToken, {
    method: 'POST',
    body: { ...payload, contact_name: 'Sara Khan', phone: '03007654321' },
  });
  assert.equal(secondContact.status, 201, JSON.stringify(secondContact.body));
  const secondApproved = await request('/admin/pickup-contacts/' + encodeURIComponent(secondContact.body.contact.contact_id) + '/review', adminToken, {
    method: 'PATCH', body: { status: 'Approved' },
  });
  assert.equal(secondApproved.status, 200);

  // A previously issued parent token must not retain pickup history or write
  // access after the live parent-child relationship is removed.
  await UserModel.updateOne(
    { _id: parent._id },
    { $set: { linked_student_ids: [], linked_id: '' } },
  );
  await StudentModel.updateOne(
    { record_id: 'PICKUP-STUDENT-1' },
    { $set: { parent_user_id: '' } },
  );
  const pickupHistoryAfterUnlink = await request('/student/pickup-contacts', parentToken);
  assert.equal(pickupHistoryAfterUnlink.status, 200);
  assert.equal(pickupHistoryAfterUnlink.body.contacts.length, 0);
  const pickupSubmitAfterUnlink = await request('/parent/pickup-contacts', parentToken, {
    method: 'POST',
    body: { ...payload, phone: '03001112223' },
  });
  assert.equal(pickupSubmitAfterUnlink.status, 403);
  const pickupRevokeAfterUnlink = await request('/parent/pickup-contacts/' + encodeURIComponent(secondContact.body.contact.contact_id) + '/revoke', parentToken, { method: 'PATCH' });
  assert.equal(pickupRevokeAfterUnlink.status, 403);
});


test('real MongoDB: attendance corrections require ownership and admin approval', async () => {
  const parent = await UserModel.create({
    record_id: 'ATT-CORR-PARENT', email: 'att.corr.parent@example.test',
    password_hash: 'integration-only-hash', name: 'Attendance Parent', role: 'parent',
    status: 'active', linked_id: 'ATT-CORR-STUDENT', linked_student_ids: ['ATT-CORR-STUDENT'],
  });
  const studentUser = await UserModel.create({
    record_id: 'ATT-CORR-STUDENT-USER', email: 'att.corr.student@example.test',
    password_hash: 'integration-only-hash', name: 'Attendance Student', role: 'student',
    status: 'active', linked_id: 'ATT-CORR-STUDENT',
  });
  const admin = await UserModel.create({
    record_id: 'ATT-CORR-ADMIN', email: 'att.corr.admin@example.test',
    password_hash: 'integration-only-hash', name: 'Attendance Admin', role: 'super_admin', status: 'active',
  });
  const otherParent = await UserModel.create({
    record_id: 'ATT-CORR-OTHER-PARENT', email: 'att.corr.other@example.test',
    password_hash: 'integration-only-hash', name: 'Other Attendance Parent', role: 'parent', status: 'active',
  });
  await StudentModel.create({
    record_id: 'ATT-CORR-STUDENT', admission_no: 'ATT-CORR-ADM',
    roll_no: '71', full_name: 'Attendance Test Student', father_name: 'Attendance Parent',
    gender: 'Female', class_name: 'Class 5', section: 'B', user_id: studentUser.record_id,
    parent_user_id: parent.record_id, academic_status: 'Active',
  });
  await StudentModel.create({
    record_id: 'ATT-CORR-STUDENT-2', admission_no: 'ATT-CORR-ADM-2', roll_no: '72',
    full_name: 'Unlinked Attendance Student', father_name: 'Other Parent', gender: 'Male',
    class_name: 'Class 6', section: 'A', academic_status: 'Active',
  });
  const parentToken = authToken({ id: parent.record_id!, email: parent.email, role: 'parent', name: parent.name, linked_id: 'ATT-CORR-STUDENT', linked_student_ids: ['ATT-CORR-STUDENT'] });
  const studentToken = authToken({ id: studentUser.record_id!, email: studentUser.email, role: 'student', name: studentUser.name, linked_id: 'ATT-CORR-STUDENT' });
  const staleStudentToken = authToken({ id: studentUser.record_id!, email: studentUser.email, role: 'student', name: studentUser.name, linked_id: 'ATT-CORR-STUDENT-2' });
  const adminToken = authToken({ id: admin.record_id!, email: admin.email, role: 'super_admin', name: admin.name });
  const otherToken = authToken({ id: otherParent.record_id!, email: otherParent.email, role: 'parent', name: otherParent.name });
  const schoolTodayParts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  const schoolTodayValues = Object.fromEntries(schoolTodayParts.map(part => [part.type, part.value]));
  const schoolToday = schoolTodayValues.year + '-' + schoolTodayValues.month + '-' + schoolTodayValues.day;
  const daysAgo = (days: number) => {
    const d = new Date(schoolToday + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() - days);
    return d.toISOString().slice(0, 10);
  };
  const date = daysAgo(1), staleDate = daysAgo(2), missingDate = daysAgo(3);
  const futureDate = daysAgo(-1), expiredDate = daysAgo(15);
  const futureWindow = await request('/student/attendance-corrections', parentToken, {
    method: 'POST', body: { student_id: 'ATT-CORR-STUDENT', date: futureDate, requested_status: 'Present', reason: 'Future attendance must not be editable.' },
  });
  assert.equal(futureWindow.status, 400);
  const expiredWindow = await request('/student/attendance-corrections', parentToken, {
    method: 'POST', body: { student_id: 'ATT-CORR-STUDENT', date: expiredDate, requested_status: 'Present', reason: 'Old attendance is outside the allowed correction window.' },
  });
  assert.equal(expiredWindow.status, 400);
  await AttendanceModel.create({
    student_id: 'ATT-CORR-STUDENT', student_name: 'Attendance Test Student',
    class_name: 'Class 5', section: 'B', date, status: 'Absent', marked_by: 'Class Teacher',
  });
  await AttendanceModel.create({
    student_id: 'ATT-CORR-STUDENT', student_name: 'Attendance Test Student',
    class_name: 'Class 5', section: 'B', date: staleDate, status: 'Absent', marked_by: 'Class Teacher',
  });

  const payload = { student_id: 'ATT-CORR-STUDENT', date, requested_status: 'Present', reason: 'Student was present but attendance was marked absent by mistake.' };
  const created = await request('/student/attendance-corrections', parentToken, { method: 'POST', body: payload });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const requestId = created.body.request.request_id as string;

  const pendingQueue = await request('/admin/attendance-corrections?page=1&page_size=1&status=Pending', adminToken);
  assert.equal(pendingQueue.status, 200, JSON.stringify(pendingQueue.body));
  assert.equal(pendingQueue.body.requests.length, 1);
  assert.equal(pendingQueue.body.pagination.page, 1);
  assert.equal(pendingQueue.body.pagination.page_size, 1);
  assert.equal(pendingQueue.body.pagination.total, 1);
  assert.equal(pendingQueue.body.pagination.total_pages, 1);
  assert.equal(pendingQueue.body.counts.Pending, 1);
  assert.equal(pendingQueue.body.counts.Approved, 0);

  const correctionAudit = await request('/admin/attendance-corrections/' + encodeURIComponent(requestId) + '/audit', adminToken);
  assert.equal(correctionAudit.status, 200, JSON.stringify(correctionAudit.body));
  assert.equal(correctionAudit.body.entries.length, 1);
  assert.equal(correctionAudit.body.entries[0].action, 'Submitted attendance correction request');
  assert.equal(correctionAudit.body.entries[0].user_role, 'parent');
  const parentAuditDenied = await request('/admin/attendance-corrections/' + encodeURIComponent(requestId) + '/audit', parentToken);
  assert.equal(parentAuditDenied.status, 403);
  const missingAudit = await request('/admin/attendance-corrections/does-not-exist/audit', adminToken);
  assert.equal(missingAudit.status, 404);

  const invalidQueueFilter = await request('/admin/attendance-corrections?status=Unknown', adminToken);
  assert.equal(invalidQueueFilter.status, 400);
  const cappedQueue = await request('/admin/attendance-corrections?page=1&page_size=1000&status=Pending', adminToken);
  assert.equal(cappedQueue.status, 200);
  assert.equal(cappedQueue.body.pagination.page_size, 50, 'Page size must be capped at 50.');
  const outOfRangeQueue = await request('/admin/attendance-corrections?page=99&page_size=1&status=Pending', adminToken);
  assert.equal(outOfRangeQueue.status, 200);
  assert.equal(outOfRangeQueue.body.requests.length, 0);
  assert.equal(outOfRangeQueue.body.pagination.total, 1);
  const malformedPage = await request('/admin/attendance-corrections?page=1.5&page_size=1.5&status=Pending', adminToken);
  assert.equal(malformedPage.status, 200);
  assert.equal(malformedPage.body.pagination.page, 1);
  assert.equal(malformedPage.body.pagination.page_size, 20);

  const duplicate = await request('/student/attendance-corrections', parentToken, { method: 'POST', body: payload });
  assert.equal(duplicate.status, 409);
  const unrelated = await request('/student/attendance-corrections', otherToken, { method: 'POST', body: payload });
  assert.equal(unrelated.status, 403);
  const staleLinkDenied = await request('/student/attendance-corrections', staleStudentToken, { method: 'POST', body: { ...payload, student_id: 'ATT-CORR-STUDENT-2' } });
  assert.equal(staleLinkDenied.status, 403, JSON.stringify(staleLinkDenied.body));

  const beforeApproval = await AttendanceModel.findOne({ student_id: 'ATT-CORR-STUDENT', date }).lean();
  assert.equal(beforeApproval?.status, 'Absent');
  const approved = await request('/admin/attendance-corrections/' + encodeURIComponent(requestId) + '/review', adminToken, {
    method: 'PATCH', body: { status: 'Approved', review_note: 'Verified with class teacher.' },
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  const corrected = await AttendanceModel.findOne({ student_id: 'ATT-CORR-STUDENT', date }).lean();
  assert.equal(corrected?.status, 'Present');
  assert.match(String(corrected?.marked_by), /Admin Correction/);

  // A later authorized batch attendance edit remains authoritative without
  // reopening the already-reviewed correction request or duplicating records.
  const laterBatchEdit = await request('/attendance/batch', adminToken, {
    method: 'POST',
    body: {
      date,
      records: [{
        student_id: 'ATT-CORR-STUDENT',
        student_name: 'Attendance Correction Student',
        class_name: 'Class 5',
        section: 'A',
        status: 'Late',
        remarks: 'Later staff correction.',
      }],
    },
  });
  assert.equal(laterBatchEdit.status, 200, JSON.stringify(laterBatchEdit.body));
  assert.equal(await AttendanceModel.countDocuments({ student_id: 'ATT-CORR-STUDENT', date }), 1);
  assert.equal((await AttendanceModel.findOne({ student_id: 'ATT-CORR-STUDENT', date }).lean())?.status, 'Late');
  assert.equal((await AttendanceCorrectionRequestModel.findOne({ request_id: requestId }).lean())?.status, 'Approved');

  const approvalAudit = await AuditLogModel.find({
    target_type: 'AttendanceCorrectionRequest',
    target_id: requestId,
  }).lean();
  assert.equal(approvalAudit.length, 2, 'Submission and approval must each create one audit entry.');
  const approvalEntry = approvalAudit.find((entry: any) => entry.action === 'Reviewed attendance correction request');
  assert.ok(approvalEntry, 'The approval decision must be audited.');
  assert.equal(approvalEntry.user_id, admin.record_id);
  assert.equal(approvalEntry.user_role, 'super_admin');
  const reviewedAuditHistory = await request('/admin/attendance-corrections/' + encodeURIComponent(requestId) + '/audit', adminToken);
  assert.equal(reviewedAuditHistory.status, 200, JSON.stringify(reviewedAuditHistory.body));
  assert.equal(reviewedAuditHistory.body.entries.length, 2);
  assert.equal(reviewedAuditHistory.body.entries[0].action, 'Reviewed attendance correction request', 'Audit history must be newest-first.');
  assert.equal(reviewedAuditHistory.body.entries[1].action, 'Submitted attendance correction request');
  assert.equal(reviewedAuditHistory.body.entries[0].user_role, 'super_admin');
  const studentAuditDenied = await request('/admin/attendance-corrections/' + encodeURIComponent(requestId) + '/audit', studentToken);
  assert.equal(studentAuditDenied.status, 403);

  const staleRequest = await request('/student/attendance-corrections', parentToken, {
    method: 'POST', body: { ...payload, date: staleDate },
  });
  assert.equal(staleRequest.status, 201);
  await AttendanceModel.updateOne({ student_id: 'ATT-CORR-STUDENT', date: staleDate }, { $set: { status: 'Late' } });
  const staleApproval = await request('/admin/attendance-corrections/' + encodeURIComponent(staleRequest.body.request.request_id) + '/review', adminToken, {
    method: 'PATCH', body: { status: 'Approved' },
  });
  assert.equal(staleApproval.status, 409);
  assert.equal((await AttendanceModel.findOne({ student_id: 'ATT-CORR-STUDENT', date: staleDate }).lean())?.status, 'Late');
  const staleApprovalAudit = await AuditLogModel.find({
    target_type: 'AttendanceCorrectionRequest',
    target_id: staleRequest.body.request.request_id,
  }).lean();
  assert.equal(staleApprovalAudit.length, 1, 'A rejected stale approval must not write a review audit entry.');
  assert.equal(staleApprovalAudit[0].action, 'Submitted attendance correction request');

  const studentRequest = await request('/student/attendance-corrections', studentToken, {
    method: 'POST', body: { student_id: 'ATT-CORR-STUDENT', date: missingDate, requested_status: 'Leave', reason: 'I was on approved school leave for this date.' },
  });
  assert.equal(studentRequest.status, 201, JSON.stringify(studentRequest.body));
  const studentApproved = await request('/admin/attendance-corrections/' + encodeURIComponent(studentRequest.body.request.request_id) + '/review', adminToken, {
    method: 'PATCH', body: { status: 'Approved' },
  });
  assert.equal(studentApproved.status, 200);
  const createdFromMissingAttendance = await AttendanceModel.findOne({
    student_id: 'ATT-CORR-STUDENT',
    date: missingDate,
  }).lean();
  assert.equal(createdFromMissingAttendance?.status, 'Leave');
  assert.equal(createdFromMissingAttendance?.student_name, 'Attendance Test Student');
  assert.equal(createdFromMissingAttendance?.class_name, 'Class 5');
  assert.equal(createdFromMissingAttendance?.section, 'B');
  assert.equal(createdFromMissingAttendance?.date, missingDate);
  assert.match(String(createdFromMissingAttendance?.record_id || ''), /^att_corr_/);
  assert.match(String(createdFromMissingAttendance?.marked_by || ''), /Admin Correction/);
  assert.match(String(createdFromMissingAttendance?.remarks || ''), /Approved attendance correction/);
  assert.equal(
    await AttendanceModel.countDocuments({ student_id: 'ATT-CORR-STUDENT', date: missingDate }),
    1,
    'Approving a missing-attendance correction must create exactly one canonical attendance row.',
  );

  // Older attendance rows may still use the student's admission number instead
  // of the canonical record_id. Requests and approvals must resolve that alias.
  const legacyDate = daysAgo(9);
  await AttendanceModel.create({
    student_id: 'ATT-CORR-ADM',
    student_name: 'Attendance Test Student',
    class_name: 'Class 5',
    section: 'B',
    date: legacyDate,
    status: 'Absent',
    marked_by: 'Legacy Attendance Import',
  });
  const legacyRequest = await request('/student/attendance-corrections', parentToken, {
    method: 'POST',
    body: {
      student_id: 'ATT-CORR-STUDENT',
      date: legacyDate,
      requested_status: 'Present',
      reason: 'The legacy attendance row uses the admission number identifier.',
    },
  });
  assert.equal(legacyRequest.status, 201, JSON.stringify(legacyRequest.body));
  assert.equal(legacyRequest.body.request.current_status, 'Absent');
  const legacyApproved = await request(
    '/admin/attendance-corrections/' + encodeURIComponent(legacyRequest.body.request.request_id) + '/review',
    adminToken,
    { method: 'PATCH', body: { status: 'Approved', review_note: 'Legacy identifier verified.' } },
  );
  assert.equal(legacyApproved.status, 200, JSON.stringify(legacyApproved.body));
  const canonicalizedLegacyAttendance = await AttendanceModel.findOne({ date: legacyDate }).lean();
  assert.equal(canonicalizedLegacyAttendance?.student_id, 'ATT-CORR-STUDENT');
  assert.equal(canonicalizedLegacyAttendance?.status, 'Present');
  assert.equal(await AttendanceModel.countDocuments({ date: legacyDate }), 1);

  // If canonical and legacy aliases both exist for one school date, neither
  // submission nor approval may choose an arbitrary row.
  const ambiguousDate = daysAgo(10);
  await AttendanceModel.create({
    student_id: 'ATT-CORR-STUDENT',
    student_name: 'Attendance Test Student',
    class_name: 'Class 5',
    section: 'B',
    date: ambiguousDate,
    status: 'Absent',
    marked_by: 'Canonical Attendance Import',
  });
  const ambiguousRequest = await request('/student/attendance-corrections', parentToken, {
    method: 'POST',
    body: {
      student_id: 'ATT-CORR-STUDENT',
      date: ambiguousDate,
      requested_status: 'Present',
      reason: 'The original attendance record needs a verified correction.',
    },
  });
  assert.equal(ambiguousRequest.status, 201, JSON.stringify(ambiguousRequest.body));
  await AttendanceModel.create({
    student_id: 'ATT-CORR-ADM',
    student_name: 'Attendance Test Student',
    class_name: 'Class 5',
    section: 'B',
    date: ambiguousDate,
    status: 'Absent',
    marked_by: 'Legacy Attendance Import',
  });
  const ambiguousApproval = await request(
    '/admin/attendance-corrections/' + encodeURIComponent(ambiguousRequest.body.request.request_id) + '/review',
    adminToken,
    { method: 'PATCH', body: { status: 'Approved' } },
  );
  assert.equal(ambiguousApproval.status, 409);
  assert.equal(
    (await AttendanceCorrectionRequestModel.findOne({ request_id: ambiguousRequest.body.request.request_id }).lean())?.status,
    'Pending',
  );
  assert.equal(await AttendanceModel.countDocuments({ date: ambiguousDate }), 2);
  assert.equal(await AttendanceModel.countDocuments({ date: ambiguousDate, status: 'Absent' }), 2);

  const ambiguousSubmissionDate = daysAgo(11);
  await AttendanceModel.create({
    student_id: 'ATT-CORR-STUDENT',
    student_name: 'Attendance Test Student',
    class_name: 'Class 5',
    section: 'B',
    date: ambiguousSubmissionDate,
    status: 'Absent',
    marked_by: 'Canonical Attendance Import',
  });
  await AttendanceModel.create({
    student_id: 'ATT-CORR-ADM',
    student_name: 'Attendance Test Student',
    class_name: 'Class 5',
    section: 'B',
    date: ambiguousSubmissionDate,
    status: 'Absent',
    marked_by: 'Legacy Attendance Import',
  });
  const ambiguousSubmission = await request('/student/attendance-corrections', parentToken, {
    method: 'POST',
    body: {
      student_id: 'ATT-CORR-STUDENT',
      date: ambiguousSubmissionDate,
      requested_status: 'Present',
      reason: 'Multiple matching attendance rows must be reconciled first.',
    },
  });
  assert.equal(ambiguousSubmission.status, 409);
  assert.equal(await AttendanceCorrectionRequestModel.countDocuments({ date: ambiguousSubmissionDate }), 0);

  const history = await request('/student/attendance-corrections', parentToken);
  assert.match(history.cacheControl, /no-store/i);
  assert.ok(history.body.requests.some((row: any) => row.request_id === requestId));
  assert.ok(history.body.requests.some((row: any) => row.request_id === studentRequest.body.request.request_id),
    'A parent must be able to review correction requests submitted by their currently linked child.');
  const studentHistory = await request('/student/attendance-corrections', studentToken);
  assert.ok(studentHistory.body.requests.every((row: any) => row.requested_by_user_id === studentUser.record_id),
    'A student must see only their own correction requests.');
  const adminQueue = await request('/admin/attendance-corrections', adminToken);
  assert.match(adminQueue.cacheControl, /no-store/i);
  assert.ok(adminQueue.body.requests.some((row: any) => row.request_id === requestId && row.status === 'Approved'));

  // Parallel submissions for one student/date must have exactly one pending winner.
  const concurrentDate = daysAgo(4);
  const concurrentPayload = {
    student_id: 'ATT-CORR-STUDENT',
    date: concurrentDate,
    requested_status: 'Present',
    reason: 'The student attended this school day and the register needs correction.',
  };
  const concurrentSubmissions = await Promise.all([
    request('/student/attendance-corrections', parentToken, { method: 'POST', body: concurrentPayload }),
    request('/student/attendance-corrections', parentToken, { method: 'POST', body: concurrentPayload }),
  ]);
  assert.deepEqual(concurrentSubmissions.map(result => result.status).sort(), [201, 409], JSON.stringify(concurrentSubmissions));
  const winningRequestId = concurrentSubmissions.find(result => result.status === 201)!.body.request.request_id as string;

  // Two administrators racing to review the same request must commit only one decision.
  const concurrentReviews = await Promise.all([
    request('/admin/attendance-corrections/' + encodeURIComponent(winningRequestId) + '/review', adminToken, {
      method: 'PATCH', body: { status: 'Approved', review_note: 'Concurrent review A.' },
    }),
    request('/admin/attendance-corrections/' + encodeURIComponent(winningRequestId) + '/review', adminToken, {
      method: 'PATCH', body: { status: 'Approved', review_note: 'Concurrent review B.' },
    }),
  ]);
  assert.deepEqual(concurrentReviews.map(result => result.status).sort(), [200, 409], JSON.stringify(concurrentReviews));
  assert.equal(await AttendanceModel.countDocuments({ student_id: 'ATT-CORR-STUDENT', date: concurrentDate, status: 'Present' }), 1);

  // A requester withdrawal racing an administrator review must have one winner.
  const cancelRaceDate = daysAgo(6);
  const cancelRaceSubmission = await request('/student/attendance-corrections', parentToken, {
    method: 'POST',
    body: {
      student_id: 'ATT-CORR-STUDENT',
      date: cancelRaceDate,
      requested_status: 'Present',
      reason: 'Race test: parent withdrawal versus administrator review.',
    },
  });
  assert.equal(cancelRaceSubmission.status, 201, JSON.stringify(cancelRaceSubmission.body));
  const cancelRaceId = cancelRaceSubmission.body.request.request_id as string;
  const cancelRaceResults = await Promise.all([
    request('/student/attendance-corrections/' + encodeURIComponent(cancelRaceId) + '/cancel', parentToken, {
      method: 'PATCH',
      body: {},
    }),
    request('/admin/attendance-corrections/' + encodeURIComponent(cancelRaceId) + '/review', adminToken, {
      method: 'PATCH',
      body: { status: 'Approved', review_note: 'Race test review.' },
    }),
  ]);
  const cancelRaceStatuses = cancelRaceResults.map(result => result.status);
  assert.equal(cancelRaceStatuses.filter(status => status === 200).length, 1, JSON.stringify(cancelRaceResults));
  assert.ok(cancelRaceStatuses.every(status => status === 200 || status === 404 || status === 409), JSON.stringify(cancelRaceResults));
  const cancelRaceFinal = await AttendanceCorrectionRequestModel.findOne({ request_id: cancelRaceId }).lean();
  assert.ok(['Withdrawn', 'Approved'].includes(String(cancelRaceFinal?.status)));
  assert.equal(
    await AuditLogModel.countDocuments({
      target_type: 'AttendanceCorrectionRequest',
      target_id: cancelRaceId,
    }),
    2,
    'Submission plus exactly one winning cancel/review decision must be audited.',
  );
  assert.equal(
    await AttendanceModel.countDocuments({ student_id: 'ATT-CORR-STUDENT', date: cancelRaceDate }),
    cancelRaceFinal?.status === 'Approved' ? 1 : 0,
    'Only a winning approval may create attendance; withdrawal must leave attendance untouched.',
  );

  // Non-admin roles must not read or mutate the administrator review queue.
  const parentAdminQueue = await request('/admin/attendance-corrections', parentToken);
  assert.equal(parentAdminQueue.status, 403);
  const studentAdminQueue = await request('/admin/attendance-corrections', studentToken);
  assert.equal(studentAdminQueue.status, 403);
  const studentReviewAttempt = await request('/admin/attendance-corrections/' + encodeURIComponent(winningRequestId) + '/review', studentToken, {
    method: 'PATCH', body: { status: 'Rejected', review_note: 'Not authorized.' },
  });
  assert.equal(studentReviewAttempt.status, 403);

  // Rejection records the decision but must never change attendance.
  const rejectedDate = daysAgo(5);
  const rejectedRequest = await request('/student/attendance-corrections', parentToken, {
    method: 'POST',
    body: {
      student_id: 'ATT-CORR-STUDENT',
      date: rejectedDate,
      requested_status: 'Late',
      reason: 'The student arrived late and the register needs this correction.',
    },
  });
  assert.equal(rejectedRequest.status, 201, JSON.stringify(rejectedRequest.body));
  const rejected = await request('/admin/attendance-corrections/' + encodeURIComponent(rejectedRequest.body.request.request_id) + '/review', adminToken, {
    method: 'PATCH',
    body: { status: 'Rejected', review_note: 'The class register and teacher confirmation do not support this change.' },
  });
  assert.equal(rejected.status, 200, JSON.stringify(rejected.body));
  assert.equal(rejected.body.request.status, 'Rejected');
  assert.equal((await AttendanceModel.findOne({ student_id: 'ATT-CORR-STUDENT', date: rejectedDate }).lean()), null);
  const rejectionAudit = await AuditLogModel.find({
    target_type: 'AttendanceCorrectionRequest',
    target_id: rejectedRequest.body.request.request_id,
  }).lean();
  assert.equal(rejectionAudit.length, 2);
  assert.deepEqual(
    new Set(rejectionAudit.map((entry: any) => entry.action)),
    new Set(['Submitted attendance correction request', 'Reviewed attendance correction request']),
  );

  // A requester may withdraw only their own pending request; the date can then be requested again.
  const cancelledDate = daysAgo(7);
  const cancellable = await request('/student/attendance-corrections', parentToken, {
    method: 'POST',
    body: {
      student_id: 'ATT-CORR-STUDENT',
      date: cancelledDate,
      requested_status: 'Absent',
      reason: 'The student was absent and the attendance record needs correction.',
    },
  });
  assert.equal(cancellable.status, 201, JSON.stringify(cancellable.body));
  const cancelledId = cancellable.body.request.request_id as string;
  const cancelled = await request('/student/attendance-corrections/' + encodeURIComponent(cancelledId) + '/cancel', parentToken, { method: 'PATCH' });
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
  assert.equal(cancelled.body.request.status, 'Withdrawn');
  const cancellationAudit = await AuditLogModel.find({
    target_type: 'AttendanceCorrectionRequest',
    target_id: cancelledId,
  }).lean();
  assert.equal(cancellationAudit.length, 2, 'Submission and withdrawal must each create one audit entry.');
  const cancellationEntry = cancellationAudit.find((entry: any) => entry.action === 'Cancelled attendance correction request');
  assert.ok(cancellationEntry, 'The withdrawal decision must be audited.');
  assert.equal(cancellationEntry.user_id, parent.record_id);
  assert.equal(cancellationEntry.user_role, 'parent');
  const otherParentCancel = await request('/student/attendance-corrections/' + encodeURIComponent(cancelledId) + '/cancel', otherToken, { method: 'PATCH' });
  assert.equal(otherParentCancel.status, 404);
  const replacement = await request('/student/attendance-corrections', parentToken, {
    method: 'POST',
    body: {
      student_id: 'ATT-CORR-STUDENT',
      date: cancelledDate,
      requested_status: 'Absent',
      reason: 'The original request was withdrawn and this correction is still needed.',
    },
  });
  assert.equal(replacement.status, 201, JSON.stringify(replacement.body));

  // Cancellation and admin approval racing on the same pending request must have one winner.
  const cancelReviewDate = daysAgo(8);
  const cancelReviewRequest = await request('/student/attendance-corrections', parentToken, {
    method: 'POST',
    body: {
      student_id: 'ATT-CORR-STUDENT',
      date: cancelReviewDate,
      requested_status: 'Late',
      reason: 'The student arrived late and this attendance entry needs a correction.',
    },
  });
  assert.equal(cancelReviewRequest.status, 201, JSON.stringify(cancelReviewRequest.body));
  const cancelReviewId = cancelReviewRequest.body.request.request_id as string;
  const competingActions = await Promise.all([
    request('/student/attendance-corrections/' + encodeURIComponent(cancelReviewId) + '/cancel', parentToken, { method: 'PATCH' }),
    request('/admin/attendance-corrections/' + encodeURIComponent(cancelReviewId) + '/review', adminToken, {
      method: 'PATCH',
      body: { status: 'Approved', review_note: 'Reviewed while cancellation was requested.' },
    }),
  ]);
  const competingStatuses = competingActions.map(result => result.status);
  assert.equal(competingStatuses.filter(status => status === 200).length, 1, JSON.stringify(competingActions));
  assert.ok(competingStatuses.every(status => status === 200 || status === 404 || status === 409), JSON.stringify(competingActions));
  const finalCompetingRequest = await AttendanceCorrectionRequestModel.findOne({ request_id: cancelReviewId }).lean();
  assert.ok(finalCompetingRequest);
  const competingAttendance = await AttendanceModel.findOne({
    student_id: 'ATT-CORR-STUDENT',
    date: cancelReviewDate,
  }).lean();
  if (finalCompetingRequest.status === 'Approved') {
    assert.equal(competingAttendance?.status, 'Late');
  } else {
    assert.equal(finalCompetingRequest.status, 'Withdrawn');
    assert.equal(competingAttendance, null);
  }
  const competingAudit = await AuditLogModel.find({
    target_type: 'AttendanceCorrectionRequest',
    target_id: cancelReviewId,
  }).lean();
  assert.equal(competingAudit.length, 2, 'Submission plus exactly one winning transition must be audited.');
  assert.equal(
    competingAudit.filter((entry: any) => entry.action === 'Cancelled attendance correction request' || entry.action === 'Reviewed attendance correction request').length,
    1,
  );

  // A still-valid JWT must lose access immediately after the parent-child link is removed.
  await UserModel.updateOne(
    { _id: parent._id },
    { $pull: { linked_student_ids: 'ATT-CORR-STUDENT' }, $set: { linked_id: '' } },
  );
  const staleTokenAfterUnlink = await request('/student/attendance-corrections', parentToken, {
    method: 'POST',
    body: {
      student_id: 'ATT-CORR-STUDENT',
      date: daysAgo(6),
      requested_status: 'Present',
      reason: 'A stale parent token must not retain access after unlinking.',
    },
  });
  assert.equal(staleTokenAfterUnlink.status, 403, JSON.stringify(staleTokenAfterUnlink.body));
  // The Student-side claim may still be present briefly; the live parent-side
  // unlink must already deny access before that second cleanup completes.
  await StudentModel.updateOne(
    { record_id: 'ATT-CORR-STUDENT' },
    { $set: { parent_user_id: '' } },
  );
  const historyAfterUnlink = await request('/student/attendance-corrections', parentToken);
  assert.equal(historyAfterUnlink.status, 200);
  assert.equal(historyAfterUnlink.body.requests.length, 0);
});
