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
  // Reset only this PID-scoped disposable database before creating test indexes.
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
    { record_id: 'BEHAV-STUDENT-USER', email: 'behav-student@example.test', name: 'Behavior Student', role: 'student', linked_id: 'BEHAV-STUDENT-A' },
    { record_id: 'BEHAV-PARENT', email: 'behav-parent@example.test', name: 'Behavior Parent', role: 'parent', linked_student_ids: ['BEHAV-STUDENT-A'] },
    { record_id: 'BEHAV-OTHER-PARENT', email: 'behav-other@example.test', name: 'Other Parent', role: 'parent', linked_student_ids: ['BEHAV-STUDENT-B'] },
  ];
  await UserModel.create(users.map(user => ({ ...user, password_hash: 'integration-only-hash', status: 'active' })));
  await TeacherModel.create([
    { record_id: 'BEHAV-TEACHER', name: 'Behavior Teacher', subject: 'Math', classes: ['Class 5'], status: 'Active' },
    { record_id: 'BEHAV-TEACHER-OTHER', user_id: 'BEHAV-OTHER-TEACHER-USER', name: 'Other Teacher', subject: 'Science', classes: ['Class 7'], status: 'Active' },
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
  const teacher = token('BEHAV-TEACHER-USER', 'behav-teacher@example.test', 'teacher', 'Behavior Teacher', [], 'BEHAV-TEACHER');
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
  const invalidCombination = await request('/teacher/behavior-records', teacher, { method: 'POST', body: { ...payload('BEHAV-STUDENT-A', 'Wrong type'), category: 'Merit', record_type: 'Misconduct' } });
  assert.equal(invalidCombination.status, 400);
  const futureDateDenied = await request('/teacher/behavior-records', teacher, { method: 'POST', body: { ...payload('BEHAV-STUDENT-A', 'Future record date'), record_date: futureRecordDate } });
  assert.equal(futureDateDenied.status, 400, 'The API must reject future record dates even when called outside the UI.');
  const malformedStudentId = await request('/teacher/behavior-records', teacher, { method: 'POST', body: payload('abcdefghijkl', 'Malformed student id') });
  assert.equal(malformedStudentId.status, 404);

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
  const extraCreates = await Promise.all(['Leadership recognition','Teamwork contribution','Reading improvement'].map(title =>
    request('/teacher/behavior-records', teacher, { method: 'POST', body: payload('BEHAV-STUDENT-A', title) })
  ));
  assert.ok(extraCreates.every(result => result.status === 201), JSON.stringify(extraCreates));
  assert.equal((await request('/admin/behavior-records', teacher)).status, 403);
  const adminQueue=await request('/admin/behavior-records',adminA);
  assert.match(adminQueue.cacheControl,/no-store/i);
  assert.equal(adminQueue.body.total,4);
  assert.equal(adminQueue.body.status_counts.PendingReview,4);
  const teacherPageOne=await request('/teacher/behavior-records?page=1&limit=2',teacher);
  const teacherPageTwo=await request('/teacher/behavior-records?page=2&limit=2',teacher);
  assert.equal(teacherPageOne.body.records.length,2);
  assert.equal(teacherPageTwo.body.records.length,2);
  assert.ok(teacherPageOne.body.has_more);
  assert.equal(new Set([...teacherPageOne.body.records,...teacherPageTwo.body.records].map((row:any)=>row.record_id)).size,4);
  const adminPageOne=await request('/admin/behavior-records?status=All&page=1&limit=2',adminA);
  const adminPageTwo=await request('/admin/behavior-records?status=All&page=2&limit=2',adminA);
  assert.equal(adminPageOne.body.records.length,2);
  assert.equal(adminPageTwo.body.records.length,2);
  assert.ok(adminPageOne.body.has_more);
  assert.equal(new Set([...adminPageOne.body.records,...adminPageTwo.body.records].map((row:any)=>row.record_id)).size,4);
  assert.equal((await request('/admin/behavior-records?status=Invalid',adminA)).status,400);
  assert.equal((await request('/admin/behavior-records?page=0',adminA)).status,400);
  assert.equal((await request('/teacher/behavior-records?page=0',teacher)).status,400);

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
    request('/admin/behavior-records/' + recordId + '/review', adminA, { method: 'PATCH', body: { status: 'Approved', reviewer_note: 'Internal review note' } }),
    request('/admin/behavior-records/' + recordId + '/review', adminB, { method: 'PATCH', body: { status: 'Approved', reviewer_note: 'Internal review note' } }),
  ]);
  assert.deepEqual(reviewRace.map(result => result.status).sort(), [200, 409], JSON.stringify(reviewRace));
  const approved = await StudentBehaviorRecordModel.findOne({ record_id: recordId }).lean();
  assert.equal(approved?.status, 'Approved');
  for(const extra of extraCreates){
    const extraId=extra.body.record.record_id;
    const extraReview=await request('/admin/behavior-records/'+extraId+'/review',adminA,{method:'PATCH',body:{status:'Approved',reviewer_note:'Internal review note'}});
    assert.equal(extraReview.status,200);
  }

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
  assert.equal(studentAfter.body.records[0].reviewer_note, undefined, 'Internal reviewer notes must not be exposed to students.');
  assert.equal(parentAfter.body.records[0].reviewer_note, undefined, 'Internal reviewer notes must not be exposed to parents.');
  assert.equal(studentAfter.body.records.length,4);
  const studentPageOne=await request('/student/behavior-records?page=1&limit=2',student);
  const studentPageTwo=await request('/student/behavior-records?page=2&limit=2',student);
  const parentPageOne=await request('/student/behavior-records?page=1&limit=2',parent);
  const parentPageTwo=await request('/student/behavior-records?page=2&limit=2',parent);
  assert.equal(studentPageOne.body.records.length,2);
  assert.equal(studentPageTwo.body.records.length,2);
  assert.equal(parentPageOne.body.records.length,2);
  assert.equal(parentPageTwo.body.records.length,2);
  assert.ok(studentPageOne.body.has_more);
  assert.equal(new Set([...studentPageOne.body.records,...studentPageTwo.body.records].map((row:any)=>row.record_id)).size,4);
  assert.equal((await request('/student/behavior-records?page=0',student)).status,400);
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
  const changedRoleRecords = await request('/student/behavior-records', student);
  assert.equal(changedRoleRecords.status, 200);
  assert.deepEqual(changedRoleRecords.body.records, [], 'A live role change to an unlinked parent may only return an empty parent-visible record list.');
});
