import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import { router } from './routes.ts';
import { generateToken } from './auth.ts';
import { UserModel } from './models/User.ts';
import { StudentModel } from './models/Student.ts';
import { ResultModel } from './models/Result.ts';
import { ExamResultRecheckRequestModel } from './models/ExamResultRecheckRequest.ts';
import { AuditLogModel } from './models/AuditLog.ts';

const BASE_TEST_DATABASE_NAME = 'school_management_integration_test';
const TEST_DATABASE_NAME = `school_mgmt_it_rechecks_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: any;
let baseUrl = '';

type Role = 'parent' | 'super_admin' | 'teacher' | 'student';
function token(user: { id: string; email: string; role: Role; name: string; linked_id?: string; linked_student_ids?: string[] }) {
  return generateToken({ ...user, linked_student_ids: user.linked_student_ids || [] });
}
async function request(path: string, auth: string, init: { method?: string; body?: unknown } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: init.method || 'GET',
    headers: { Authorization: `Bearer ${auth}`, ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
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
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || parsed.pathname.substring(1) !== BASE_TEST_DATABASE_NAME) {
    throw new Error(`Integration tests may only use localhost database "${BASE_TEST_DATABASE_NAME}". Refusing to connect elsewhere.`);
  }
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error('A dedicated 32+ character test JWT_SECRET must be provided by CI.');
  parsed.pathname = '/' + TEST_DATABASE_NAME;
  await mongoose.connect(parsed.toString());
  await mongoose.connection.db!.dropDatabase();
  await ExamResultRecheckRequestModel.createIndexes();

  const app = express();
  app.use(express.json());
  app.use(router);
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  const address = server.address();
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close((err: Error | undefined) => err ? reject(err) : resolve()));
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.db!.dropDatabase();
    await mongoose.disconnect();
  }
});

test('real MongoDB: result rechecks enforce live ownership, one pending request, safe cancellation, corrected marks and audit', async () => {
  const parent = await UserModel.create({
    record_id: 'RECHECK-PARENT', email: 'recheck.parent@example.test', password_hash: 'test-only',
    name: 'Recheck Parent', role: 'parent', status: 'active', linked_id: 'RECHECK-STUDENT',
    linked_student_ids: ['RECHECK-STUDENT'],
  });
  const studentUser = await UserModel.create({
    record_id: 'RECHECK-STUDENT-USER', email: 'recheck.student@example.test', password_hash: 'test-only',
    name: 'Recheck Student', role: 'student', status: 'active', linked_id: 'RECHECK-STUDENT',
  });
  const admin = await UserModel.create({
    record_id: 'RECHECK-ADMIN', email: 'recheck.admin@example.test', password_hash: 'test-only',
    name: 'Recheck Admin', role: 'super_admin', status: 'active',
  });
  const outsider = await UserModel.create({
    record_id: 'RECHECK-OUTSIDER', email: 'recheck.outsider@example.test', password_hash: 'test-only',
    name: 'Unrelated Parent', role: 'parent', status: 'active',
  });
  const teacher = await UserModel.create({
    record_id: 'RECHECK-TEACHER', email: 'recheck.teacher@example.test', password_hash: 'test-only',
    name: 'Recheck Teacher', role: 'teacher', status: 'active',
  });

  await StudentModel.create({
    record_id: 'RECHECK-STUDENT', admission_no: 'ADM-RECHECK-STUDENT', roll_no: '11',
    full_name: 'Recheck Student', father_name: 'Recheck Parent', gender: 'Male',
    class_name: 'Class 8', section: 'A', user_id: studentUser.record_id,
    parent_user_id: parent.record_id, academic_status: 'Active',
  });
  await ResultModel.create({
    record_id: 'RESULT-RECHECK-1', exam_id: 'EXAM-RECHECK-1', exam_title: 'Mid Term',
    student_id: 'RECHECK-STUDENT', student_name: 'Recheck Student', class_name: 'Class 8',
    section: 'A', subjects: [
      { subject_name: 'Mathematics', total_marks: 100, obtained_marks: 70, grade: 'A' },
      { subject_name: 'Science', total_marks: 100, obtained_marks: 80, grade: 'A1' },
    ], total_marks: 200, obtained_marks: 150, percentage: 75, overall_grade: 'A (Excellent)', published: true,
  });

  const parentToken = token({ id: parent.record_id!, email: parent.email, role: 'parent', name: parent.name, linked_id: 'RECHECK-STUDENT', linked_student_ids: ['RECHECK-STUDENT'] });
  const studentToken = token({ id: studentUser.record_id!, email: studentUser.email, role: 'student', name: studentUser.name });
  const staleStudentToken = token({ id: studentUser.record_id!, email: studentUser.email, role: 'student', name: studentUser.name, linked_id: 'RECHECK-OTHER-STUDENT' });
  const adminToken = token({ id: admin.record_id!, email: admin.email, role: 'super_admin', name: admin.name });
  const outsiderToken = token({ id: outsider.record_id!, email: outsider.email, role: 'parent', name: outsider.name });
  const teacherToken = token({ id: teacher.record_id!, email: teacher.email, role: 'teacher', name: teacher.name });

  const invalid = await request('/student/result-rechecks', studentToken, {
    method: 'POST', body: { student_id: 'RECHECK-STUDENT', result_id: 'RESULT-RECHECK-1', subject_name: 'Mathematics', reason: 'short' },
  });
  assert.equal(invalid.status, 400);
  const staleDenied = await request('/student/result-rechecks', staleStudentToken, {
    method: 'POST', body: { student_id: 'RECHECK-OTHER-STUDENT', result_id: 'RESULT-RECHECK-1', subject_name: 'Mathematics', reason: 'Please check these marks again.' },
  });
  assert.equal(staleDenied.status, 403);
  const outsiderDenied = await request('/student/result-rechecks', outsiderToken, {
    method: 'POST', body: { student_id: 'RECHECK-STUDENT', result_id: 'RESULT-RECHECK-1', subject_name: 'Mathematics', reason: 'Please check these marks again.' },
  });
  assert.equal(outsiderDenied.status, 403);

  const submitted = await request('/student/result-rechecks', studentToken, {
    method: 'POST', body: { student_id: 'RECHECK-STUDENT', result_id: 'RESULT-RECHECK-1', subject_name: 'Mathematics', reason: 'Please verify the mathematics paper marks.' },
  });
  assert.equal(submitted.status, 201, JSON.stringify(submitted.body));
  const firstId = submitted.body.request.request_id;
  assert.ok(firstId);

  const duplicate = await request('/student/result-rechecks', parentToken, {
    method: 'POST', body: { student_id: 'RECHECK-STUDENT', result_id: 'RESULT-RECHECK-1', subject_name: 'Mathematics', reason: 'Parent requests a second review.' },
  });
  assert.equal(duplicate.status, 409);
  const studentHistory = await request('/student/result-rechecks', studentToken);
  assert.equal(studentHistory.status, 200);
  assert.match(studentHistory.cacheControl, /no-store/i);
  assert.equal(studentHistory.body.requests.length, 1);
  const parentHistory = await request('/student/result-rechecks', parentToken);
  assert.equal(parentHistory.status, 200);
  assert.equal(parentHistory.body.requests.length, 1);

  const teacherQueue = await request('/admin/result-rechecks', teacherToken);
  assert.equal(teacherQueue.status, 403);
  const teacherReview = await request(`/admin/result-rechecks/${firstId}/review`, teacherToken, {
    method: 'PATCH', body: { status: 'Reviewed', review_note: 'Not authorized.' },
  });
  assert.equal(teacherReview.status, 403);

  const cancelled = await request(`/student/result-rechecks/${firstId}/cancel`, studentToken, { method: 'PATCH' });
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
  assert.equal(cancelled.body.request.status, 'Withdrawn');
  assert.equal((await ExamResultRecheckRequestModel.findOne({ request_id: firstId }).lean())?.status, 'Withdrawn');

  const parentSubmission = await request('/student/result-rechecks', parentToken, {
    method: 'POST', body: { student_id: 'RECHECK-STUDENT', result_id: 'RESULT-RECHECK-1', subject_name: 'Mathematics', reason: 'Please review the mathematics marks.' },
  });
  assert.equal(parentSubmission.status, 201, JSON.stringify(parentSubmission.body));
  const secondId = parentSubmission.body.request.request_id;

  const invalidCorrection = await request(`/admin/result-rechecks/${secondId}/review`, adminToken, {
    method: 'PATCH', body: { status: 'Corrected', corrected_marks: 120, review_note: 'Correction requested.' },
  });
  assert.equal(invalidCorrection.status, 400);
  const unchangedResult = await ResultModel.findOne({ record_id: 'RESULT-RECHECK-1' }).lean();
  assert.equal(unchangedResult?.subjects[0].obtained_marks, 70);
  assert.equal((await ExamResultRecheckRequestModel.findOne({ request_id: secondId }).lean())?.status, 'Pending');

  const rejectedWithoutReason = await request(`/admin/result-rechecks/${secondId}/review`, adminToken, {
    method: 'PATCH', body: { status: 'Rejected', review_note: '' },
  });
  assert.equal(rejectedWithoutReason.status, 400);

  const corrected = await request(`/admin/result-rechecks/${secondId}/review`, adminToken, {
    method: 'PATCH', body: { status: 'Corrected', corrected_marks: 90, review_note: 'Verified against the marked paper.' },
  });
  assert.equal(corrected.status, 200, JSON.stringify(corrected.body));
  assert.equal(corrected.body.request.status, 'Corrected');
  assert.equal(corrected.body.request.corrected_marks, 90);

  const storedResult = await ResultModel.findOne({ record_id: 'RESULT-RECHECK-1' }).lean();
  assert.equal(storedResult?.subjects[0].obtained_marks, 90);
  assert.equal(storedResult?.subjects[0].grade, 'A1');
  assert.equal(storedResult?.total_marks, 200);
  assert.equal(storedResult?.obtained_marks, 170);
  assert.equal(storedResult?.percentage, 85);
  assert.equal(storedResult?.overall_grade, 'A1 (Distinction)');

  const adminQueue = await request('/admin/result-rechecks', adminToken);
  assert.equal(adminQueue.status, 200);
  assert.equal(adminQueue.body.requests.length, 2);
  const auditRows = await AuditLogModel.find({ target_type: 'ExamResultRecheckRequest' }).lean();
  assert.equal(auditRows.length, 4, 'submission, cancellation, parent submission and correction must be audited');
  const secondReview = await request(`/admin/result-rechecks/${secondId}/review`, adminToken, {
    method: 'PATCH', body: { status: 'Reviewed', review_note: 'A closed request cannot be reviewed again.' },
  });
  assert.equal(secondReview.status, 409);
});
