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
import { HomeworkModel } from './models/Homework.ts';
import { HomeworkSubmissionModel } from './models/HomeworkSubmission.ts';
import { AuditLogModel } from './models/AuditLog.ts';

const BASE_TEST_DATABASE_NAME = 'school_management_integration_test';
const TEST_DATABASE_NAME = `school_mgmt_it_homework_${process.pid}`;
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

async function requestAnonymous(path: string, init: { method?: string; body?: unknown } = {}) {
  const response = await fetch(baseUrl + path, {
    method: init.method || 'GET',
    headers: init.body === undefined ? {} : { 'Content-Type': 'application/json' },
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
    throw new Error('Homework submission tests may only use the isolated localhost integration database. Refusing any other MongoDB target.');
  }
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error('A dedicated test JWT_SECRET is required.');
  parsed.pathname = '/' + TEST_DATABASE_NAME;
  await mongoose.connect(parsed.toString());
  // This process-scoped database is disposable; reset it before creating test-only indexes.

  await Promise.all([
    UserModel.init(), StudentModel.init(), TeacherModel.init(), TeacherAssignmentModel.init(),
    HomeworkModel.init(), AuditLogModel.init(),
  ]);
  await HomeworkSubmissionModel.createIndexes();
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
    // Drop only this PID-scoped homework-submission test database.
    await mongoose.connection.db!.dropDatabase();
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
  const scienceOnlyTeacherUser = await UserModel.create({
    record_id: 'HW-SCIENCE-ONLY-USER', email: 'hw-science-only@example.test', password_hash: 'integration-only',
    name: 'Science Only Teacher', role: 'teacher', status: 'active', linked_id: 'HW-SCIENCE-ONLY',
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
    { record_id: 'HW-SCIENCE-ONLY', user_id: scienceOnlyTeacherUser.record_id, name: 'Science Only Teacher', subject: 'Science', classes: ['Class 5'], status: 'Active' },
  ]);
  await TeacherAssignmentModel.create([
    { teacher_id: 'HW-TEACHER', teacher_name: 'Homework Teacher', class_name: 'Class 5', section: 'A', subject: 'Math', academic_session: '2026-2027', assigned_date: '2026-11-01' },
    { teacher_id: 'HW-OTHER-TEACHER', teacher_name: 'Other Homework Teacher', class_name: 'Class 9', section: 'B', subject: 'Science', academic_session: '2026-2027', assigned_date: '2026-11-01' },
    { teacher_id: 'HW-SCIENCE-ONLY', teacher_name: 'Science Only Teacher', class_name: 'Class 5', section: 'A', subject: 'Science', academic_session: '2026-2027', assigned_date: '2026-11-01' },
  ]);

  const studentToken = token({ id: studentUser.record_id!, email: studentUser.email, role: 'student', name: studentUser.name, linked_id: 'HW-STUDENT' });
  const otherStudentToken = token({ id: otherStudentUser.record_id!, email: otherStudentUser.email, role: 'student', name: otherStudentUser.name, linked_id: 'HW-OTHER-STUDENT' });
  const teacherToken = token({ id: teacherUser.record_id!, email: teacherUser.email, role: 'teacher', name: teacherUser.name, linked_id: 'HW-TEACHER' });
  const otherTeacherToken = token({ id: otherTeacherUser.record_id!, email: otherTeacherUser.email, role: 'teacher', name: otherTeacherUser.name, linked_id: 'HW-OTHER-TEACHER' });
  const scienceOnlyTeacherToken = token({ id: scienceOnlyTeacherUser.record_id!, email: scienceOnlyTeacherUser.email, role: 'teacher', name: scienceOnlyTeacherUser.name, linked_id: 'HW-SCIENCE-ONLY' });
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
    { homework_id: 'HW-SUBJECT-MISMATCH', title: 'Out of subject', description: 'Science teacher must not access Math work', class_name: 'Class 5', section: 'A', subject: 'Math', teacher_id: 'HW-SCIENCE-ONLY', teacher_name: 'Science Only Teacher', assigned_date: pastDate, due_date: futureDate, total_marks: 10 },
    { homework_id: 'HW-LEGACY-A-WORK', title: 'Live legacy link', description: 'Live link', class_name: 'Class 8', section: 'A', subject: 'Math', teacher_id: 'HW-TEACHER', teacher_name: 'Homework Teacher', assigned_date: pastDate, due_date: futureDate, total_marks: 10 },
    { homework_id: 'HW-LEGACY-B-WORK', title: 'Stale legacy link', description: 'Stale link', class_name: 'Class 9', section: 'B', subject: 'Math', teacher_id: 'HW-TEACHER', teacher_name: 'Homework Teacher', assigned_date: pastDate, due_date: futureDate, total_marks: 10 },
  ]);

  await HomeworkSubmissionModel.create({
    submission_id: 'HW-SUBJECT-MISMATCH-SUB',
    homework_id: 'HW-SUBJECT-MISMATCH',
    student_id: 'HW-STUDENT',
    student_name: 'Homework Student',
    admission_no: 'HW-ADM-A',
    class_name: 'Class 5',
    section: 'A',
    answer_text: 'Subject-scope regression',
    submitted_at: new Date(),
    is_late: false,
    status: 'Submitted',
  });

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
  assert.deepEqual(legacyHistory.body.submissions.map((item: any) => item.homework_id), ['HW-LEGACY-A-WORK']);

  const originalAuditCreate=(AuditLogModel as any).create;
  (AuditLogModel as any).create=async()=>{throw new Error('simulated homework submission audit failure');};
  try{
    const failedSubmit=await request('/student/homework/HW-MATH-AUDIT/submit',studentToken,{method:'POST',body:{answer_text:'Must roll back'}});
    assert.equal(failedSubmit.status,500);
  }finally{(AuditLogModel as any).create=originalAuditCreate;}
  assert.equal(await HomeworkSubmissionModel.countDocuments({homework_id:'HW-MATH-AUDIT'}),0,'Failed audit must roll back homework submission.');

  const first = await request('/student/homework/HW-MATH-1/submit', studentToken, { method: 'POST', body: { answer_text: 'Initial answer' } });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.submission.status, 'Submitted');
  const deleteWithSubmission = await request('/teacher/homework/HW-MATH-1', teacherToken, { method: 'DELETE' });
  assert.equal(deleteWithSubmission.status, 409, 'Assignments with student submissions must be retained to preserve their history.');
  assert.ok(await HomeworkModel.findOne({ homework_id: 'HW-MATH-1' }).lean());
  assert.match(first.cacheControl,/no-store/i);
  const ownHistory = await request('/student/homework/submissions/mine', studentToken);
  assert.equal(ownHistory.status, 200);
  assert.match(ownHistory.cacheControl, /no-store/i);
  assert.deepEqual(ownHistory.body.submissions.map((item: any) => item.homework_id), ['HW-MATH-1', 'HW-SUBJECT-MISMATCH']);
  const otherHistory = await request('/student/homework/submissions/mine', otherStudentToken);
  assert.equal(otherHistory.status, 200);
  assert.deepEqual(otherHistory.body.submissions, []);
  const updated = await request('/student/homework/HW-MATH-1/submit', studentToken, { method: 'POST', body: { answer_text: 'Updated answer before review' } });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  assert.equal(updated.body.submission.submission_id, first.body.submission.submission_id);
  assert.equal(updated.body.submission.answer_text, 'Updated answer before review');

  const late = await request('/student/homework/HW-MATH-LATE/submit', studentToken, { method: 'POST', body: { answer_text: 'Late answer' } });
  assert.equal(late.status, 200, JSON.stringify(late.body));
  assert.equal(late.body.submission.is_late, true);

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
  assert.equal(teacherList.body.submissions.length, 1);

  const subjectMismatchList = await request('/teacher/homework', scienceOnlyTeacherToken);
  assert.equal(subjectMismatchList.status, 200);
  assert.equal(subjectMismatchList.body.homework.some((item: any) => item.homework_id === 'HW-SUBJECT-MISMATCH'), false);
  const subjectMismatchSubmissions = await request('/teacher/homework/HW-SUBJECT-MISMATCH/submissions', scienceOnlyTeacherToken);
  assert.equal(subjectMismatchSubmissions.status, 404, 'A teacher assigned to the same class/section but a different subject must not read submissions.');
  const subjectMismatchReview = await request('/teacher/homework-submissions/HW-SUBJECT-MISMATCH-SUB/review', scienceOnlyTeacherToken, {
    method: 'PATCH', body: { marks_awarded: 8, teacher_feedback: 'Wrong subject' },
  });
  assert.equal(subjectMismatchReview.status, 404, 'A teacher assigned to the same class/section but a different subject must not review submissions.');

  const staleLinkTeacherList = await request('/teacher/homework/HW-MATH-1/submissions', staleTeacherToken);
  assert.equal(staleLinkTeacherList.status, 200, JSON.stringify(staleLinkTeacherList.body));
  const staleLinkTeacherDenied = await request('/teacher/homework/HW-SCIENCE-1/submissions', staleTeacherToken);
  assert.equal(staleLinkTeacherDenied.status, 404);

  const invalidHomeworkDate = await request('/teacher/homework', teacherToken, {
    method: 'POST',
    body: { title: 'Invalid date homework', description: 'Must reject invalid calendar dates', class_name: 'Class 5', section: 'A', subject: 'Math', due_date: '2026-02-30', total_marks: 10 },
  });
  assert.equal(invalidHomeworkDate.status, 400);
  const invalidHomeworkMarks = await request('/teacher/homework', teacherToken, {
    method: 'POST',
    body: { title: 'Invalid marks homework', description: 'Must reject negative marks', class_name: 'Class 5', section: 'A', subject: 'Math', due_date: futureDate, total_marks: -5 },
  });
  assert.equal(invalidHomeworkMarks.status, 400);

  const createdHomework = await request('/teacher/homework', teacherToken, {
    method: 'POST',
    body: { title: 'Teacher-created homework', description: 'Valid assignment with atomic audit', class_name: 'Class 5', section: 'A', subject: 'Math', due_date: futureDate, total_marks: 25, instructions: 'Show working.' },
  });
  assert.equal(createdHomework.status, 201, JSON.stringify(createdHomework.body));
  assert.equal(createdHomework.body.homework.total_marks, 25);
  assert.ok(await HomeworkModel.findOne({ homework_id: createdHomework.body.homework.homework_id }).lean());
  assert.ok(await AuditLogModel.findOne({ target_type: 'Homework', target_id: createdHomework.body.homework.homework_id }).lean());

  const originalAuditForDelete = (AuditLogModel as any).create;
  (AuditLogModel as any).create = async () => { throw new Error('simulated homework delete audit failure'); };
  try {
    const failedDelete = await request('/teacher/homework/' + createdHomework.body.homework.homework_id, teacherToken, { method: 'DELETE' });
    assert.equal(failedDelete.status, 500);
  } finally {
    (AuditLogModel as any).create = originalAuditForDelete;
  }
  assert.ok(await HomeworkModel.findOne({ homework_id: createdHomework.body.homework.homework_id }).lean(), 'Failed delete audit must roll back assignment deletion.');
  const deletedHomework = await request('/teacher/homework/' + createdHomework.body.homework.homework_id, teacherToken, { method: 'DELETE' });
  assert.equal(deletedHomework.status, 200, JSON.stringify(deletedHomework.body));
  assert.equal(await HomeworkModel.countDocuments({ homework_id: createdHomework.body.homework.homework_id }), 0);
  assert.ok(await AuditLogModel.findOne({ target_type: 'Homework', target_id: createdHomework.body.homework.homework_id, action: 'Deleted Homework Assignment' }).lean());

  const originalAuditForCreate = (AuditLogModel as any).create;
  (AuditLogModel as any).create = async () => { throw new Error('simulated homework assignment audit failure'); };
  try {
    const failedCreate = await request('/teacher/homework', teacherToken, {
      method: 'POST',
      body: { title: 'Homework audit rollback', description: 'Must not persist without audit', class_name: 'Class 5', section: 'A', subject: 'Math', due_date: futureDate, total_marks: 10 },
    });
    assert.equal(failedCreate.status, 500);
  } finally {
    (AuditLogModel as any).create = originalAuditForCreate;
  }
  assert.equal(await HomeworkModel.countDocuments({ title: 'Homework audit rollback' }), 0, 'Failed audit must roll back the homework assignment.');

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

  const submissionId = first.body.submission.submission_id;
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

  const originalAuditForReview=(AuditLogModel as any).create;
  (AuditLogModel as any).create=async()=>{throw new Error('simulated homework review audit failure');};
  try{
    const failedReview=await request('/teacher/homework-submissions/'+submissionId+'/review',teacherToken,{method:'PATCH',body:{marks_awarded:8,teacher_feedback:'Audit rollback'}});
    assert.equal(failedReview.status,500);
  }finally{(AuditLogModel as any).create=originalAuditForReview;}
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
  await TeacherModel.updateOne({ record_id: 'HW-TEACHER' }, { $set: { status: 'Suspended' } });
  const suspendedTeacherList = await request('/teacher/homework/HW-MATH-1/submissions', teacherToken);
  assert.equal(suspendedTeacherList.status, 404, 'An active login must not bypass a suspended teacher profile.');
  const suspendedTeacherReview = await request('/teacher/homework-submissions/' + submissionId + '/review', teacherToken, {
    method: 'PATCH', body: { marks_awarded: 9, teacher_feedback: 'Suspended teacher must be blocked' },
  });
  assert.equal(suspendedTeacherReview.status, 404, 'Suspended teacher profiles must not review homework.');

  const audits = await AuditLogModel.find({ target_type: 'HomeworkSubmission' }).lean();
  assert.ok(audits.some(row => row.action === 'Submitted Homework'));
  assert.equal(audits.filter(row => row.action === 'Reviewed Homework Submission').length, 1);
  const uniqueIndex = HomeworkSubmissionModel.schema.indexes().find(([keys, options]: any) =>
    keys.homework_id === 1 && keys.student_id === 1 && options.unique === true
  );
  assert.ok(uniqueIndex, 'A compound unique index must enforce one submission per student/homework pair.');
});
