import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import { router } from './routes.ts';
import { generateToken } from './auth.ts';
import { UserModel } from './models/User.ts';
import { StudentModel } from './models/Student.ts';
import { TeacherModel } from './models/Teacher.ts';
import { TeacherAssignmentModel } from './models/TeacherAssignment.ts';
import { LeaveRequestModel } from './models/LeaveRequest.ts';
import { AuditLogModel } from './models/AuditLog.ts';

const BASE_TEST_DATABASE_NAME = 'school_management_integration_test';
const TEST_DATABASE_NAME = `school_mgmt_it_leave_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: any;
let baseUrl = '';

function token(user: { id: string; email: string; role: 'student' | 'teacher' | 'parent'; name: string; linked_id?: string }) {
  return generateToken({ ...user, linked_student_ids: [] });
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
  if (!mongoUri) throw new Error('MONGODB_TEST_URI is required for the real MongoDB integration suite.');
  const parsed = new URL(mongoUri);
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || parsed.pathname.replace(/^\//, '') !== BASE_TEST_DATABASE_NAME) {
    throw new Error('Leave request tests may only use the isolated localhost integration database. Refusing any other MongoDB target.');
  }
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error('A dedicated test JWT_SECRET is required.');
  parsed.pathname = '/' + TEST_DATABASE_NAME;
  await mongoose.connect(parsed.toString());
  // This process-scoped database is disposable; reset it before creating test-only indexes.

  await Promise.all([
    UserModel.init(), StudentModel.init(), TeacherModel.init(), TeacherAssignmentModel.init(), AuditLogModel.init(),
  ]);
  await LeaveRequestModel.createIndexes();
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
  if (server) await new Promise<void>((resolve, reject) => server.close((error: Error | undefined) => error ? reject(error) : resolve()));
  if (mongoose.connection.readyState === 1) {
    // Drop only this PID-scoped leave-request test database.
    await mongoose.connection.db!.dropDatabase();
    await mongoose.disconnect();
  }
});

test('real MongoDB: student ownership, overlapping request races, teacher scope, atomic review and audit trail', async () => {
  const studentUser = await UserModel.create({
    record_id: 'LEAVE-STUDENT-USER', email: 'leave-student@example.test', password_hash: 'integration-only',
    name: 'Leave Student', role: 'student', status: 'active', linked_id: 'LEAVE-STUDENT',
  });
  const otherStudentUser = await UserModel.create({
    record_id: 'LEAVE-OTHER-STUDENT-USER', email: 'leave-other-student@example.test', password_hash: 'integration-only',
    name: 'Other Student', role: 'student', status: 'active', linked_id: 'LEAVE-OTHER-STUDENT',
  });
  const teacherUser = await UserModel.create({
    record_id: 'LEAVE-TEACHER-USER', email: 'leave-teacher@example.test', password_hash: 'integration-only',
    name: 'Leave Teacher', role: 'teacher', status: 'active', linked_id: 'LEAVE-TEACHER',
  });
  const otherTeacherUser = await UserModel.create({
    record_id: 'LEAVE-OTHER-TEACHER-USER', email: 'leave-other-teacher@example.test', password_hash: 'integration-only',
    name: 'Other Teacher', role: 'teacher', status: 'active', linked_id: 'LEAVE-OTHER-TEACHER',
  });
  const parentUser = await UserModel.create({
    record_id: 'LEAVE-PARENT-USER', email: 'leave-parent@example.test', password_hash: 'integration-only',
    name: 'Leave Parent', role: 'parent', status: 'active',
  });

  await StudentModel.create([
    { record_id: 'LEAVE-STUDENT', user_id: studentUser.record_id, admission_no: 'LEAVE-ADM-A', roll_no: 'L-01', full_name: 'Leave Student', father_name: 'Parent A', gender: 'Male', class_name: 'Class 5', section: 'A', academic_status: 'Active' },
    { record_id: 'LEAVE-OTHER-STUDENT', user_id: otherStudentUser.record_id, admission_no: 'LEAVE-ADM-B', roll_no: 'L-02', full_name: 'Other Student', father_name: 'Parent B', gender: 'Female', class_name: 'Class 9', section: 'B', academic_status: 'Active' },
  ]);
  await TeacherModel.create([
    { record_id: 'LEAVE-TEACHER', user_id: teacherUser.record_id, name: 'Leave Teacher', subject: 'Math', classes: ['Class 5'], status: 'Active' },
    { record_id: 'LEAVE-OTHER-TEACHER', user_id: otherTeacherUser.record_id, name: 'Other Teacher', subject: 'Science', classes: ['Class 9'], status: 'Active' },
  ]);
  await TeacherAssignmentModel.create([
    { teacher_id: 'LEAVE-TEACHER', teacher_name: 'Leave Teacher', class_name: 'Class 5', section: 'A', subject: 'Math', academic_session: '2026-2027', assigned_date: '2026-11-01' },
    { teacher_id: 'LEAVE-OTHER-TEACHER', teacher_name: 'Other Teacher', class_name: 'Class 9', section: 'B', subject: 'Science', academic_session: '2026-2027', assigned_date: '2026-11-01' },
  ]);

  const studentToken = token({ id: studentUser.record_id!, email: studentUser.email, role: 'student', name: studentUser.name, linked_id: 'LEAVE-STUDENT' });
  const otherStudentToken = token({ id: otherStudentUser.record_id!, email: otherStudentUser.email, role: 'student', name: otherStudentUser.name, linked_id: 'LEAVE-OTHER-STUDENT' });
  const teacherToken = token({ id: teacherUser.record_id!, email: teacherUser.email, role: 'teacher', name: teacherUser.name, linked_id: 'LEAVE-TEACHER' });
  const staleTeacherToken = token({ id: teacherUser.record_id!, email: teacherUser.email, role: 'teacher', name: teacherUser.name, linked_id: 'LEAVE-OTHER-TEACHER' });
  const staleStudentToken = token({ id: studentUser.record_id!, email: studentUser.email, role: 'student', name: studentUser.name, linked_id: 'LEAVE-OTHER-STUDENT' });
  const otherTeacherToken = token({ id: otherTeacherUser.record_id!, email: otherTeacherUser.email, role: 'teacher', name: otherTeacherUser.name, linked_id: 'LEAVE-OTHER-TEACHER' });
  const parentToken = token({ id: parentUser.record_id!, email: parentUser.email, role: 'parent', name: parentUser.name });

  const base = new Date();
  base.setUTCDate(base.getUTCDate() + 15);
  const day = (offset: number) => {
    const d = new Date(base);
    d.setUTCDate(d.getUTCDate() + offset);
    return d.toISOString().slice(0, 10);
  };
  const payload = (from: string, to: string, reason = 'Medical appointment') => ({ from_date: from, to_date: to, reason });

  const parentBlocked = await request('/student/leave-requests', parentToken, { method: 'POST', body: payload(day(0), day(0)) });
  assert.equal(parentBlocked.status, 403);
  const invalidDate = await request('/student/leave-requests', studentToken, { method: 'POST', body: payload('2026-02-30', '2026-03-01') });
  assert.equal(invalidDate.status, 400);
  const tooLong = await request('/student/leave-requests', studentToken, { method: 'POST', body: payload(day(0), day(30)) });
  assert.equal(tooLong.status, 400);

  const originalAuditCreate=(AuditLogModel as any).create;
  (AuditLogModel as any).create=async()=>{throw new Error('simulated leave submission audit failure');};
  try{
    const failedCreate=await request('/student/leave-requests',studentToken,{method:'POST',body:payload(day(5),day(5),'Audit rollback test')});
    assert.equal(failedCreate.status,500);
  }finally{(AuditLogModel as any).create=originalAuditCreate;}
  assert.equal(await LeaveRequestModel.countDocuments({student_id:'LEAVE-STUDENT',from_date:day(5)}),0,'Failed audit must roll back leave submission.');

  const initial = await request('/student/leave-requests', studentToken, { method: 'POST', body: payload(day(0), day(2)) });
  assert.equal(initial.status, 201, JSON.stringify(initial.body));

  const staleStudentLinkRequest = await request('/student/leave-requests', staleStudentToken, { method: 'POST', body: payload(day(6), day(7), 'Stale token must use live student link') });
  assert.equal(staleStudentLinkRequest.status, 201, JSON.stringify(staleStudentLinkRequest.body));
  assert.equal(staleStudentLinkRequest.body.request.student_id, 'LEAVE-STUDENT');
  const otherStudentRequest = await request('/student/leave-requests', otherStudentToken, { method: 'POST', body: payload(day(7), day(7), 'Other student leave') });
  assert.equal(otherStudentRequest.status, 201, JSON.stringify(otherStudentRequest.body));
  const duplicateOverlap = await request('/student/leave-requests', studentToken, { method: 'POST', body: payload(day(2), day(3), 'Overlapping days') });
  assert.equal(duplicateOverlap.status, 409);

  // Both requests pass the preflight overlap query when run concurrently; the unique multikey index admits only one.
  const concurrent = await Promise.all([
    request('/student/leave-requests', studentToken, { method: 'POST', body: payload(day(10), day(12), 'Concurrent request A') }),
    request('/student/leave-requests', studentToken, { method: 'POST', body: payload(day(12), day(14), 'Concurrent request B') }),
  ]);
  assert.deepEqual(concurrent.map(result => result.status).sort(), [201, 409]);

  const otherStudentHistory = await request('/student/leave-requests/mine', otherStudentToken);
  assert.equal(otherStudentHistory.status, 200);
  assert.deepEqual(otherStudentHistory.body.requests.map((row: any) => row.student_id), ['LEAVE-OTHER-STUDENT']);
  const staleStudentHistory = await request('/student/leave-requests/mine', staleStudentToken);
  assert.equal(staleStudentHistory.status, 200);
  assert.ok(staleStudentHistory.body.requests.every((row: any) => row.student_id === 'LEAVE-STUDENT'));
  const teacherHistory = await request('/teacher/leave-requests', teacherToken);
  assert.equal(teacherHistory.status, 200);
  assert.match(teacherHistory.cacheControl,/no-store/i);
  assert.ok(teacherHistory.body.requests.every((row: any) => row.class_name === 'Class 5' && row.section === 'A'));
  const staleTeacherHistory = await request('/teacher/leave-requests', staleTeacherToken);
  assert.equal(staleTeacherHistory.status, 200);
  assert.ok(staleTeacherHistory.body.requests.every((row: any) => row.class_name === 'Class 5' && row.section === 'A'));
  const otherTeacherHistory = await request('/teacher/leave-requests', otherTeacherToken);
  assert.equal(otherTeacherHistory.status, 200);
  const otherTeacherProfile = await TeacherModel.findOne({ record_id: 'LEAVE-OTHER-TEACHER' }).lean();
  const otherTeacherAssignments = await TeacherAssignmentModel.find({ teacher_id: 'LEAVE-OTHER-TEACHER' }).lean();
  const otherStudentLeaveRequests = await LeaveRequestModel.find({ student_id: 'LEAVE-OTHER-STUDENT' }).lean();
  assert.equal(
    otherTeacherHistory.body.requests.length,
    1,
    JSON.stringify({ otherTeacherProfile, otherTeacherAssignments, otherStudentLeaveRequests, response: otherTeacherHistory.body })
  );

  await TeacherModel.updateOne({ record_id: 'LEAVE-TEACHER' }, { $set: { status: 'Suspended' } });
  const suspendedTeacherHistory = await request('/teacher/leave-requests', teacherToken);
  assert.equal(suspendedTeacherHistory.status, 404, 'An active login must not bypass a suspended teacher profile.');
  const suspendedTeacherReview = await request('/teacher/leave-requests/' + initial.body.request.request_id + '/review', teacherToken, {
    method: 'PATCH', body: { status: 'Approved', review_note: 'Suspended teacher must be blocked' },
  });
  assert.equal(suspendedTeacherReview.status, 404, 'Suspended teacher profiles must not approve leave requests.');
  await TeacherModel.updateOne({ record_id: 'LEAVE-TEACHER' }, { $set: { status: 'Active' } });

  const initialId = initial.body.request.request_id;
  const unauthorizedReview = await request('/teacher/leave-requests/' + initialId + '/review', otherTeacherToken, {
    method: 'PATCH', body: { status: 'Approved' },
  });
  assert.equal(unauthorizedReview.status, 403);
  const staleTeacherWrongClassReview = await request('/teacher/leave-requests/' + otherStudentRequest.body.request.request_id + '/review', staleTeacherToken, {
    method: 'PATCH', body: { status: 'Approved' },
  });
  assert.equal(staleTeacherWrongClassReview.status, 403);

  const staleTeacherOwnClassReview = await request('/teacher/leave-requests/' + staleStudentLinkRequest.body.request.request_id + '/review', staleTeacherToken, {
    method: 'PATCH', body: { status: 'Approved', review_note: 'Live teacher link verified' },
  });
  assert.equal(staleTeacherOwnClassReview.status, 200, JSON.stringify(staleTeacherOwnClassReview.body));
  const duplicateApprovedDate = await request('/student/leave-requests', staleStudentToken, {
    method: 'POST', body: payload(day(7), day(8), 'Approved dates cannot be requested again'),
  });
  assert.equal(duplicateApprovedDate.status, 409);

  const originalAuditForReview=(AuditLogModel as any).create;
  (AuditLogModel as any).create=async()=>{throw new Error('simulated leave review audit failure');};
  try{
    const failedReview=await request('/teacher/leave-requests/'+initial.body.request.request_id+'/review',teacherToken,{method:'PATCH',body:{status:'Approved',review_note:'Audit rollback'}});
    assert.equal(failedReview.status,500);
  }finally{(AuditLogModel as any).create=originalAuditForReview;}
  const pendingAfterFailedAudit=await LeaveRequestModel.findOne({request_id:initial.body.request.request_id}).lean();
  assert.equal(pendingAfterFailedAudit?.status,'Pending','Failed audit must roll back the review decision.');

  // Two teachers cannot race two different decisions onto the same Pending request.
  const reviewRace = await Promise.all([
    request('/teacher/leave-requests/' + initialId + '/review', staleTeacherToken, { method: 'PATCH', body: { status: 'Approved', review_note: 'Approved by integration test' } }),
    request('/teacher/leave-requests/' + initialId + '/review', teacherToken, { method: 'PATCH', body: { status: 'Rejected', review_note: 'Conflicting decision' } }),
  ]);
  assert.deepEqual(reviewRace.map(result => result.status).sort(), [200, 409]);
  const stored = await LeaveRequestModel.findOne({ request_id: initialId }).lean();
  assert.ok(['Approved', 'Rejected'].includes(String(stored?.status)));
  assert.ok(stored?.reviewer_id);
  assert.ok(stored?.reviewed_at);

  const history = await request('/student/leave-requests/mine', studentToken);
  assert.equal(history.status, 200);
  assert.match(history.cacheControl,/no-store/i);
  assert.ok(history.body.requests.every((row: any) => row.student_id === 'LEAVE-STUDENT'));
  const audits = await AuditLogModel.find({ target_type: 'LeaveRequest' }).lean();
  assert.ok(audits.some(row => row.action === 'Submitted Leave Request'));
  assert.equal(audits.filter(row => ['Approved Leave Request', 'Rejected Leave Request'].includes(row.action)).length, 2);
  const overlapIndex = LeaveRequestModel.schema.indexes().find(([keys, options]: any) =>
    keys.student_id === 1 && keys.overlap_day_keys === 1 && options.unique === true &&
    options.partialFilterExpression?.active_for_overlap === true
  );
  assert.ok(overlapIndex, 'A unique active-day index must protect concurrent overlapping requests.');
});
