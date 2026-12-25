import test, { before, after } from 'node:test';
import type { Server } from 'node:http';
function objectProperty(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`Expected object at ${key}.`);
  return Reflect.get(value, key);
}
function arrayProperty(value: unknown, key: string): unknown[] {
  const result = objectProperty(value, key);
  if (!Array.isArray(result)) throw new Error(`Expected array at ${key}.`);
  return result;
}
function stringProperty(value: unknown, key: string): string {
  const result = objectProperty(value, key);
  if (typeof result !== 'string') throw new Error(`Expected string at ${key}.`);
  return result;
}
function booleanProperty(value: unknown, key: string): boolean {
  const result = objectProperty(value, key);
  if (typeof result !== 'boolean') throw new Error(`Expected boolean at ${key}.`);
  return result;
}

import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import { router } from './routes.ts';
import { generateToken } from './auth.ts';
import { UserModel } from './models/User.ts';
import { StudentModel } from './models/Student.ts';
import { ClassModel } from './models/Class.ts';
import { TeacherModel } from './models/Teacher.ts';
import { TeacherAssignmentModel } from './models/TeacherAssignment.ts';
import { HomeworkModel } from './models/Homework.ts';
import { HomeworkSubmissionModel } from './models/HomeworkSubmission.ts';
import { AuditLogModel } from './models/AuditLog.ts';

const TEST_DATABASE_NAME = `school_mgmt_hw_submission_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: Server | null = null;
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
  let body: unknown = null;
  try { body = raw ? JSON.parse(raw) as unknown : null; } catch { body = raw; }
  return { status: response.status, body, cacheControl: response.headers.get('cache-control') || '' };
}

async function requestAnonymous(path: string, init: { method?: string; body?: unknown } = {}) {
  const response = await fetch(baseUrl + path, {
    method: init.method || 'GET',
    headers: init.body === undefined ? {} : { 'Content-Type': 'application/json' },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const raw = await response.text();
  let body: unknown = null;
  try { body = raw ? JSON.parse(raw) as unknown : null; } catch { body = raw; }
  return { status: response.status, body, cacheControl: response.headers.get('cache-control') || '' };
}

before(async () => {
  if (!mongoUri) throw new Error('MONGODB_TEST_URI is required for the real MongoDB integration suite.');
  const parsed = new URL(mongoUri);
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || parsed.pathname.replace(/^\//, '') !== 'school_management_integration_test') {
    throw new Error('Homework submission tests may only use the isolated localhost integration database. Refusing any other MongoDB target.');
  }
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error('A dedicated test JWT_SECRET is required.');
  parsed.pathname = `/${TEST_DATABASE_NAME}`;
  await mongoose.connect(parsed.toString());
  await Promise.all([
    UserModel.init(), StudentModel.init(), ClassModel.init(), TeacherModel.init(), TeacherAssignmentModel.init(),
    HomeworkModel.init(), HomeworkSubmissionModel.init(), AuditLogModel.init(),
  ]);
  const app = express();
  app.use(express.json());
  app.use(router);
  const listeningServer = app.listen(0, '127.0.0.1');
  server = listeningServer;
  await new Promise<void>((resolve, reject) => {
    listeningServer.once('listening', resolve);
    listeningServer.once('error', reject);
  });
  const address = listeningServer.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not expose a TCP address.');
  baseUrl = 'http://127.0.0.1:' + address.port;
});

after(async () => {
  const activeServer = server;
  if (activeServer) await new Promise<void>((resolve, reject) => activeServer.close((error: Error | undefined) => error ? reject(error) : resolve()));
  if (mongoose.connection.readyState === 1) {
    await mongoose.disconnect();
  }
});

test('real MongoDB: student ownership, unique submissions, teacher scope, atomic review, marks validation and audit trail', async () => {
  const studentUser = await UserModel.create({
    record_id: 'HW-STUDENT-USER', email: 'hw-student@example.test', password_hash: 'integration-only',
    name: 'Homework Student', role: 'student', status: 'active', linked_id: 'HW-STUDENT',
  });
  const otherStudentUser = await UserModel.create({
    record_id: 'HW-OTHER-STUDENT-USER', email: 'hw-other-student@example.test', password_hash: 'integration-only',
    name: 'Other Homework Student', role: 'student', status: 'active', linked_id: 'HW-OTHER-STUDENT',
  });
  const teacherUser = await UserModel.create({
    record_id: 'HW-TEACHER-USER', email: 'hw-teacher@example.test', password_hash: 'integration-only',
    name: 'Homework Teacher', role: 'teacher', status: 'active', linked_id: 'HW-TEACHER',
  });
  const otherTeacherUser = await UserModel.create({
    record_id: 'HW-OTHER-TEACHER-USER', email: 'hw-other-teacher@example.test', password_hash: 'integration-only',
    name: 'Other Homework Teacher', role: 'teacher', status: 'active', linked_id: 'HW-OTHER-TEACHER',
  });
  const parentUser = await UserModel.create({
    record_id: 'HW-PARENT-USER', email: 'hw-parent@example.test', password_hash: 'integration-only',
    name: 'Homework Parent', role: 'parent', status: 'active',
  });

  const legacyStudentUser = await UserModel.create({
    record_id: 'HW-LEGACY-USER', email: 'hw-legacy@example.test', password_hash: 'integration-only',
    name: 'Legacy Homework Student', role: 'student', status: 'active', linked_id: 'HW-LEGACY-A',
  });
  await StudentModel.create([
    { record_id: 'HW-STUDENT', user_id: studentUser.record_id, admission_no: 'HW-ADM-A', roll_no: 'HW-01', full_name: 'Homework Student', father_name: 'Parent A', gender: 'Male', class_name: 'Class 5', section: 'A', academic_status: 'Active' },
    { record_id: 'HW-OTHER-STUDENT', user_id: otherStudentUser.record_id, admission_no: 'HW-ADM-B', roll_no: 'HW-02', full_name: 'Other Homework Student', father_name: 'Parent B', gender: 'Female', class_name: 'Class 9', section: 'B', academic_status: 'Active' },
    { record_id: 'HW-LEGACY-A', admission_no: 'HW-ADM-LEGACY-A', roll_no: 'HW-08', full_name: 'Legacy Linked Student A', father_name: 'Parent C', gender: 'Male', class_name: 'Class 8', section: 'A', academic_status: 'Active' },
    { record_id: 'HW-LEGACY-B', admission_no: 'HW-ADM-LEGACY-B', roll_no: 'HW-09', full_name: 'Stale Token Student B', father_name: 'Parent C', gender: 'Female', class_name: 'Class 9', section: 'B', academic_status: 'Active' },
  ]);
  await TeacherModel.create([
    { record_id: 'HW-TEACHER', user_id: teacherUser.record_id, name: 'Homework Teacher', subject: 'Math', classes: ['Class 5'], status: 'Active' },
    { record_id: 'HW-OTHER-TEACHER', user_id: otherTeacherUser.record_id, name: 'Other Homework Teacher', subject: 'Science', classes: ['Class 9'], status: 'Active' },
  ]);
  // Teacher panel scopes are valid only for classes present in the Admin Classes catalog.
  await ClassModel.create([{ name: 'Class 5' }, { name: 'Class 9' }]);
  await TeacherAssignmentModel.create([
    { teacher_id: 'HW-TEACHER', teacher_name: 'Homework Teacher', class_name: 'Class 5', section: 'A', subject: 'Math', academic_session: '2026-2027', assigned_date: '2026-11-01' },
    { teacher_id: 'HW-OTHER-TEACHER', teacher_name: 'Other Homework Teacher', class_name: 'Class 9', section: 'B', subject: 'Science', academic_session: '2026-2027', assigned_date: '2026-11-01' },
  ]);

  const studentToken = token({ id: studentUser.record_id!, email: studentUser.email, role: 'student', name: studentUser.name, linked_id: 'HW-STUDENT' });
  const otherStudentToken = token({ id: otherStudentUser.record_id!, email: otherStudentUser.email, role: 'student', name: otherStudentUser.name, linked_id: 'HW-OTHER-STUDENT' });
  const teacherToken = token({ id: teacherUser.record_id!, email: teacherUser.email, role: 'teacher', name: teacherUser.name, linked_id: 'HW-TEACHER' });
  const otherTeacherToken = token({ id: otherTeacherUser.record_id!, email: otherTeacherUser.email, role: 'teacher', name: otherTeacherUser.name, linked_id: 'HW-OTHER-TEACHER' });
  const parentToken = token({ id: parentUser.record_id!, email: parentUser.email, role: 'parent', name: parentUser.name });
  const legacyStudentToken = token({ id: legacyStudentUser.record_id!, email: legacyStudentUser.email, role: 'student', name: legacyStudentUser.name, linked_id: 'HW-LEGACY-B' });
  const staleTeacherToken = token({ id: teacherUser.record_id!, email: teacherUser.email, role: 'teacher', name: teacherUser.name, linked_id: 'HW-OTHER-TEACHER' });

  const future = new Date();
  future.setUTCDate(future.getUTCDate() + 10);
  const futureDate = future.toISOString().slice(0, 10);
  const past = new Date();
  past.setUTCDate(past.getUTCDate() - 2);
  const pastDate = past.toISOString().slice(0, 10);
  await HomeworkModel.create([
    { homework_id: 'HW-MATH-1', title: 'Algebra', description: 'Solve equations', class_name: 'Class 5', section: 'A', subject: 'Math', teacher_id: 'HW-TEACHER', teacher_name: 'Homework Teacher', assigned_date: new Date().toISOString().slice(0, 10), due_date: futureDate, total_marks: 10 },
    { homework_id: 'HW-MATH-LATE', title: 'Late Algebra', description: 'Late work check', class_name: 'Class 5', section: 'A', subject: 'Math', teacher_id: 'HW-TEACHER', teacher_name: 'Homework Teacher', assigned_date: pastDate, due_date: pastDate, total_marks: 10 },
    { homework_id: 'HW-SCIENCE-1', title: 'Science', description: 'Science work', class_name: 'Class 9', section: 'B', subject: 'Science', teacher_id: 'HW-OTHER-TEACHER', teacher_name: 'Other Homework Teacher', assigned_date: pastDate, due_date: futureDate, total_marks: 20 },
    { homework_id: 'HW-MATH-RACE', title: 'Concurrency', description: 'Concurrent submissions', class_name: 'Class 5', section: 'A', subject: 'Math', teacher_id: 'HW-TEACHER', teacher_name: 'Homework Teacher', assigned_date: pastDate, due_date: futureDate, total_marks: 10 },
    { homework_id: 'HW-MATH-AUDIT', title: 'Audit rollback', description: 'Audit failure test', class_name: 'Class 5', section: 'A', subject: 'Math', teacher_id: 'HW-TEACHER', teacher_name: 'Homework Teacher', assigned_date: pastDate, due_date: futureDate, total_marks: 10 },
    { homework_id: 'HW-LEGACY-A-WORK', title: 'Live legacy link', description: 'Live link', class_name: 'Class 8', section: 'A', subject: 'Math', teacher_id: 'HW-TEACHER', teacher_name: 'Homework Teacher', assigned_date: pastDate, due_date: futureDate, total_marks: 10 },
    { homework_id: 'HW-LEGACY-B-WORK', title: 'Stale legacy link', description: 'Stale link', class_name: 'Class 9', section: 'B', subject: 'Math', teacher_id: 'HW-TEACHER', teacher_name: 'Homework Teacher', assigned_date: pastDate, due_date: futureDate, total_marks: 10 },
  ]);

  const anonymousSubmit = await requestAnonymous('/student/homework/HW-MATH-1/submit', { method: 'POST', body: { answer_text: 'No token' } });
  assert.equal(anonymousSubmit.status, 401);
  const anonymousHistory = await requestAnonymous('/student/homework/submissions/mine');
  assert.equal(anonymousHistory.status, 401);
  const anonymousTeacherList = await requestAnonymous('/teacher/homework/HW-MATH-1/submissions');
  assert.equal(anonymousTeacherList.status, 401);

  const parentBlocked = await request('/student/homework/HW-MATH-1/submit', parentToken, { method: 'POST', body: { answer_text: 'Not allowed' } });
  assert.equal(parentBlocked.status, 403);
  const parentHistoryDenied = await request('/student/homework/submissions/mine', parentToken);
  assert.equal(parentHistoryDenied.status, 403);
  const tooLong = await request('/student/homework/HW-MATH-1/submit', studentToken, { method: 'POST', body: { answer_text: 'x'.repeat(12001) } });
  assert.equal(tooLong.status, 400);
  const wrongClass = await request('/student/homework/HW-SCIENCE-1/submit', studentToken, { method: 'POST', body: { answer_text: 'Wrong class' } });
  assert.equal(wrongClass.status, 404);
  const wrongStudent = await request('/student/homework/HW-MATH-1/submit', otherStudentToken, { method: 'POST', body: { answer_text: 'Another student' } });
  assert.equal(wrongStudent.status, 404);

  const legacyLiveLinkSubmit = await request('/student/homework/HW-LEGACY-A-WORK/submit', legacyStudentToken, { method: 'POST', body: { answer_text: 'Use live link' } });
  assert.equal(legacyLiveLinkSubmit.status, 200, JSON.stringify(legacyLiveLinkSubmit.body));
  const legacyStaleLinkSubmit = await request('/student/homework/HW-LEGACY-B-WORK/submit', legacyStudentToken, { method: 'POST', body: { answer_text: 'Stale token must not authorize' } });
  assert.equal(legacyStaleLinkSubmit.status, 404);
  const legacyHistory = await request('/student/homework/submissions/mine', legacyStudentToken);
  assert.equal(legacyHistory.status, 200);
  assert.deepEqual(arrayProperty(legacyHistory.body, 'submissions').map(item => stringProperty(item, 'homework_id')), ['HW-LEGACY-A-WORK']);

  const originalAuditCreate = AuditLogModel.create;
  Object.defineProperty(AuditLogModel, 'create', { configurable: true, value: async () => { throw new Error('simulated homework submission audit failure'); } });
  try{
    const failedSubmit=await request('/student/homework/HW-MATH-AUDIT/submit',studentToken,{method:'POST',body:{answer_text:'Must roll back'}});
    assert.equal(failedSubmit.status,500);
  } finally { Object.defineProperty(AuditLogModel, 'create', { configurable: true, value: originalAuditCreate }); }
  assert.equal(await HomeworkSubmissionModel.countDocuments({homework_id:'HW-MATH-AUDIT'}),0,'Failed audit must roll back homework submission.');

  const first = await request('/student/homework/HW-MATH-1/submit', studentToken, { method: 'POST', body: { answer_text: 'Initial answer' } });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(stringProperty(objectProperty(first.body, 'submission'), 'status'), 'Submitted');
  assert.match(first.cacheControl,/no-store/i);
  const ownHistory = await request('/student/homework/submissions/mine', studentToken);
  assert.equal(ownHistory.status, 200);
  assert.match(ownHistory.cacheControl, /no-store/i);
  assert.deepEqual(arrayProperty(ownHistory.body, 'submissions').map(item => stringProperty(item, 'homework_id')), ['HW-MATH-1']);
  const otherHistory = await request('/student/homework/submissions/mine', otherStudentToken);
  assert.equal(otherHistory.status, 200);
  assert.deepEqual(arrayProperty(otherHistory.body, 'submissions'), []);
  const updated = await request('/student/homework/HW-MATH-1/submit', studentToken, { method: 'POST', body: { answer_text: 'Updated answer before review' } });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  assert.equal(stringProperty(objectProperty(updated.body, 'submission'), 'submission_id'), stringProperty(objectProperty(first.body, 'submission'), 'submission_id'));
  assert.equal(stringProperty(objectProperty(updated.body, 'submission'), 'answer_text'), 'Updated answer before review');

  const late = await request('/student/homework/HW-MATH-LATE/submit', studentToken, { method: 'POST', body: { answer_text: 'Late answer' } });
  assert.equal(late.status, 200, JSON.stringify(late.body));
  assert.equal(booleanProperty(objectProperty(late.body, 'submission'), 'is_late'), true);

  // Simultaneous submissions must never create more than one row for a student/homework pair.
  const concurrent = await Promise.all([
    request('/student/homework/HW-MATH-RACE/submit', studentToken, { method: 'POST', body: { answer_text: 'Concurrent answer A' } }),
    request('/student/homework/HW-MATH-RACE/submit', studentToken, { method: 'POST', body: { answer_text: 'Concurrent answer B' } }),
  ]);
  assert.ok(concurrent.every(result => result.status === 200 || result.status === 409));
  assert.ok(concurrent.some(result => result.status === 200));
  assert.equal(await HomeworkSubmissionModel.countDocuments({ homework_id: 'HW-MATH-RACE', student_id: 'HW-STUDENT' }), 1);

  const studentCannotReadTeacherSubmissions = await request('/teacher/homework/HW-MATH-1/submissions', studentToken);
  assert.equal(studentCannotReadTeacherSubmissions.status, 403);
  const parentCannotReadTeacherSubmissions = await request('/teacher/homework/HW-MATH-1/submissions', parentToken);
  assert.equal(parentCannotReadTeacherSubmissions.status, 403);

  const teacherList = await request('/teacher/homework/HW-MATH-1/submissions', teacherToken);
  assert.equal(teacherList.status, 200);
  assert.match(teacherList.cacheControl,/no-store/i);
  assert.equal(arrayProperty(teacherList.body, 'submissions').length, 1);

  const staleLinkTeacherList = await request('/teacher/homework/HW-MATH-1/submissions', staleTeacherToken);
  assert.equal(staleLinkTeacherList.status, 200, JSON.stringify(staleLinkTeacherList.body));
  const staleLinkTeacherDenied = await request('/teacher/homework/HW-SCIENCE-1/submissions', staleTeacherToken);
  assert.equal(staleLinkTeacherDenied.status, 404);

  const staleLinkCreateDenied = await request('/teacher/homework', staleTeacherToken, {
    method: 'POST',
    body: {
      title: 'Must not impersonate another teacher',
      description: 'Stale link regression',
      class_name: 'Class 9',
      section: 'B',
      subject: 'Science',
      due_date: futureDate,
      total_marks: 10,
    },
  });
  assert.equal(staleLinkCreateDenied.status, 403);
  assert.equal(await HomeworkModel.countDocuments({ title: 'Must not impersonate another teacher' }), 0);

  const staleLinkDeleteDenied = await request('/teacher/homework/HW-SCIENCE-1', staleTeacherToken, { method: 'DELETE' });
  assert.equal(staleLinkDeleteDenied.status, 404);
  assert.equal(await HomeworkModel.countDocuments({ homework_id: 'HW-SCIENCE-1' }), 1);
  const unauthorizedList = await request('/teacher/homework/HW-MATH-1/submissions', otherTeacherToken);
  assert.equal(unauthorizedList.status, 404);

  const submissionId = stringProperty(objectProperty(first.body, 'submission'), 'submission_id');
  const studentCannotReview = await request('/teacher/homework-submissions/' + submissionId + '/review', studentToken, {
    method: 'PATCH', body: { marks_awarded: 8, teacher_feedback: 'Wrong role' },
  });
  assert.equal(studentCannotReview.status, 403);
  const parentCannotReview = await request('/teacher/homework-submissions/' + submissionId + '/review', parentToken, {
    method: 'PATCH', body: { marks_awarded: 8, teacher_feedback: 'Wrong role' },
  });
  assert.equal(parentCannotReview.status, 403);

  const unauthorizedReview = await request('/teacher/homework-submissions/' + submissionId + '/review', otherTeacherToken, {
    method: 'PATCH', body: { marks_awarded: 8, teacher_feedback: 'Not your class' },
  });
  assert.equal(unauthorizedReview.status, 404);
  const invalidMarks = await request('/teacher/homework-submissions/' + submissionId + '/review', teacherToken, {
    method: 'PATCH', body: { marks_awarded: 11, teacher_feedback: 'Over maximum' },
  });
  assert.equal(invalidMarks.status, 400);
  const missingMarks = await request('/teacher/homework-submissions/' + submissionId + '/review', teacherToken, {
    method: 'PATCH', body: { teacher_feedback: 'Marks missing' },
  });
  assert.equal(missingMarks.status, 400);

  const originalAuditForReview = AuditLogModel.create;
  Object.defineProperty(AuditLogModel, 'create', { configurable: true, value: async () => { throw new Error('simulated homework review audit failure'); } });
  try{
    const failedReview=await request('/teacher/homework-submissions/'+submissionId+'/review',teacherToken,{method:'PATCH',body:{marks_awarded:8,teacher_feedback:'Audit rollback'}});
    assert.equal(failedReview.status,500);
  } finally { Object.defineProperty(AuditLogModel, 'create', { configurable: true, value: originalAuditForReview }); }
  const pendingAfterAuditFailure=await HomeworkSubmissionModel.findOne({submission_id:submissionId}).lean();
  assert.equal(pendingAfterAuditFailure?.status,'Submitted','Failed review audit must roll back review status.');

  const reviews = await Promise.all([
    request('/teacher/homework-submissions/' + submissionId + '/review', teacherToken, { method: 'PATCH', body: { marks_awarded: 8, teacher_feedback: 'Good work' } }),
    request('/teacher/homework-submissions/' + submissionId + '/review', teacherToken, { method: 'PATCH', body: { marks_awarded: 7, teacher_feedback: 'Conflicting review' } }),
  ]);
  assert.deepEqual(reviews.map(result => result.status).sort(), [200, 409]);
  const resubmitAfterReview = await request('/student/homework/HW-MATH-1/submit', studentToken, { method: 'POST', body: { answer_text: 'Attempt to overwrite review' } });
  assert.equal(resubmitAfterReview.status, 409);

  const saved = await HomeworkSubmissionModel.findOne({ homework_id: 'HW-MATH-1', student_id: 'HW-STUDENT' }).lean();
  assert.equal(saved?.status, 'Reviewed');
  assert.ok(saved?.reviewed_at);
  assert.ok(saved?.reviewed_by);
  assert.ok([7, 8].includes(Number(saved?.marks_awarded)));
  const audits = await AuditLogModel.find({ target_type: 'HomeworkSubmission' }).lean();
  assert.ok(audits.some(row => row.action === 'Submitted Homework'));
  assert.equal(audits.filter(row => row.action === 'Reviewed Homework Submission').length, 1);
  const uniqueIndex = HomeworkSubmissionModel.schema.indexes().find(([keys, options]) =>
    keys.homework_id === 1 && keys.student_id === 1 && options.unique === true
  );
  assert.ok(uniqueIndex, 'A compound unique index must enforce one submission per student/homework pair.');
});
