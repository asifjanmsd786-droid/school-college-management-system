import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import { router } from './routes.ts';
import { generateToken } from './auth.ts';
import { UserModel } from './models/User.ts';
import { TeacherModel } from './models/Teacher.ts';
import { TeacherLeaveRequestModel } from './models/TeacherLeaveRequest.ts';
import { AuditLogModel } from './models/AuditLog.ts';

const BASE_TEST_DATABASE_NAME = 'school_management_integration_test';
const TEST_DATABASE_NAME = `school_mgmt_it_teacher_leave_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: any;
let baseUrl = '';
function token(id: string, email: string, role: 'teacher' | 'admin', name: string, linkedId?: string) {
  return generateToken({ id, email, role, name, linked_id: linkedId, linked_student_ids: [] });
}
async function request(path: string, auth: string, init: { method?: string; body?: unknown } = {}) {
  const response = await fetch(baseUrl + path, {
    method: init.method || 'GET',
    headers: { Authorization: 'Bearer ' + auth, ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const raw = await response.text();
  let body: any = null;
  try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
  return { status: response.status, body, cacheControl: response.headers.get('cache-control') || '' };
}
before(async () => {
  if (!mongoUri) throw new Error('MONGODB_TEST_URI is required for teacher leave integration tests.');
  const parsed = new URL(mongoUri);
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || parsed.pathname.replace(/^\//, '') !== BASE_TEST_DATABASE_NAME) {
    throw new Error('Teacher leave tests may only use localhost and the isolated integration-test database.');
  }
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error('A dedicated test JWT_SECRET is required.');
  parsed.pathname = '/' + TEST_DATABASE_NAME;
  await mongoose.connect(parsed.toString());
  // Reset only this PID-scoped disposable database before creating indexes.
  await mongoose.connection.db!.dropDatabase();
  await Promise.all([UserModel.init(), TeacherModel.init(), TeacherLeaveRequestModel.init(), AuditLogModel.init()]);
  await TeacherLeaveRequestModel.createIndexes();
  const app = express();
  app.use(express.json());
  app.use(router);
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  baseUrl = 'http://127.0.0.1:' + server.address().port;
});
after(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close((error: Error | undefined) => error ? reject(error) : resolve()));
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.db!.dropDatabase();
    await mongoose.disconnect();
  }
});
test('real MongoDB: live teacher ownership, overlapping dates, cancellation, active admin review and audit rollback', async () => {
  const teacherUser = await UserModel.create({
    record_id: 'TLEAVE-TEACHER-USER', email: 'teacher-leave@example.test', password_hash: 'integration-only',
    name: 'Teacher Leave', role: 'teacher', status: 'active', linked_id: 'TLEAVE-TEACHER-A',
  });
  const otherTeacherUser = await UserModel.create({
    record_id: 'TLEAVE-OTHER-USER', email: 'other-teacher-leave@example.test', password_hash: 'integration-only',
    name: 'Other Teacher', role: 'teacher', status: 'active', linked_id: 'TLEAVE-TEACHER-B',
  });
  const admin = await UserModel.create({
    record_id: 'TLEAVE-ADMIN', email: 'teacher-leave-admin@example.test', password_hash: 'integration-only',
    name: 'Leave Admin', role: 'admin', status: 'active',
  });
  const inactiveAdmin = await UserModel.create({
    record_id: 'TLEAVE-INACTIVE-ADMIN', email: 'teacher-leave-inactive@example.test', password_hash: 'integration-only',
    name: 'Inactive Admin', role: 'admin', status: 'inactive',
  });
  await TeacherModel.create([
    { record_id: 'TLEAVE-TEACHER-A', name: 'Teacher Leave', subject: 'Math', classes: ['Class 5'], status: 'Active' },
    { record_id: 'TLEAVE-TEACHER-B', user_id: otherTeacherUser.record_id, name: 'Other Teacher', subject: 'Science', classes: ['Class 6'], status: 'Active' },
  ]);
  const teacherToken = token(teacherUser.record_id!, teacherUser.email, 'teacher', teacherUser.name, 'TLEAVE-TEACHER-B');
  const otherTeacherToken = token(otherTeacherUser.record_id!, otherTeacherUser.email, 'teacher', otherTeacherUser.name, 'TLEAVE-TEACHER-B');
  const adminToken = token(admin.record_id!, admin.email, 'admin', admin.name);
  const inactiveAdminToken = token(inactiveAdmin.record_id!, inactiveAdmin.email, 'admin', inactiveAdmin.name);
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + 20);
  const from = date.toISOString().slice(0, 10);
  date.setUTCDate(date.getUTCDate() + 2);
  const to = date.toISOString().slice(0, 10);
  const payload = { leave_type: 'Casual', from_date: from, to_date: to, reason: 'Family commitment requiring time away.' };

  const wrongTeacher = await request('/teacher/my-leave-requests', otherTeacherToken);
  assert.equal(wrongTeacher.status, 200);
  assert.equal(wrongTeacher.body.requests.length, 0);
  const invalidRole = await request('/teacher/my-leave-requests', adminToken);
  assert.equal(invalidRole.status, 403);
  const inactiveAdminDenied = await request('/admin/teacher-leave-requests', inactiveAdminToken);
  assert.equal(inactiveAdminDenied.status, 403);

  // JWT says teacher B, while the live account links to legacy profile A without user_id.
  const created = await request('/teacher/my-leave-requests', teacherToken, { method: 'POST', body: payload });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.request.teacher_id, 'TLEAVE-TEACHER-A');
  assert.equal(created.body.request.teacher_user_id, teacherUser.record_id);
  const otherTeacherAfterCreate = await request('/teacher/my-leave-requests', otherTeacherToken);
  assert.equal(otherTeacherAfterCreate.status, 200);
  assert.equal(otherTeacherAfterCreate.body.requests.length, 0, 'A teacher must not see another teacher\'s leave requests.');
  const duplicateOverlap = await request('/teacher/my-leave-requests', teacherToken, { method: 'POST', body: { ...payload, from_date: from, to_date: from } });
  assert.equal(duplicateOverlap.status, 409);

  // Two simultaneous submissions for the same dates must not both reserve the leave days.
  const concurrentDate = new Date(date);
  concurrentDate.setUTCDate(concurrentDate.getUTCDate() + 2);
  const concurrentDay = concurrentDate.toISOString().slice(0, 10);
  const concurrentPayload = { ...payload, from_date: concurrentDay, to_date: concurrentDay };
  const concurrentResults = await Promise.all([
    request('/teacher/my-leave-requests', teacherToken, { method: 'POST', body: concurrentPayload }),
    request('/teacher/my-leave-requests', teacherToken, { method: 'POST', body: concurrentPayload }),
  ]);
  assert.deepEqual(concurrentResults.map(result => result.status).sort(), [201, 409],
    'Exactly one concurrent request may reserve the same teacher/day.');

  const originalAuditCreate = (AuditLogModel as any).create;
  (AuditLogModel as any).create = async () => { throw new Error('simulated leave audit failure'); };
  try {
    const failedCancel = await request('/teacher/my-leave-requests/' + created.body.request.request_id + '/cancel', teacherToken, { method: 'PATCH' });
    assert.equal(failedCancel.status, 500);
  } finally { (AuditLogModel as any).create = originalAuditCreate; }
  const pendingAfterAuditFailure = await TeacherLeaveRequestModel.findOne({ request_id: created.body.request.request_id }).lean();
  assert.equal(pendingAfterAuditFailure?.status, 'Pending');

  const cancelled = await request('/teacher/my-leave-requests/' + created.body.request.request_id + '/cancel', teacherToken, { method: 'PATCH' });
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.body.request.status, 'Cancelled');
  const reapply = await request('/teacher/my-leave-requests', teacherToken, { method: 'POST', body: payload });
  assert.equal(reapply.status, 201, 'Cancellation must release the requested days.');

  const extraRequests = await Promise.all([26,28,30].map(days => {
    const day = new Date(Date.parse(from+'T00:00:00Z') + days*86400000).toISOString().slice(0,10);
    return request('/teacher/my-leave-requests', teacherToken, { method: 'POST', body: { ...payload, from_date: day, to_date: day } });
  }));
  assert.ok(extraRequests.every(result => result.status === 201), JSON.stringify(extraRequests));
  const teacherPageOne = await request('/teacher/my-leave-requests?page=1&limit=2', teacherToken);
  const teacherPageTwo = await request('/teacher/my-leave-requests?page=2&limit=2', teacherToken);
  assert.equal(teacherPageOne.body.requests.length,2);
  assert.equal(teacherPageTwo.body.requests.length,2);
  assert.ok(teacherPageOne.body.has_more);
  assert.equal(new Set([...teacherPageOne.body.requests,...teacherPageTwo.body.requests].map((row:any)=>row.request_id)).size,4);
  assert.equal(teacherPageOne.body.status_counts.Pending,5, 'Teacher status counts must include records beyond the current page.');
  assert.equal(teacherPageOne.body.status_counts.Cancelled,1);
  assert.equal((await request('/teacher/my-leave-requests?page=0',teacherToken)).status,400);

  const adminQueue = await request('/admin/teacher-leave-requests', adminToken);
  assert.equal(adminQueue.status, 200);
  assert.match(adminQueue.cacheControl, /no-store/i);
  assert.equal(adminQueue.body.total,6);
  assert.ok(adminQueue.body.status_counts.Pending>=4);
  const adminPageOne=await request('/admin/teacher-leave-requests?status=All&page=1&limit=2',adminToken);
  const adminPageTwo=await request('/admin/teacher-leave-requests?status=All&page=2&limit=2',adminToken);
  assert.equal(adminPageOne.body.requests.length,2);
  assert.equal(adminPageTwo.body.requests.length,2);
  assert.ok(adminPageOne.body.has_more);
  assert.equal(new Set([...adminPageOne.body.requests,...adminPageTwo.body.requests].map((row:any)=>row.request_id)).size,4);
  assert.equal((await request('/admin/teacher-leave-requests?status=Invalid',adminToken)).status,400);
  assert.equal((await request('/admin/teacher-leave-requests?page=0',adminToken)).status,400);
  const rejectWithoutReason = await request('/admin/teacher-leave-requests/' + reapply.body.request.request_id + '/review', adminToken, { method: 'PATCH', body: { status: 'Rejected', review_note: ' ' } });
  assert.equal(rejectWithoutReason.status, 400);
  (AuditLogModel as any).create = async () => { throw new Error('simulated review audit failure'); };
  try {
    const failedReview = await request('/admin/teacher-leave-requests/' + reapply.body.request.request_id + '/review', adminToken, { method: 'PATCH', body: { status: 'Approved', review_note: 'Approved' } });
    assert.equal(failedReview.status, 500);
  } finally { (AuditLogModel as any).create = originalAuditCreate; }
  const stillPending = await TeacherLeaveRequestModel.findOne({ request_id: reapply.body.request.request_id }).lean();
  assert.equal(stillPending?.status, 'Pending');
  const approved = await request('/admin/teacher-leave-requests/' + reapply.body.request.request_id + '/review', adminToken, { method: 'PATCH', body: { status: 'Approved', review_note: 'Approved for the requested dates.' } });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  assert.equal(approved.body.request.status, 'Approved');

  const overlapIndex = TeacherLeaveRequestModel.schema.indexes().find(([keys, options]: any) => keys.teacher_id === 1 && keys.day_keys === 1 && options.unique === true);
  assert.ok(overlapIndex, 'Unique multikey index must protect overlapping active leave dates.');
  const audits = await AuditLogModel.find({ target_type: 'TeacherLeaveRequest' }).lean();
  assert.ok(audits.some(row => row.action === 'Submitted teacher leave request'));
  assert.ok(audits.some(row => row.action === 'Cancelled teacher leave request'));
  assert.ok(audits.some(row => row.action === 'Reviewed teacher leave request'));
});
