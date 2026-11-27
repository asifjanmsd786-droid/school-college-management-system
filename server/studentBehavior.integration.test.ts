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
import { StudentBehaviorRecordModel } from './models/StudentBehaviorRecord.ts';
import { AuditLogModel } from './models/AuditLog.ts';

const BASE_TEST_DATABASE_NAME = 'school_management_integration_test';
const TEST_DATABASE_NAME = `school_mgmt_it_behavior_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: any;
let baseUrl = '';

function token(id: string, email: string, role: 'student' | 'parent' | 'teacher' | 'admin', name: string, linkedStudentIds: string[] = [], linkedId?: string) {
  return generateToken({ id, email, role, name, linked_student_ids: linkedStudentIds, linked_id: linkedId });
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
  if (!mongoUri) throw new Error('MONGODB_TEST_URI is required for student behavior integration tests.');
  const parsed = new URL(mongoUri);
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || parsed.pathname.replace(/^\//, '') !== BASE_TEST_DATABASE_NAME) {
    throw new Error('Student behavior tests may only use localhost and the isolated integration-test database.');
  }
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error('A dedicated test JWT_SECRET is required.');
  parsed.pathname = '/' + TEST_DATABASE_NAME;
  await mongoose.connect(parsed.toString());
  await mongoose.connection.db!.dropDatabase();
  await Promise.all([UserModel.init(), StudentModel.init(), TeacherModel.init(), TeacherAssignmentModel.init(), StudentBehaviorRecordModel.init(), AuditLogModel.init()]);
  await StudentBehaviorRecordModel.createIndexes();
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
    await mongoose.connection.db!.dropDatabase();
    await mongoose.disconnect();
  }
});

test('real MongoDB: teacher scope, pending privacy, admin review races and audit rollback', async () => {
  const users = [
    { record_id: 'BEHAV-ADMIN-A', email: 'behav-admin-a@example.test', name: 'Behavior Admin A', role: 'admin' },
    { record_id: 'BEHAV-ADMIN-B', email: 'behav-admin-b@example.test', name: 'Behavior Admin B', role: 'admin' },
    { record_id: 'BEHAV-TEACHER-USER', email: 'behav-teacher@example.test', name: 'Behavior Teacher', role: 'teacher', linked_id: 'BEHAV-TEACHER' },
    { record_id: 'BEHAV-OTHER-TEACHER-USER', email: 'behav-other-teacher@example.test', name: 'Other Teacher', role: 'teacher', linked_id: 'BEHAV-TEACHER-OTHER' },
    { record_id: 'BEHAV-LEGACY-TEACHER-USER', email: 'behav-legacy-teacher@example.test', name: 'Legacy Teacher', role: 'teacher', linked_id: 'BEHAV-TEACHER-LEGACY' },
    { record_id: 'BEHAV-STUDENT-USER', email: 'behav-student@example.test', name: 'Behavior Student', role: 'student', linked_id: 'BEHAV-STUDENT-A' },
    { record_id: 'BEHAV-PARENT', email: 'behav-parent@example.test', name: 'Behavior Parent', role: 'parent', linked_student_ids: ['BEHAV-STUDENT-A'] },
    { record_id: 'BEHAV-OTHER-PARENT', email: 'behav-other@example.test', name: 'Other Parent', role: 'parent', linked_student_ids: ['BEHAV-STUDENT-B'] },
  ];
  await UserModel.create(users.map(user => ({ ...user, password_hash: 'integration-only-hash', status: 'active' })));
  await TeacherModel.create([
    { record_id: 'BEHAV-TEACHER', name: 'Behavior Teacher', subject: 'Math', classes: ['Class 5'], status: 'Active' },
    { record_id: 'BEHAV-TEACHER-OTHER', user_id: 'BEHAV-OTHER-TEACHER-USER', name: 'Other Teacher', subject: 'Science', classes: ['Class 7'], status: 'Active' },
    { record_id: 'BEHAV-TEACHER-LEGACY', name: 'Legacy Teacher', subject: 'Math', classes: ['Class 5'], status: 'Active' },
  ]);
  await TeacherAssignmentModel.create([
    { teacher_id: 'BEHAV-TEACHER', teacher_name: 'Behavior Teacher', class_name: 'Class 5', section: 'A', subject: 'Math', academic_session: '2026-2027', assigned_date: '2026-11-01' },
    { teacher_id: 'BEHAV-TEACHER-OTHER', teacher_name: 'Other Teacher', class_name: 'Class 7', section: 'A', subject: 'Science', academic_session: '2026-2027', assigned_date: '2026-11-01' },
  ]);
  await StudentModel.create([
    { record_id: 'BEHAV-STUDENT-A', admission_no: 'BEHAV-ADM-A', roll_no: '01', full_name: 'Student A', father_name: 'Parent A', gender: 'Male', class_name: 'Class 5', section: 'A', user_id: 'BEHAV-STUDENT-USER', parent_user_id: 'BEHAV-PARENT', academic_status: 'Active' },
    { record_id: 'BEHAV-STUDENT-B', admission_no: 'BEHAV-ADM-B', roll_no: '02', full_name: 'Student B', father_name: 'Parent B', gender: 'Female', class_name: 'Class 6', section: 'B', parent_user_id: 'BEHAV-OTHER-PARENT', academic_status: 'Active' },
  ]);

  const adminA = token('BEHAV-ADMIN-A', 'behav-admin-a@example.test', 'admin', 'Behavior Admin A');
  const adminB = token('BEHAV-ADMIN-B', 'behav-admin-b@example.test', 'admin', 'Behavior Admin B');
  const teacher = token('BEHAV-TEACHER-USER', 'behav-teacher@example.test', 'teacher', 'Behavior Teacher', [], 'BEHAV-TEACHER-OTHER');
  const legacyTeacher = token('BEHAV-LEGACY-TEACHER-USER', 'behav-legacy-teacher@example.test', 'teacher', 'Legacy Teacher', [], 'BEHAV-TEACHER-LEGACY');
  const student = token('BEHAV-STUDENT-USER', 'behav-student@example.test', 'student', 'Behavior Student', [], 'BEHAV-STUDENT-A');
  const parent = token('BEHAV-PARENT', 'behav-parent@example.test', 'parent', 'Behavior Parent', ['BEHAV-STUDENT-A']);
  const staleParent = token('BEHAV-PARENT', 'behav-parent@example.test', 'parent', 'Behavior Parent', ['BEHAV-STUDENT-B'], 'BEHAV-STUDENT-B');
  const staleStudent = token('BEHAV-STUDENT-USER', 'behav-student@example.test', 'student', 'Behavior Student', [], 'BEHAV-STUDENT-B');
  const otherParent = token('BEHAV-OTHER-PARENT', 'behav-other@example.test', 'parent', 'Other Parent', ['BEHAV-STUDENT-B']);
  const recordDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const futureRecordDate = new Date(Date.parse(recordDate + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
  const payload = (studentId: string, title: string) => ({
    student_id: studentId, category: 'Merit', record_type: 'Achievement', severity: 'Low',
    title, description: 'Excellent classroom participation', record_date: recordDate,
  });

  const deniedWrongClass = await request('/teacher/behavior-records', teacher, { method: 'POST', body: payload('BEHAV-STUDENT-B', 'Wrong class') });
  assert.equal(deniedWrongClass.status, 403);
  const deniedWithoutSectionAssignment = await request('/teacher/behavior-records', legacyTeacher, { method: 'POST', body: payload('BEHAV-STUDENT-A', 'Missing section assignment') });
  assert.equal(deniedWithoutSectionAssignment.status, 403, 'A legacy class-only profile must not authorize behavior records for every section.');
  const invalidCombination = await request('/teacher/behavior-records', teacher, { method: 'POST', body: { ...payload('BEHAV-STUDENT-A', 'Wrong type'), category: 'Merit', record_type: 'Misconduct' } });
  assert.equal(invalidCombination.status, 400);
  const futureDateDenied = await request('/teacher/behavior-records', teacher, { method: 'POST', body: { ...payload('BEHAV-STUDENT-A', 'Future record date'), record_date: futureRecordDate } });
  assert.equal(futureDateDenied.status, 400, 'The API must reject future record dates even when called outside the UI.');

  const originalAuditCreate = (AuditLogModel as any).create;
  (AuditLogModel as any).create = async () => { throw new Error('simulated behavior creation audit failure'); };
  try {
    const failedCreate = await request('/teacher/behavior-records', teacher, { method: 'POST', body: payload('BEHAV-STUDENT-A', 'Audit rollback create') });
    assert.equal(failedCreate.status, 500);
  } finally {
    (AuditLogModel as any).create = originalAuditCreate;
  }
  assert.equal(await StudentBehaviorRecordModel.countDocuments({ title: 'Audit rollback create' }), 0, 'Failed audit must roll back teacher submission.');

  const created = await request('/teacher/behavior-records', teacher, { method: 'POST', body: payload('BEHAV-STUDENT-A', 'Outstanding effort') });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const recordId = created.body.record.record_id;
  assert.equal(created.body.record.status, 'PendingReview');
  assert.equal((await request('/admin/behavior-records', teacher)).status, 403);
  const adminQueue=await request('/admin/behavior-records',adminA);
  assert.match(adminQueue.cacheControl,/no-store/i);

  const studentBefore = await request('/student/behavior-records', student);
  const parentBefore = await request('/student/behavior-records', parent);
  assert.match(studentBefore.cacheControl, /no-store/i);
  assert.match(parentBefore.cacheControl, /no-store/i);
  const otherParentBefore = await request('/student/behavior-records', otherParent);
  const staleParentBefore = await request('/student/behavior-records', staleParent);
  const staleStudentBefore = await request('/student/behavior-records', staleStudent);
  assert.equal(studentBefore.status, 200);
  assert.equal(parentBefore.status, 200);
  assert.equal(studentBefore.body.records.some((row: any) => row.record_id === recordId), false);
  assert.equal(parentBefore.body.records.some((row: any) => row.record_id === recordId), false);
  assert.equal(otherParentBefore.body.records.some((row: any) => row.record_id === recordId), false);
  assert.equal(staleParentBefore.status, 200);
  assert.equal(staleStudentBefore.status, 200);
  assert.equal(staleParentBefore.body.records.some((row: any) => row.record_id === recordId), false);
  assert.equal(staleStudentBefore.body.records.some((row: any) => row.record_id === recordId), false);

  (AuditLogModel as any).create = async () => { throw new Error('simulated behavior review audit failure'); };
  try {
    const failedReview = await request('/admin/behavior-records/' + recordId + '/review', adminA, { method: 'PATCH', body: { status: 'Approved' } });
    assert.equal(failedReview.status, 500);
  } finally {
    (AuditLogModel as any).create = originalAuditCreate;
  }
  const stillPending = await StudentBehaviorRecordModel.findOne({ record_id: recordId }).lean();
  assert.equal(stillPending?.status, 'PendingReview', 'Failed review audit must roll back approval.');

  const reviewRace = await Promise.all([
    request('/admin/behavior-records/' + recordId + '/review', adminA, { method: 'PATCH', body: { status: 'Approved' } }),
    request('/admin/behavior-records/' + recordId + '/review', adminB, { method: 'PATCH', body: { status: 'Approved' } }),
  ]);
  assert.deepEqual(reviewRace.map(result => result.status).sort(), [200, 409], JSON.stringify(reviewRace));
  const approved = await StudentBehaviorRecordModel.findOne({ record_id: recordId }).lean();
  assert.equal(approved?.status, 'Approved');

  const studentAfter = await request('/student/behavior-records', student);
  const parentAfter = await request('/student/behavior-records', parent);
  assert.match(studentAfter.cacheControl, /no-store/i);
  assert.match(parentAfter.cacheControl, /no-store/i);
  const otherParentAfter = await request('/student/behavior-records', otherParent);
  const staleParentAfter = await request('/student/behavior-records', staleParent);
  const staleStudentAfter = await request('/student/behavior-records', staleStudent);
  assert.ok(studentAfter.body.records.some((row: any) => row.record_id === recordId));
  assert.ok(parentAfter.body.records.some((row: any) => row.record_id === recordId));
  assert.equal(studentAfter.body.records[0].created_by_user_id, undefined);
  assert.equal(parentAfter.body.records[0].created_by_user_id, undefined);
  assert.equal(otherParentAfter.body.records.some((row: any) => row.record_id === recordId), false);
  assert.equal(staleParentAfter.status, 200);
  assert.equal(staleStudentAfter.status, 200);
  assert.ok(staleParentAfter.body.records.some((row: any) => row.record_id === recordId));
  assert.ok(staleStudentAfter.body.records.some((row: any) => row.record_id === recordId));
  await UserModel.updateOne({record_id:'BEHAV-PARENT'},{$set:{linked_student_ids:[],linked_id:''}});
  await StudentModel.updateOne({record_id:'BEHAV-STUDENT-A'},{$set:{parent_user_id:''}});
  const parentAfterUnlink=await request('/student/behavior-records',parent);
  assert.equal(parentAfterUnlink.status,200);
  assert.equal(parentAfterUnlink.body.records.length,0);

  const dismissed = await request('/teacher/behavior-records', teacher);
  assert.equal(dismissed.status, 200);
  const auditRows = await AuditLogModel.find({ target_type: 'StudentBehaviorRecord' }).lean();
  assert.ok(auditRows.some(row => row.action === 'Created student behavior record'));
  assert.ok(auditRows.some(row => row.action === 'Reviewed student behavior record'));
  await UserModel.updateOne({ record_id: 'BEHAV-ADMIN-A' }, { $set: { role: 'teacher' } });
  const revokedAdminQueue = await request('/admin/behavior-records', adminA);
  assert.equal(revokedAdminQueue.status, 403);
  await UserModel.updateOne({ record_id: 'BEHAV-PARENT' }, { $set: { status: 'inactive' } });
  const revokedParentRecords = await request('/student/behavior-records', parent);
  assert.equal(revokedParentRecords.status, 403);
  await UserModel.updateOne({ record_id: 'BEHAV-STUDENT-USER' }, { $set: { role: 'parent' } });
  const revokedStudentRecords = await request('/student/behavior-records', student);
  assert.equal(revokedStudentRecords.status, 403);
});
