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
import { ExamModel } from './models/Exam.ts';
import { ResultModel } from './models/Result.ts';
import { AuditLogModel } from './models/AuditLog.ts';

const BASE_DATABASE = 'school_management_integration_test';
const TEST_DATABASE = `${BASE_DATABASE}_results_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: any;
let baseUrl = '';

function token(id: string, role: 'super_admin' | 'teacher' | 'student' | 'parent', name: string) {
  return generateToken({ id, email: id.toLowerCase() + '@example.test', role, name, linked_student_ids: [] });
}

async function call(path: string, auth: string, method = 'GET', body?: unknown) {
  const response = await fetch(baseUrl + path, {
    method,
    headers: {
      ...(auth ? { Authorization: 'Bearer ' + auth } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const raw = await response.text();
  let data: any = null;
  try { data = raw ? JSON.parse(raw) : null; } catch { data = raw; }
  return { status: response.status, body: data, cache: response.headers.get('cache-control') || '' };
}

before(async () => {
  if (!mongoUri) throw new Error('MONGODB_TEST_URI is required for the results integration suite.');
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    throw new Error('A dedicated 32+ character test JWT_SECRET is required.');
  }
  const parsed = new URL(mongoUri);
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || parsed.pathname.replace(/^\//, '') !== BASE_DATABASE) {
    throw new Error('Results tests may only use localhost and the isolated integration-test database.');
  }
  parsed.pathname = '/' + TEST_DATABASE;
  await mongoose.connect(parsed.toString());
  await mongoose.connection.db!.dropDatabase();
  await Promise.all([
    UserModel.init(), StudentModel.init(), TeacherModel.init(), TeacherAssignmentModel.init(),
    ExamModel.init(), ResultModel.init(), AuditLogModel.init(),
  ]);

  await UserModel.create([
    { record_id: 'RESULTS-ADMIN', email: 'results-admin@example.test', password_hash: 'test-only', name: 'Results Admin', role: 'super_admin', status: 'active' },
    { record_id: 'RESULTS-PARENT-USER', email: 'results-parent@example.test', password_hash: 'test-only', name: 'Parent A', role: 'parent', status: 'active' }, 
    { record_id: 'RESULTS-MATH-USER', email: 'results-math@example.test', password_hash: 'test-only', name: 'Math Teacher', role: 'teacher', status: 'active' },
    { record_id: 'RESULTS-SCIENCE-USER', email: 'results-science@example.test', password_hash: 'test-only', name: 'Science Teacher', role: 'teacher', status: 'active' },
    { record_id: 'RESULTS-STUDENT-A-USER', email: 'results-student-a@example.test', password_hash: 'test-only', name: 'Student A', role: 'student', status: 'active', linked_id: 'RESULTS-STUDENT-A' },
    { record_id: 'RESULTS-STUDENT-B-USER', email: 'results-student-b@example.test', password_hash: 'test-only', name: 'Student B', role: 'student', status: 'active', linked_id: 'RESULTS-STUDENT-B' },
  ]);

  await StudentModel.create([
    { record_id: 'RESULTS-STUDENT-A', admission_no: 'RES-ADM-A', roll_no: '01', full_name: 'Student A', father_name: 'Parent A', gender: 'Male', class_name: 'Class 5', section: 'A', academic_status: 'Active', user_id: 'RESULTS-STUDENT-A-USER', parent_user_id: 'RESULTS-PARENT-USER' },
    { record_id: 'RESULTS-STUDENT-B', admission_no: 'RES-ADM-B', roll_no: '02', full_name: 'Student B', father_name: 'Parent B', gender: 'Female', class_name: 'Class 5', section: 'A', academic_status: 'Active', user_id: 'RESULTS-STUDENT-B-USER' },
    { record_id: 'RESULTS-STUDENT-C', admission_no: 'RES-ADM-C', roll_no: '03', full_name: 'Student C', father_name: 'Parent C', gender: 'Male', class_name: 'Class 5', section: 'A', academic_status: 'Active' },
  ]);

  await TeacherModel.create([
    { record_id: 'RESULTS-MATH-TEACHER', user_id: 'RESULTS-MATH-USER', name: 'Math Teacher', subject: 'Math', classes: ['Class 5', 'Class 6'], status: 'Active' },
    { record_id: 'RESULTS-SCIENCE-TEACHER', user_id: 'RESULTS-SCIENCE-USER', name: 'Science Teacher', subject: 'Science', classes: ['Class 5'], status: 'Active' },
  ]);
  await TeacherAssignmentModel.create([
    { teacher_id: 'RESULTS-MATH-TEACHER', teacher_name: 'Math Teacher', class_name: 'Class 5', section: 'A', subject: 'Math', academic_session: '2026-2027', assigned_date: '2026-11-01' },
    { teacher_id: 'RESULTS-SCIENCE-TEACHER', teacher_name: 'Science Teacher', class_name: 'Class 5', section: 'A', subject: 'Science', academic_session: '2026-2027', assigned_date: '2026-11-01' },
  ]);
  await ExamModel.create({
    record_id: 'RESULTS-EXAM-1', title: 'Mid Term Examination', term: 'Mid Term',
    academic_year: '2026-2027', start_date: '2026-11-20', end_date: '2026-11-30',
    classes: ['Class 5'], status: 'Completed', max_marks: 100, passing_marks: 40,
  });
  await ExamModel.create({
    record_id: 'RESULTS-EXAM-CLASS-6', title: 'Class 6 Assessment', term: 'Monthly',
    academic_year: '2026-2027', start_date: '2026-11-20', end_date: '2026-11-30',
    classes: ['Class 6'], status: 'Completed', max_marks: 100, passing_marks: 40,
  });

  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use('/api', router);
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  baseUrl = 'http://127.0.0.1:' + server.address().port + '/api';
});

after(async () => {
  if (server) await new Promise<void>((resolve, reject) =>
    server.close((error: Error | undefined) => error ? reject(error) : resolve()));
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.db!.dropDatabase();
    await mongoose.disconnect();
  }
});

test('real MongoDB: results ownership, subject scope, publication and audit rollback', async () => {
  const admin = token('RESULTS-ADMIN', 'super_admin', 'Results Admin');
  const mathTeacher = token('RESULTS-MATH-USER', 'teacher', 'Math Teacher');
  const scienceTeacher = token('RESULTS-SCIENCE-USER', 'teacher', 'Science Teacher');
  const studentA = token('RESULTS-STUDENT-A-USER', 'student', 'Student A');
  const parentA = token('RESULTS-PARENT-USER', 'parent', 'Parent A');
  const studentB = token('RESULTS-STUDENT-B-USER', 'student', 'Student B');

  const basePayload = {
    exam_id: 'RESULTS-EXAM-1',
    subjects: [{ subject_name: 'Math', total_marks: 100, obtained_marks: 85 }],
    remarks: 'Good work',
  };

  const wrongSubject = await call('/results', scienceTeacher, 'POST', { ...basePayload, student_id: 'RESULTS-STUDENT-A' });
  assert.equal(wrongSubject.status, 403, 'A Science teacher must not record Math marks.');

  const invalidMarks = await call('/results', mathTeacher, 'POST', {
    ...basePayload, student_id: 'RESULTS-STUDENT-A',
    subjects: [{ subject_name: 'Math', total_marks: 100, obtained_marks: 101 }],
  });
  assert.equal(invalidMarks.status, 400);

  const duplicateSubjects = await call('/results', mathTeacher, 'POST', {
    ...basePayload, student_id: 'RESULTS-STUDENT-A',
    subjects: [
      { subject_name: 'Math', total_marks: 100, obtained_marks: 80 },
      { subject_name: ' math ', total_marks: 100, obtained_marks: 70 },
    ],
  });
  assert.equal(duplicateSubjects.status, 400);

  const created = await call('/results', mathTeacher, 'POST', { ...basePayload, student_id: 'RESULTS-STUDENT-A' });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const resultId = created.body.id;
  assert.ok(resultId);
  assert.ok(await AuditLogModel.findOne({ target_type: 'Result', target_id: resultId }).lean());

  const updated = await call('/results', mathTeacher, 'POST', {
    ...basePayload, student_id: 'RESULTS-STUDENT-A',
    subjects: [{ subject_name: 'Math', total_marks: 100, obtained_marks: 90 }],
  });
  assert.equal(updated.status, 201);
  assert.equal(updated.body.id, resultId, 'Updating a result must preserve its stable record ID.');
  assert.equal(await ResultModel.countDocuments({ exam_id: 'RESULTS-EXAM-1', student_id: 'RESULTS-STUDENT-A' }), 1);
  assert.equal(updated.body.percentage, 90);

  const invalidPublishedType = await call('/results', admin, 'POST', {
    ...basePayload, student_id: 'RESULTS-STUDENT-C', published: 'false',
  });
  assert.equal(invalidPublishedType.status, 400);

  const originalUpdateAuditCreate = (AuditLogModel as any).create;
  (AuditLogModel as any).create = async () => { throw new Error('simulated result update audit failure'); };
  try {
    const failedUpdate = await call('/results', mathTeacher, 'POST', {
      ...basePayload, student_id: 'RESULTS-STUDENT-A',
      subjects: [{ subject_name: 'Math', total_marks: 100, obtained_marks: 91 }],
    });
    assert.equal(failedUpdate.status, 500);
  } finally {
    (AuditLogModel as any).create = originalUpdateAuditCreate;
  }
  assert.equal((await ResultModel.findOne({ record_id: resultId }).lean())?.obtained_marks, 90, 'Failed audit must roll back result mark changes.');

  const mixedResult = await call('/results', admin, 'POST', {
    exam_id: 'RESULTS-EXAM-1',
    student_id: 'RESULTS-STUDENT-B',
    subjects: [
      { subject_name: 'Math', total_marks: 100, obtained_marks: 75 },
      { subject_name: 'Science', total_marks: 100, obtained_marks: 80 },
    ],
    published: false,
  });
  assert.equal(mixedResult.status, 201, JSON.stringify(mixedResult.body));
  const mixedId = mixedResult.body.id;

  const teacherMathMerge = await call('/results', mathTeacher, 'POST', {
    exam_id: 'RESULTS-EXAM-1',
    student_id: 'RESULTS-STUDENT-B',
    subjects: [{ subject_name: 'Math', total_marks: 100, obtained_marks: 82 }],
  });
  assert.equal(teacherMathMerge.status, 201, JSON.stringify(teacherMathMerge.body));
  assert.deepEqual(teacherMathMerge.body.subjects.map((subject: any) => subject.subject_name), ['Math']);
  const afterMathMerge = await ResultModel.findOne({ record_id: mixedId }).lean();
  assert.equal(afterMathMerge?.subjects.length, 2, 'Teacher updates must preserve other subjects already on the result.');
  assert.equal(afterMathMerge?.subjects.find((subject: any) => subject.subject_name === 'Science')?.obtained_marks, 80);
  assert.equal(afterMathMerge?.subjects.find((subject: any) => subject.subject_name === 'Math')?.obtained_marks, 82);
  assert.equal(afterMathMerge?.published, false, 'Teacher subject updates must preserve the current publication state.');
  const teacherPublishMixed = await call('/results', mathTeacher, 'POST', {
    exam_id: 'RESULTS-EXAM-1', student_id: 'RESULTS-STUDENT-B',
    subjects: [{ subject_name: 'Math', total_marks: 100, obtained_marks: 83 }], published: true,
  });
  assert.equal(teacherPublishMixed.status, 403, 'A teacher must not publish a result containing another subject teacher’s marks.');

  const mathList = await call('/results?class_name=class%205', mathTeacher);
  assert.equal(mathList.status, 200);
  assert.equal(mathList.body.length, 2);
  assert.equal(mathList.body.find((row: any) => row.student_id === 'RESULTS-STUDENT-B').subjects.length, 1);
  assert.equal(mathList.body.find((row: any) => row.student_id === 'RESULTS-STUDENT-B').subjects[0].subject_name, 'Math');

  const teacherMathSummary = await call('/teacher/results?class_name=Class%205', mathTeacher);
  assert.equal(teacherMathSummary.status, 200);
  const teacherMixedMath = teacherMathSummary.body.results.find((row: any) => row.student_id === 'RESULTS-STUDENT-B');
  assert.deepEqual(teacherMixedMath.subjects.map((subject: any) => subject.subject_name), ['Math']);
  const visibleTeacherExams = await call('/teacher/exams', mathTeacher);
  assert.equal(visibleTeacherExams.status, 200);
  assert.deepEqual(
    visibleTeacherExams.body.map((exam: any) => exam.id),
    ['RESULTS-EXAM-1'],
    'Teacher exam listing must not trust a stale profile class outside current assignment rows.',
  );

  const teacherScienceSummary = await call('/teacher/results', scienceTeacher);
  assert.equal(teacherScienceSummary.status, 200);
  const teacherMixedScience = teacherScienceSummary.body.results.find((row: any) => row.student_id === 'RESULTS-STUDENT-B');
  assert.deepEqual(teacherMixedScience.subjects.map((subject: any) => subject.subject_name), ['Science']);

  const teacherScienceUpdate = await call('/teacher/results', scienceTeacher, 'POST', {
    exam_id: 'RESULTS-EXAM-1', student_id: 'RESULTS-STUDENT-B',
    subject_name: 'Science', total_marks: 100, obtained_marks: 85,
  });
  assert.equal(teacherScienceUpdate.status, 200, JSON.stringify(teacherScienceUpdate.body));
  assert.deepEqual(teacherScienceUpdate.body.result.subjects.map((subject: any) => subject.subject_name), ['Science']);
  const afterScienceUpdate = await ResultModel.findOne({ record_id: mixedId }).lean();
  assert.equal(afterScienceUpdate?.subjects.find((subject: any) => subject.subject_name === 'Math')?.obtained_marks, 82);
  assert.equal(afterScienceUpdate?.subjects.find((subject: any) => subject.subject_name === 'Science')?.obtained_marks, 85);

  const wrongTeacherSubjectUpdate = await call('/teacher/results', mathTeacher, 'POST', {
    exam_id: 'RESULTS-EXAM-1', student_id: 'RESULTS-STUDENT-B',
    subject_name: 'Science', total_marks: 100, obtained_marks: 90,
  });
  assert.equal(wrongTeacherSubjectUpdate.status, 403);

  const originalTeacherAuditCreate = (AuditLogModel as any).create;
  (AuditLogModel as any).create = async () => { throw new Error('simulated teacher result audit failure'); };
  try {
    const failedTeacherUpdate = await call('/teacher/results', scienceTeacher, 'POST', {
      exam_id: 'RESULTS-EXAM-1', student_id: 'RESULTS-STUDENT-B',
      subject_name: 'Science', total_marks: 100, obtained_marks: 86,
    });
    assert.equal(failedTeacherUpdate.status, 500);
  } finally {
    (AuditLogModel as any).create = originalTeacherAuditCreate;
  }
  assert.equal((await ResultModel.findOne({ record_id: mixedId }).lean())?.subjects.find((subject: any) => subject.subject_name === 'Science')?.obtained_marks, 85);

  const forbiddenReview = await call('/results/' + mixedId + '/publish', mathTeacher, 'PATCH', { published: true });
  assert.equal(forbiddenReview.status, 403);
  const forbiddenDelete = await call('/results/' + mixedId, mathTeacher, 'DELETE');
  assert.equal(forbiddenDelete.status, 403);

  const hiddenBeforePublish = await call('/results', studentB);
  assert.equal(hiddenBeforePublish.status, 200);
  assert.equal(hiddenBeforePublish.body.length, 0);
  assert.match(hiddenBeforePublish.cache, /no-store/i);

  const published = await call('/results/' + mixedId + '/publish', admin, 'PATCH', { published: true });
  assert.equal(published.status, 200);
  const visibleAfterPublish = await call('/results', studentB);
  assert.equal(visibleAfterPublish.body.length, 1);
  const ownResults = await call('/results', studentA);
  assert.equal(ownResults.body.length, 1);
  const ownResultsByAdmission = await call('/results?student_id=RES-ADM-A', studentA);
  assert.equal(ownResultsByAdmission.status, 200, 'A student may use their own admission number as an identifier.');
  assert.equal(ownResultsByAdmission.body.length, 1);
  assert.equal((await call('/results?student_id=RESULTS-STUDENT-B', studentA)).status, 403);
  const adminResultsByAdmission = await call('/results?student_id=RES-ADM-B', admin);
  assert.equal(adminResultsByAdmission.status, 200);
  assert.equal(adminResultsByAdmission.body.length, 1, 'Admin result filters must resolve admission numbers to the canonical student ID.');
  const teacherResultsByAdmission = await call('/results?student_id=RES-ADM-A', mathTeacher);
  assert.equal(teacherResultsByAdmission.status, 200);
  assert.equal(teacherResultsByAdmission.body.length, 1, 'Teacher result filters must resolve admission numbers to the canonical student ID.');
  const parentResultsByAdmission = await call('/results?student_id=RES-ADM-A', parentA);
  assert.equal(parentResultsByAdmission.status, 200);
  assert.equal(parentResultsByAdmission.body.length, 1, 'A linked parent must be able to filter their child result by admission number.');
  const parentResultsByLowercaseAdmission = await call('/results?student_id=res-adm-a', parentA);
  assert.equal(parentResultsByLowercaseAdmission.status, 200);
  assert.equal(parentResultsByLowercaseAdmission.body.length, 1, 'Admission-number lookup is case-insensitive while linked-child authorization remains canonical.');

  const originalAuditCreate = (AuditLogModel as any).create;
  (AuditLogModel as any).create = async () => { throw new Error('simulated result audit failure'); };
  try {
    const failedCreate = await call('/results', admin, 'POST', {
      exam_id: 'RESULTS-EXAM-1', student_id: 'RESULTS-STUDENT-C',
      subjects: [{ subject_name: 'Science', total_marks: 100, obtained_marks: 50 }],
    });
    assert.equal(failedCreate.status, 500);
    const failedPublish = await call('/results/' + mixedId + '/publish', admin, 'PATCH', { published: false });
    assert.equal(failedPublish.status, 500);
    const failedDelete = await call('/results/' + resultId, admin, 'DELETE');
    assert.equal(failedDelete.status, 500);
  } finally {
    (AuditLogModel as any).create = originalAuditCreate;
  }

  assert.equal(await ResultModel.countDocuments({ exam_id: 'RESULTS-EXAM-1', student_id: 'RESULTS-STUDENT-C' }), 0);
  assert.equal((await ResultModel.findOne({ record_id: mixedId }).lean())?.published, true);
  assert.ok(await ResultModel.findOne({ record_id: resultId }).lean(), 'Failed audit must roll back result deletion.');
  assert.equal((await call('/results/' + resultId, admin, 'DELETE')).status, 200);
  assert.equal(await ResultModel.countDocuments({ record_id: resultId }), 0);
});
