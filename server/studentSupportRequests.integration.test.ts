import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import { router } from './routes.ts';
import { generateToken } from './auth.ts';
import { UserModel } from './models/User.ts';
import { StudentModel } from './models/Student.ts';
import { StudentSupportRequestModel } from './models/StudentSupportRequest.ts';
import { AuditLogModel } from './models/AuditLog.ts';

const BASE_TEST_DATABASE_NAME = 'school_management_integration_test';
const TEST_DATABASE_NAME = `school_mgmt_it_support_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: any;
let baseUrl = '';

function token(id: string, email: string, role: 'student' | 'parent' | 'admin' | 'teacher', name: string, linkedId?: string, linkedStudentIds: string[] = []) {
  return generateToken({ id, email, role, name, linked_id: linkedId, linked_student_ids: linkedStudentIds });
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
  if (!mongoUri) throw new Error('MONGODB_TEST_URI is required for support-request integration tests.');
  const parsed = new URL(mongoUri);
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || parsed.pathname.replace(/^\//, '') !== BASE_TEST_DATABASE_NAME) {
    throw new Error('Support-request tests may only use localhost and the isolated integration-test database.');
  }
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error('A dedicated test JWT_SECRET is required.');
  parsed.pathname = '/' + TEST_DATABASE_NAME;
  await mongoose.connect(parsed.toString());
  // Reset only this PID-scoped disposable database before creating indexes.
  await mongoose.connection.db!.dropDatabase();
  await Promise.all([UserModel.init(), StudentModel.init(), StudentSupportRequestModel.init(), AuditLogModel.init()]);
  await StudentSupportRequestModel.createIndexes();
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

test('real MongoDB: live student/parent ownership, active account checks, duplicate protection, withdrawal and atomic admin review', async () => {
  const studentUser = await UserModel.create({
    record_id: 'SUPPORT-STUDENT-USER', email: 'support-student@example.test', password_hash: 'integration-only',
    name: 'Support Student', role: 'student', status: 'active', linked_id: 'SUPPORT-STUDENT-A',
  });
  const otherStudentUser = await UserModel.create({
    record_id: 'SUPPORT-OTHER-STUDENT-USER', email: 'support-other@example.test', password_hash: 'integration-only',
    name: 'Other Student', role: 'student', status: 'active', linked_id: 'SUPPORT-STUDENT-B',
  });
  const parentUser = await UserModel.create({
    record_id: 'SUPPORT-PARENT-USER', email: 'support-parent@example.test', password_hash: 'integration-only',
    name: 'Support Parent', role: 'parent', status: 'active', linked_id: 'SUPPORT-STUDENT-A', linked_student_ids: ['SUPPORT-STUDENT-A'],
  });
  const legacyAdmissionStudentUser = await UserModel.create({
    record_id: 'SUPPORT-LEGACY-ADMISSION-USER', email: 'support-legacy-admission@example.test', password_hash: 'integration-only',
    name: 'Legacy Admission Student', role: 'student', status: 'active', linked_id: 'SUPPORT-LEGACY-ADM',
  });
  const admin = await UserModel.create({
    record_id: 'SUPPORT-ADMIN', email: 'support-admin@example.test', password_hash: 'integration-only',
    name: 'Support Admin', role: 'admin', status: 'active',
  });
  const inactiveAdmin = await UserModel.create({
    record_id: 'SUPPORT-INACTIVE-ADMIN', email: 'support-inactive@example.test', password_hash: 'integration-only',
    name: 'Inactive Admin', role: 'admin', status: 'inactive',
  });
  const teacher = await UserModel.create({
    record_id: 'SUPPORT-TEACHER', email: 'support-teacher@example.test', password_hash: 'integration-only',
    name: 'Support Teacher', role: 'teacher', status: 'active',
  });
  await StudentModel.create([
    { record_id: 'SUPPORT-STUDENT-A', admission_no: 'SUPPORT-ADM-A', roll_no: 'S-01', full_name: 'Support Student A', father_name: 'Parent A', gender: 'Male', class_name: 'Class 5', section: 'A', parent_user_id: parentUser.record_id, academic_status: 'Active' },
    { record_id: 'SUPPORT-STUDENT-B', user_id: otherStudentUser.record_id, admission_no: 'SUPPORT-ADM-B', roll_no: 'S-02', full_name: 'Other Student B', father_name: 'Parent B', gender: 'Female', class_name: 'Class 6', section: 'B', academic_status: 'Active' },
    { record_id: 'SUPPORT-LEGACY-ADMISSION', admission_no: 'SUPPORT-LEGACY-ADM', roll_no: 'S-03', full_name: 'Legacy Admission Student', father_name: 'Parent Legacy', gender: 'Male', class_name: 'Class 7', section: 'A', academic_status: 'Active' },
  ]);
  await UserModel.updateOne({record_id:parentUser.record_id},{$addToSet:{linked_student_ids:'SUPPORT-LEGACY-ADM'}});
  await StudentModel.updateOne({record_id:'SUPPORT-LEGACY-ADMISSION'},{$set:{parent_user_id:parentUser.record_id}});

  const studentToken = token(studentUser.record_id!, studentUser.email, 'student', studentUser.name, 'SUPPORT-STUDENT-B');
  const legacyAdmissionToken = token(legacyAdmissionStudentUser.record_id!, legacyAdmissionStudentUser.email, 'student', legacyAdmissionStudentUser.name, 'SUPPORT-LEGACY-ADM');
  const parentToken = token(parentUser.record_id!, parentUser.email, 'parent', parentUser.name, 'SUPPORT-STUDENT-B', ['SUPPORT-STUDENT-B']);
  const adminToken = token(admin.record_id!, admin.email, 'admin', admin.name);
  const inactiveAdminToken = token(inactiveAdmin.record_id!, inactiveAdmin.email, 'admin', inactiveAdmin.name);
  const teacherToken = token(teacher.record_id!, teacher.email, 'teacher', teacher.name);
  const payload = { student_id: 'SUPPORT-STUDENT-A', request_type: 'Scholarship', academic_year: '2026-2027', reason: 'Family financial circumstances require assistance.', requested_support: 'Partial tuition scholarship' };

  const teacherDenied = await request('/student/support-requests', teacherToken);
  assert.equal(teacherDenied.status, 403);
  const inactiveAdminDenied = await request('/admin/support-requests', inactiveAdminToken);
  assert.equal(inactiveAdminDenied.status, 403);

  const originalAuditCreate = (AuditLogModel as any).create;
  (AuditLogModel as any).create = async () => { throw new Error('simulated support request audit failure'); };
  try {
    const failed = await request('/student/support-requests', studentToken, { method: 'POST', body: payload });
    assert.equal(failed.status, 500);
  } finally { (AuditLogModel as any).create = originalAuditCreate; }
  assert.equal(await StudentSupportRequestModel.countDocuments({ student_id: 'SUPPORT-STUDENT-A' }), 0, 'Failed audit must roll back request creation.');

  // JWT says student B, but the live account has a legacy link to A. Only live A is authorized.
  const created = await request('/student/support-requests', studentToken, { method: 'POST', body: payload });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.request.student_id, 'SUPPORT-STUDENT-A');
  const legacyAdmissionCreated = await request('/student/support-requests', legacyAdmissionToken, { method: 'POST', body: { ...payload, student_id: 'SUPPORT-LEGACY-ADM', request_type: 'FeeConcession' } });
  assert.equal(legacyAdmissionCreated.status, 201, 'Legacy student links using admission_no must resolve to the live student profile.');
  assert.equal(legacyAdmissionCreated.body.request.student_id, 'SUPPORT-LEGACY-ADMISSION');

  const staleStudentDenied = await request('/student/support-requests', studentToken, { method: 'POST', body: { ...payload, student_id: 'SUPPORT-STUDENT-B', request_type: 'FeeConcession' } });
  assert.equal(staleStudentDenied.status, 403);

  const duplicateParent = await request('/student/support-requests', parentToken, { method: 'POST', body: payload });
  assert.equal(duplicateParent.status, 409, 'Student and parent must share one active request constraint.');
  const studentHistory = await request('/student/support-requests', studentToken);
  assert.equal(studentHistory.status, 200);
  assert.match(studentHistory.cacheControl, /no-store/i);
  assert.equal(studentHistory.body.requests.length, 1);

  const wrongChildParent = await request('/student/support-requests', parentToken, { method: 'POST', body: { ...payload, student_id: 'SUPPORT-STUDENT-B', request_type: 'FeeConcession' } });
  assert.equal(wrongChildParent.status, 403);
  const parentCreated = await request('/student/support-requests', parentToken, { method: 'POST', body: { ...payload, request_type: 'FeeConcession' } });
  assert.equal(parentCreated.status, 201, JSON.stringify(parentCreated.body));
  const parentLegacyRequest = await request('/student/support-requests', parentToken, { method: 'POST', body: { ...payload, student_id: 'SUPPORT-LEGACY-ADM', request_type: 'Scholarship', academic_year: '2027-2028' } });
  assert.equal(parentLegacyRequest.status, 201, 'Parent live links may resolve legacy children by admission number.');
  const studentNextYearRequest = await request('/student/support-requests', studentToken, { method: 'POST', body: { ...payload, academic_year: '2027-2028' } });
  assert.equal(studentNextYearRequest.status, 201);
  const studentHistoryAfterParentApplication = await request('/student/support-requests', studentToken);
  assert.equal(studentHistoryAfterParentApplication.status, 200);
  assert.ok(studentHistoryAfterParentApplication.body.requests.some((row: any) => row.request_id === parentCreated.body.request.request_id), 'A student must see an application submitted by their linked parent.');

  const withdraw = await request('/student/support-requests/' + parentCreated.body.request.request_id + '/withdraw', parentToken, { method: 'PATCH' });
  assert.equal(withdraw.status, 200);
  assert.equal(withdraw.body.request.status, 'Withdrawn');
  const reapply = await request('/student/support-requests', parentToken, { method: 'POST', body: { ...payload, request_type: 'FeeConcession' } });
  assert.equal(reapply.status, 201, 'Withdrawal must release the active request slot.');

  const studentPageOne = await request('/student/support-requests?page=1&limit=2', studentToken);
  const studentPageTwo = await request('/student/support-requests?page=2&limit=2', studentToken);
  assert.equal(studentPageOne.body.requests.length,2);
  assert.equal(studentPageTwo.body.requests.length,2);
  assert.ok(studentPageOne.body.has_more);
  assert.equal(new Set([...studentPageOne.body.requests,...studentPageTwo.body.requests].map((row:any)=>row.request_id)).size,4);
  const parentPageOne = await request('/student/support-requests?page=1&limit=2', parentToken);
  const parentPageTwo = await request('/student/support-requests?page=2&limit=2', parentToken);
  const parentPageThree = await request('/student/support-requests?page=3&limit=2', parentToken);
  assert.equal(parentPageOne.body.requests.length,2);
  assert.equal(parentPageTwo.body.requests.length,2);
  assert.equal(parentPageThree.body.requests.length,2);
  const allParentPages=[...parentPageOne.body.requests,...parentPageTwo.body.requests,...parentPageThree.body.requests];
  assert.ok(allParentPages.some((row:any)=>row.request_id===legacyAdmissionCreated.body.request.request_id));
  assert.ok(allParentPages.some((row:any)=>row.request_id===parentLegacyRequest.body.request.request_id));
  assert.equal((await request('/student/support-requests?page=0',studentToken)).status,400);

  const adminQueue = await request('/admin/support-requests', adminToken);
  assert.equal(adminQueue.status, 200);
  assert.match(adminQueue.cacheControl, /no-store/i);
  assert.ok(adminQueue.body.status_counts.Pending >= 4);
  const adminPageOne=await request('/admin/support-requests?status=All&page=1&limit=2',adminToken);
  const adminPageTwo=await request('/admin/support-requests?status=All&page=2&limit=2',adminToken);
  assert.equal(adminPageOne.body.requests.length,2);
  assert.equal(adminPageTwo.body.requests.length,2);
  assert.ok(adminPageOne.body.has_more);
  assert.equal(new Set([...adminPageOne.body.requests,...adminPageTwo.body.requests].map((row:any)=>row.request_id)).size,4);
  assert.equal((await request('/admin/support-requests?status=Invalid',adminToken)).status,400);
  assert.equal((await request('/admin/support-requests?page=0',adminToken)).status,400);
  const rejectWithoutReason = await request('/admin/support-requests/' + created.body.request.request_id + '/review', adminToken, { method: 'PATCH', body: { status: 'Rejected', review_note: '  ' } });
  assert.equal(rejectWithoutReason.status, 400);
  const approveWithoutTerms = await request('/admin/support-requests/' + created.body.request.request_id + '/review', adminToken, { method: 'PATCH', body: { status: 'Approved', review_note: '  ' } });
  assert.equal(approveWithoutTerms.status, 400);

  (AuditLogModel as any).create = async () => { throw new Error('simulated support review audit failure'); };
  try {
    const failedReview = await request('/admin/support-requests/' + created.body.request.request_id + '/review', adminToken, { method: 'PATCH', body: { status: 'Approved', review_note: 'Reviewed' } });
    assert.equal(failedReview.status, 500);
  } finally { (AuditLogModel as any).create = originalAuditCreate; }
  const pendingAfterAuditFailure = await StudentSupportRequestModel.findOne({ request_id: created.body.request.request_id }).lean();
  assert.equal(pendingAfterAuditFailure?.status, 'Pending', 'Failed audit must roll back admin review.');

  const approved = await request('/admin/support-requests/' + created.body.request.request_id + '/review', adminToken, { method: 'PATCH', body: { status: 'Approved', review_note: 'Scholarship approved.' } });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  assert.equal(approved.body.request.status, 'Approved');

  await UserModel.updateOne({ record_id: parentUser.record_id }, { $set: { linked_id: '', linked_student_ids: [] } });
  await StudentModel.updateOne({ record_id: 'SUPPORT-STUDENT-A' }, { $set: { parent_user_id: '' } });
  const parentAfterUnlink = await request('/student/support-requests', parentToken);
  assert.equal(parentAfterUnlink.status, 200);
  assert.equal(parentAfterUnlink.body.requests.length, 0, 'Parent must lose visibility after unlink.');
  const parentCreateAfterUnlink = await request('/student/support-requests', parentToken, { method: 'POST', body: { ...payload, request_type: 'FeeConcession' } });
  assert.equal(parentCreateAfterUnlink.status, 403);

  const activeUniqueIndex = StudentSupportRequestModel.schema.indexes().find(([keys, options]: any) => keys.student_id === 1 && keys.academic_year === 1 && keys.request_type === 1 && options.unique === true);
  assert.ok(activeUniqueIndex, 'A partial unique index must prevent concurrent active requests.');

  const audits = await AuditLogModel.find({ target_type: 'StudentSupportRequest' }).lean();
  assert.ok(audits.some(row => row.action === 'Submitted student support request'));
  assert.ok(audits.some(row => row.action === 'Withdrew student support request'));
  assert.ok(audits.some(row => row.action === 'Reviewed student support request'));
});
