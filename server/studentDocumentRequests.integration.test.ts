import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import { router } from './routes.ts';
import { generateToken } from './auth.ts';
import { UserModel } from './models/User.ts';
import { StudentModel } from './models/Student.ts';
import { StudentDocumentRequestModel } from './models/StudentDocumentRequest.ts';
import { AuditLogModel } from './models/AuditLog.ts';

const BASE_TEST_DATABASE_NAME = 'school_management_integration_test';
const TEST_DATABASE_NAME = `school_mgmt_it_doc_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: any;
let baseUrl = '';

function token(id: string, email: string, role: 'student' | 'parent' | 'teacher' | 'admin' | 'super_admin', name: string, linkedStudentIds: string[] = [], linkedId?: string) {
  return generateToken({ id, email, role, name, linked_student_ids: linkedStudentIds, linked_id: linkedId });
}

async function request(path: string, auth: string, init: { method?: string; body?: unknown } = {}) {
  const response = await fetch(baseUrl + path, {
    method: init.method || 'GET',
    headers: {
      Authorization: 'Bearer ' + auth,
      ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const raw = await response.text();
  let body: any = null;
  try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
  return { status: response.status, body, cacheControl: response.headers.get('cache-control') || '' };
}

before(async () => {
  if (!mongoUri) throw new Error('MONGODB_TEST_URI is required for document-request integration tests.');
  const parsed = new URL(mongoUri);
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || parsed.pathname.replace(/^\//, '') !== BASE_TEST_DATABASE_NAME) {
    throw new Error('Document-request integration tests may only use the isolated localhost integration database.');
  }
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error('A dedicated test JWT_SECRET is required.');
  parsed.pathname = '/' + TEST_DATABASE_NAME;
  await mongoose.connect(parsed.toString());
  // Reset only this process-scoped disposable database before creating indexes.
  await mongoose.connection.db!.dropDatabase();
  await Promise.all([UserModel.init(), StudentModel.init(), StudentDocumentRequestModel.init(), AuditLogModel.init()]);
  await StudentDocumentRequestModel.createIndexes();

  const app = express();
  app.use(express.json());
  app.use(router);
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  baseUrl = 'http://127.0.0.1:' + server.address().port;
});

after(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close((err: Error | undefined) => err ? reject(err) : resolve()));
  if (mongoose.connection.readyState === 1) {
    // Drop only the PID-scoped document-request test database.
    await mongoose.connection.db!.dropDatabase();
    await mongoose.disconnect();
  }
});

test('real MongoDB: document requests enforce ownership, role access, concurrency, transitions and audit history', async () => {
  const users = [
    { record_id: 'DOC-STUDENT-USER', linked_id: 'DOC-STUDENT-A', email: 'doc.student@example.test', name: 'Document Student', role: 'student' },
    { record_id: 'DOC-PARENT-USER', email: 'doc.parent@example.test', name: 'Document Parent', role: 'parent', linked_student_ids: ['DOC-STUDENT-A'] },
    { record_id: 'DOC-OTHER-PARENT', email: 'doc.other@example.test', name: 'Other Parent', role: 'parent' },
    { record_id: 'DOC-TEACHER-USER', email: 'doc.teacher@example.test', name: 'Document Teacher', role: 'teacher' },
    { record_id: 'DOC-ADMIN-USER', email: 'doc.admin@example.test', name: 'Document Admin', role: 'admin' },
    { record_id: 'DOC-ADMIN-USER-2', email: 'doc.admin2@example.test', name: 'Document Admin Two', role: 'admin' },
  ];
  await UserModel.create(users.map((u) => ({ ...u, password_hash: 'integration-only-hash', status: 'active' })));
  await StudentModel.create([
    { record_id: 'DOC-STUDENT-A', admission_no: 'DOC-ADM-A', roll_no: '01', full_name: 'Student A', father_name: 'Parent A', gender: 'Male', class_name: 'Class 5', section: 'A', user_id: 'DOC-STUDENT-USER', parent_user_id: 'DOC-PARENT-USER', academic_status: 'Active' },
    { record_id: 'DOC-STUDENT-B', admission_no: 'DOC-ADM-B', roll_no: '02', full_name: 'Student B', father_name: 'Parent B', gender: 'Female', class_name: 'Class 6', section: 'B', academic_status: 'Active' },
  ]);
  const studentToken = token('DOC-STUDENT-USER', 'doc.student@example.test', 'student', 'Document Student', [], 'DOC-STUDENT-A');
  const staleStudentToken = token('DOC-STUDENT-USER', 'doc.student@example.test', 'student', 'Document Student', [], 'DOC-STUDENT-B');
  const parentToken = token('DOC-PARENT-USER', 'doc.parent@example.test', 'parent', 'Document Parent', ['DOC-STUDENT-A']);
  const staleParentToken = token('DOC-PARENT-USER', 'doc.parent@example.test', 'parent', 'Document Parent', ['DOC-STUDENT-B'], 'DOC-STUDENT-B');
  const otherParentToken = token('DOC-OTHER-PARENT', 'doc.other@example.test', 'parent', 'Other Parent');
  const teacherToken = token('DOC-TEACHER-USER', 'doc.teacher@example.test', 'teacher', 'Document Teacher');
  const adminToken = token('DOC-ADMIN-USER', 'doc.admin@example.test', 'admin', 'Document Admin');
  const adminTwoToken = token('DOC-ADMIN-USER-2', 'doc.admin2@example.test', 'admin', 'Document Admin Two');

  const payload = { student_id: 'DOC-STUDENT-A', document_type: 'Bonafide Certificate', purpose: 'School enrollment confirmation', copies: 1 };
  const unauthenticated = await fetch(baseUrl + '/student/document-requests');
  assert.equal(unauthenticated.status, 401, 'Student document request history must require authentication.');
  const teacherCannotCreate = await request('/student/document-requests', teacherToken, { method: 'POST', body: payload });
  assert.equal(teacherCannotCreate.status, 403, 'Teachers cannot submit student document requests.');
  const teacherCannotReview = await request('/admin/document-requests', teacherToken);
  assert.equal(teacherCannotReview.status, 403, 'Teachers cannot access the administrator request queue.');
  const originalAuditCreate = (AuditLogModel as any).create;
  (AuditLogModel as any).create = async () => { throw new Error('simulated document request audit failure'); };
  try {
    const failedCreate = await request('/student/document-requests', studentToken, { method: 'POST', body: { ...payload, document_type: 'Other' } });
    assert.equal(failedCreate.status, 500);
  } finally {
    (AuditLogModel as any).create = originalAuditCreate;
  }
  assert.equal(await StudentDocumentRequestModel.countDocuments({ requested_by_user_id: 'DOC-STUDENT-USER', document_type: 'Other' }), 0, 'Failed audit must roll back document request creation.');

  const studentCreate = await request('/student/document-requests', studentToken, { method: 'POST', body: payload });
  assert.equal(studentCreate.status, 201, JSON.stringify(studentCreate.body));
  const studentId = studentCreate.body.request.request_id as string;

  const duplicate = await request('/student/document-requests', studentToken, { method: 'POST', body: payload });
  assert.equal(duplicate.status, 409);
  const crossRequesterDuplicate=await request('/student/document-requests',parentToken,{method:'POST',body:payload});
  assert.equal(crossRequesterDuplicate.status,409);

  const parentCreate = await request('/student/document-requests', parentToken, { method: 'POST', body: { ...payload, document_type: 'Fee Certificate' } });
  assert.equal(parentCreate.status, 201, JSON.stringify(parentCreate.body));
  const parentCancel = await request('/student/document-requests/' + parentCreate.body.request.request_id + '/cancel', parentToken, { method: 'POST' });
  assert.equal(parentCancel.status, 200);
  assert.equal(parentCancel.body.request.status, 'Cancelled');
  const parentResubmit = await request('/student/document-requests', parentToken, { method: 'POST', body: { ...payload, document_type: 'Fee Certificate' } });
  assert.equal(parentResubmit.status, 201, 'A cancelled request must no longer block a new active request.');
  const outsider = await request('/student/document-requests', otherParentToken, { method: 'POST', body: payload });
  assert.equal(outsider.status, 403);
  const unrelatedStudent = await request('/student/document-requests', studentToken, { method: 'POST', body: { ...payload, student_id: 'DOC-STUDENT-B', document_type: 'Character Certificate' } });
  assert.equal(unrelatedStudent.status, 403);
  const staleStudentWrongChild = await request('/student/document-requests', staleStudentToken, { method: 'POST', body: { ...payload, student_id: 'DOC-STUDENT-B', document_type: 'Character Certificate' } });
  assert.equal(staleStudentWrongChild.status, 403);
  const staleStudentOwnChild = await request('/student/document-requests', staleStudentToken, { method: 'POST', body: { ...payload, document_type: 'Character Certificate' } });
  assert.equal(staleStudentOwnChild.status, 201, JSON.stringify(staleStudentOwnChild.body));
  const staleParentWrongChild = await request('/student/document-requests', staleParentToken, { method: 'POST', body: { ...payload, student_id: 'DOC-STUDENT-B', document_type: 'Academic Transcript' } });
  assert.equal(staleParentWrongChild.status, 403);

  const pendingToCancel = await request('/student/document-requests', studentToken, { method: 'POST', body: { ...payload, document_type: 'Other' } });
  assert.equal(pendingToCancel.status, 201);
  const outsiderCancel = await request('/student/document-requests/' + pendingToCancel.body.request.request_id + '/cancel', otherParentToken, { method: 'POST' });
  assert.equal(outsiderCancel.status, 403);
  (AuditLogModel as any).create = async () => { throw new Error('simulated cancellation audit failure'); };
  try {
    const failedCancelAudit = await request('/student/document-requests/' + pendingToCancel.body.request.request_id + '/cancel', studentToken, { method: 'POST' });
    assert.equal(failedCancelAudit.status, 500);
  } finally {
    (AuditLogModel as any).create = originalAuditCreate;
  }
  const stillPendingAfterCancelFailure = await StudentDocumentRequestModel.findOne({ request_id: pendingToCancel.body.request.request_id }).lean();
  assert.equal(stillPendingAfterCancelFailure?.status, 'Pending', 'Failed cancellation audit must roll back request status.');
  const studentCancel = await request('/student/document-requests/' + pendingToCancel.body.request.request_id + '/cancel', studentToken, { method: 'POST' });
  assert.equal(studentCancel.status, 200);
  assert.equal(studentCancel.body.request.status, 'Cancelled');
  assert.ok(studentCancel.body.request.cancelled_at);
  const afterCancelResubmit = await request('/student/document-requests', studentToken, { method: 'POST', body: { ...payload, document_type: 'Other' } });
  assert.equal(afterCancelResubmit.status, 201);

  const invalidPurpose = await request('/student/document-requests', studentToken, { method: 'POST', body: { ...payload, document_type: 'Academic Transcript', purpose: 'no' } });
  assert.equal(invalidPurpose.status, 400);
  const invalidCopies = await request('/student/document-requests', studentToken, { method: 'POST', body: { ...payload, document_type: 'Academic Transcript', copies: 6 } });
  assert.equal(invalidCopies.status, 400);
  const invalidType = await request('/student/document-requests', studentToken, { method: 'POST', body: { ...payload, document_type: 'Passport' } });
  assert.equal(invalidType.status, 400);

  const concurrentPayload = { ...payload, document_type: 'Transfer Certificate' };
  const concurrent = await Promise.all([
    request('/student/document-requests', studentToken, { method: 'POST', body: concurrentPayload }),
    request('/student/document-requests', studentToken, { method: 'POST', body: concurrentPayload }),
  ]);
  assert.equal(concurrent.filter((r) => r.status === 201).length, 1);
  assert.equal(concurrent.filter((r) => r.status === 409).length, 1);

  const studentHistory = await request('/student/document-requests', studentToken);
  assert.equal(studentHistory.status, 200);
  assert.match(studentHistory.cacheControl,/no-store/i);
  assert.ok(studentHistory.body.requests.every((r: any) => r.student_id === 'DOC-STUDENT-A'));
  const studentPageOne = await request('/student/document-requests?page=1&limit=2', studentToken);
  const studentPageTwo = await request('/student/document-requests?page=2&limit=2', studentToken);
  assert.equal(studentPageOne.body.requests.length, 2);
  assert.equal(studentPageTwo.body.requests.length, 2);
  assert.ok(studentPageOne.body.has_more);
  assert.equal(new Set([...studentPageOne.body.requests, ...studentPageTwo.body.requests].map((row: any) => row.request_id)).size, 4);
  assert.equal((await request('/student/document-requests?page=0', studentToken)).status, 400);
  assert.ok(studentHistory.body.requests.some((r: any) => r.request_id === parentCreate.body.request.request_id));
  const parentHistory = await request('/student/document-requests', parentToken);
  assert.equal(parentHistory.status, 200);
  assert.match(parentHistory.cacheControl,/no-store/i);
  assert.ok(parentHistory.body.requests.every((r: any) => r.student_id === 'DOC-STUDENT-A'));
  assert.ok(parentHistory.body.requests.some((r: any) => r.request_id === studentId));

  assert.equal((await request('/admin/document-requests', teacherToken)).status, 403);
  assert.equal((await request('/admin/document-requests', parentToken)).status, 403);
  const adminQueue=await request('/admin/document-requests',adminToken);
  assert.equal(adminQueue.status,200);
  assert.ok(adminQueue.body.status_counts.Pending >= 1);
  const adminPageOne = await request('/admin/document-requests?status=All&page=1&limit=2', adminToken);
  const adminPageTwo = await request('/admin/document-requests?status=All&page=2&limit=2', adminToken);
  assert.equal(adminPageOne.body.requests.length, 2);
  assert.equal(adminPageTwo.body.requests.length, 2);
  assert.ok(adminPageOne.body.has_more);
  assert.equal(new Set([...adminPageOne.body.requests, ...adminPageTwo.body.requests].map((row: any) => row.request_id)).size, 4);
  assert.equal((await request('/admin/document-requests?status=Invalid', adminToken)).status, 400);
  assert.equal((await request('/admin/document-requests?page=0', adminToken)).status, 400);
  const cancelledQueue = await request('/admin/document-requests?status=Cancelled', adminToken);
  assert.ok(cancelledQueue.body.total >= 2);
  const staleStudentHistory = await request('/student/document-requests', staleStudentToken);
  assert.equal(staleStudentHistory.status, 200);
  assert.ok(staleStudentHistory.body.requests.every((row: any) => row.student_id === 'DOC-STUDENT-A'));
  const staleParentHistory = await request('/student/document-requests', staleParentToken);
  assert.equal(staleParentHistory.status, 200);
  assert.ok(staleParentHistory.body.requests.every((row: any) => row.student_id === 'DOC-STUDENT-A'));
  assert.match(adminQueue.cacheControl,/no-store/i);
  assert.equal((await request('/admin/document-requests/' + studentId, studentToken, { method: 'PATCH', body: { status: 'Approved' } })).status, 403);

  const rejectWithoutReason = await request('/admin/document-requests/' + studentId, adminToken, { method: 'PATCH', body: { status: 'Rejected' } });
  assert.equal(rejectWithoutReason.status, 400);
  const approve = await request('/admin/document-requests/' + studentId, adminToken, { method: 'PATCH', body: { status: 'Approved' } });
  assert.equal(approve.status, 200, JSON.stringify(approve.body));
  const skipTransition = await request('/admin/document-requests/' + studentId, adminToken, { method: 'PATCH', body: { status: 'Issued' } });
  assert.equal(skipTransition.status, 409);
  const ready = await request('/admin/document-requests/' + studentId, adminToken, { method: 'PATCH', body: { status: 'Ready' } });
  assert.equal(ready.status, 200);
  const issued = await request('/admin/document-requests/' + studentId, adminToken, { method: 'PATCH', body: { status: 'Issued' } });
  assert.equal(issued.status, 200);
  const closed = await request('/admin/document-requests/' + studentId, adminToken, { method: 'PATCH', body: { status: 'Rejected', admin_note: 'Too late' } });
  assert.equal(closed.status, 409);
  const cancelIssued = await request('/student/document-requests/' + studentId + '/cancel', studentToken, { method: 'POST' });
  assert.equal(cancelIssued.status, 409, 'Issued requests cannot be cancelled by requesters.');

  const concurrentReviewRequest = await request('/student/document-requests', studentToken, {
    method: 'POST', body: { ...payload, document_type: 'Academic Transcript' },
  });
  assert.equal(concurrentReviewRequest.status, 201);
  const concurrentReviewId = concurrentReviewRequest.body.request.request_id;
  const reviewRace = await Promise.all([
    request('/admin/document-requests/' + concurrentReviewId, adminToken, { method: 'PATCH', body: { status: 'Approved' } }),
    request('/admin/document-requests/' + concurrentReviewId, adminTwoToken, { method: 'PATCH', body: { status: 'Approved', admin_note: 'Second concurrent approval' } }),
  ]);
  assert.deepEqual(reviewRace.map(result => result.status).sort(), [200, 409], JSON.stringify(reviewRace));
  const reviewRaceRow = await StudentDocumentRequestModel.findOne({ request_id: concurrentReviewId }).lean();
  assert.equal(reviewRaceRow?.status, 'Approved', 'Concurrent duplicate approvals must not overwrite the first committed review.');

  const auditRollbackId = afterCancelResubmit.body.request.request_id;
  (AuditLogModel as any).create = async () => { throw new Error('simulated document review audit failure'); };
  try {
    const failedReviewAudit = await request('/admin/document-requests/' + auditRollbackId, adminToken, { method: 'PATCH', body: { status: 'Approved' } });
    assert.equal(failedReviewAudit.status, 500);
  } finally {
    (AuditLogModel as any).create = originalAuditCreate;
  }
  const stillPending = await StudentDocumentRequestModel.findOne({ request_id: auditRollbackId }).lean();
  assert.equal(stillPending?.status, 'Pending', 'Failed review audit must roll back the status change.');

  const auditCount = await AuditLogModel.countDocuments({ target_type: 'StudentDocumentRequest' });
  assert.ok(auditCount >= 4, 'submission and review actions should be audited');
  const parentCanSeeChildRequest = await request('/student/document-requests', parentToken);
  assert.ok(parentCanSeeChildRequest.body.requests.some((r: any) => r.request_id === studentId));
  assert.equal(parentCanSeeChildRequest.body.requests.some((r: any) => r.student_id === 'DOC-STUDENT-B'), false);
  const parentCreatedAnother=await request('/student/document-requests',parentToken,{method:'POST',body:{...payload,document_type:'Bonafide Certificate'}});
  assert.equal(parentCreatedAnother.status,201);
  await UserModel.updateOne({record_id:'DOC-PARENT-USER'},{$set:{linked_student_ids:[],linked_id:''}});
  await StudentModel.updateOne({record_id:'DOC-STUDENT-A'},{$set:{parent_user_id:''}});
  const parentHistoryAfterUnlink=await request('/student/document-requests',parentToken);
  assert.equal(parentHistoryAfterUnlink.status,200);
  assert.equal(parentHistoryAfterUnlink.body.requests.length,0);
  await UserModel.updateOne({ record_id: 'DOC-ADMIN-USER' }, { $set: { role: 'teacher' } });
  const revokedAdminQueue = await request('/admin/document-requests', adminToken);
  assert.equal(revokedAdminQueue.status, 403);
});
