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
import { ParentTeacherMeetingModel } from './models/ParentTeacherMeeting.ts';
import { AuditLogModel } from './models/AuditLog.ts';

const BASE_TEST_DATABASE_NAME = 'school_management_integration_test';
const TEST_DATABASE_NAME = `school_mgmt_it_meeting_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: any;
let baseUrl = '';

function token(user: { id: string; email: string; role: 'parent' | 'teacher' | 'student'; name: string; linked_id?: string; linked_student_ids?: string[] }) {
  return generateToken({ ...user, linked_student_ids: user.linked_student_ids || [] });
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
    throw new Error('Meeting integration tests may only use the isolated localhost test database. Refusing any other MongoDB target.');
  }
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error('A dedicated test JWT_SECRET is required.');
  parsed.pathname = '/' + TEST_DATABASE_NAME;
  await mongoose.connect(parsed.toString());
  // Reset only this process-scoped disposable database before running fixtures.
  await mongoose.connection.db!.dropDatabase();
  await Promise.all([
    UserModel.init(), StudentModel.init(), TeacherModel.init(), TeacherAssignmentModel.init(),
    ParentTeacherMeetingModel.init(), AuditLogModel.init(),
  ]);
  await ParentTeacherMeetingModel.createIndexes();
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
      // Drop only the PID-scoped meeting test database after the server is closed.
      await mongoose.connection.db!.dropDatabase();
      await mongoose.disconnect();
  }
});

test('real MongoDB: parent ownership, teacher authorization, duplicate races, approval conflicts, cancellation and audit trail', async () => {
  const parentA = await UserModel.create({
    record_id: 'PTM-PARENT-A', email: 'ptm-parent-a@example.test', password_hash: 'integration-only',
    name: 'Parent A', role: 'parent', status: 'active', linked_student_ids: ['PTM-STUDENT-A'],
  });
  const parentB = await UserModel.create({
    record_id: 'PTM-PARENT-B', email: 'ptm-parent-b@example.test', password_hash: 'integration-only',
    name: 'Parent B', role: 'parent', status: 'active', linked_student_ids: ['PTM-STUDENT-B'],
  });
  const teacherUser = await UserModel.create({
    record_id: 'PTM-TEACHER-USER', email: 'ptm-teacher@example.test', password_hash: 'integration-only',
    name: 'Meeting Teacher', role: 'teacher', status: 'active', linked_id: 'PTM-TEACHER',
  });
  const otherTeacherUser = await UserModel.create({
    record_id: 'PTM-OTHER-TEACHER-USER', email: 'ptm-other-teacher@example.test', password_hash: 'integration-only',
    name: 'Other Teacher', role: 'teacher', status: 'active', linked_id: 'PTM-OTHER-TEACHER',
  });
  const classOnlyTeacherUser = await UserModel.create({
    record_id: 'PTM-CLASS-ONLY-USER', email: 'ptm-class-only@example.test', password_hash: 'integration-only',
    name: 'Class Only Teacher', role: 'teacher', status: 'active', linked_id: 'PTM-CLASS-ONLY',
  });
  const inactiveTeacherUser = await UserModel.create({
    record_id: 'PTM-INACTIVE-TEACHER-USER', email: 'ptm-inactive-teacher@example.test', password_hash: 'integration-only',
    name: 'Inactive Teacher', role: 'teacher', status: 'inactive', linked_id: 'PTM-INACTIVE-TEACHER',
  });
  await UserModel.create({
    record_id: 'PTM-STUDENT-USER', email: 'ptm-student@example.test', password_hash: 'integration-only',
    name: 'Student User', role: 'student', status: 'active', linked_id: 'PTM-STUDENT-A',
  });
  await TeacherModel.create([
    { record_id: 'PTM-TEACHER', user_id: teacherUser.record_id, name: 'Meeting Teacher', subject: 'Math', classes: ['Class 5'], status: 'Active' },
    { record_id: 'PTM-OTHER-TEACHER', user_id: otherTeacherUser.record_id, name: 'Other Teacher', subject: 'Math', classes: ['Class 5'], status: 'Active' },
    { record_id: 'PTM-INACTIVE-TEACHER', user_id: inactiveTeacherUser.record_id, name: 'Inactive Teacher', subject: 'Math', classes: ['Class 5'], status: 'Active' },
    { record_id: 'PTM-CLASS-ONLY', user_id: classOnlyTeacherUser.record_id, name: 'Class Only Teacher', subject: 'Math', classes: ['Class 5'], status: 'Active' },
  ]);
  await TeacherAssignmentModel.create({
    teacher_id: 'PTM-TEACHER', teacher_name: 'Meeting Teacher', class_name: 'Class 5',
    section: 'A', subject: 'Math', academic_session: '2026-2027', assigned_date: '2026-11-01',
  });
  await TeacherAssignmentModel.create({
    teacher_id: 'PTM-INACTIVE-TEACHER', teacher_name: 'Inactive Teacher', class_name: 'Class 5',
    section: 'A', subject: 'Math', academic_session: '2026-2027', assigned_date: '2026-11-01',
  });
  await StudentModel.create([
    { record_id: 'PTM-STUDENT-A', admission_no: 'PTM-ADM-A', roll_no: 'PTM-01', full_name: 'Student A', father_name: 'Parent A', gender: 'Male', class_name: 'Class 5', section: 'A', parent_user_id: parentA.record_id, academic_status: 'Active' },
    { record_id: 'PTM-STUDENT-B', admission_no: 'PTM-ADM-B', roll_no: 'PTM-02', full_name: 'Student B', father_name: 'Parent B', gender: 'Female', class_name: 'Class 5', section: 'A', parent_user_id: parentB.record_id, academic_status: 'Active' },
  ]);

  const parentAToken = token({ id: parentA.record_id!, email: parentA.email, role: 'parent', name: parentA.name, linked_student_ids: ['PTM-STUDENT-A'] });
  const staleParentToken = token({ id: parentA.record_id!, email: parentA.email, role: 'parent', name: parentA.name, linked_id: 'PTM-STUDENT-B', linked_student_ids: ['PTM-STUDENT-B'] });
  const parentBToken = token({ id: parentB.record_id!, email: parentB.email, role: 'parent', name: parentB.name, linked_student_ids: ['PTM-STUDENT-B'] });
  const teacherToken = token({ id: teacherUser.record_id!, email: teacherUser.email, role: 'teacher', name: teacherUser.name, linked_id: 'PTM-TEACHER' });
  const classOnlyTeacherToken = token({ id: classOnlyTeacherUser.record_id!, email: classOnlyTeacherUser.email, role: 'teacher', name: classOnlyTeacherUser.name, linked_id: 'PTM-CLASS-ONLY' });
  const staleTeacherToken = token({ id: teacherUser.record_id!, email: teacherUser.email, role: 'teacher', name: teacherUser.name, linked_id: 'PTM-OTHER-TEACHER' });
  const otherTeacherToken = token({ id: otherTeacherUser.record_id!, email: otherTeacherUser.email, role: 'teacher', name: otherTeacherUser.name, linked_id: 'PTM-OTHER-TEACHER' });
  const studentToken = token({ id: 'PTM-STUDENT-USER', email: 'ptm-student@example.test', role: 'student', name: 'Student User', linked_id: 'PTM-STUDENT-A' });

  const meetingDate = new Date();
  meetingDate.setUTCDate(meetingDate.getUTCDate() + 10);
  const date = meetingDate.toISOString().slice(0, 10);
  const payload = (studentId: string, time: string, topic: string) => ({
    student_id: studentId, teacher_id: 'PTM-TEACHER', subject: 'Math',
    meeting_date: date, meeting_time: time, topic,
  });

  const assignedTeachers=await request('/parent/teachers?student_id=PTM-STUDENT-A',parentAToken);
  assert.equal(assignedTeachers.status,200);
  assert.equal(assignedTeachers.body.teachers.some((row:any)=>row.id==='PTM-INACTIVE-TEACHER'),false,'Inactive teacher accounts must not appear as bookable meeting recipients.');
  const inactiveTeacherBooking=await request('/parent/meetings',parentAToken,{method:'POST',body:{...payload('PTM-STUDENT-A','09:00','Inactive teacher booking'),teacher_id:'PTM-INACTIVE-TEACHER'}});
  assert.equal(inactiveTeacherBooking.status,404,'Parents must not create meetings for a disabled teacher account.');
  const classOnlyTeacherBooking=await request('/parent/meetings',parentAToken,{method:'POST',body:{...payload('PTM-STUDENT-A','09:30','Class-only teacher must be denied'),teacher_id:'PTM-CLASS-ONLY'}});
  assert.equal(classOnlyTeacherBooking.status,403,'A teacher class list without an explicit live class/section/subject assignment must not authorize meetings.');

  const intruder = await request('/parent/meetings', parentBToken, { method: 'POST', body: payload('PTM-STUDENT-A', '10:00', 'Unauthorized child') });
  assert.equal(intruder.status, 403, JSON.stringify(intruder.body));
  const staleParentChildList = await request('/parent/teachers?student_id=PTM-STUDENT-B', staleParentToken);
  assert.equal(staleParentChildList.status, 404);
  const staleParentCreate = await request('/parent/meetings', staleParentToken, { method: 'POST', body: payload('PTM-STUDENT-B', '10:00', 'Stale JWT child must be denied') });
  assert.equal(staleParentCreate.status, 403);
  const studentRoleBlocked = await request('/parent/meetings', studentToken, { method: 'POST', body: payload('PTM-STUDENT-A', '10:00', 'Wrong role') });
  assert.equal(studentRoleBlocked.status, 403);

  const originalAuditCreate = (AuditLogModel as any).create;
  (AuditLogModel as any).create = async () => { throw new Error('simulated meeting request audit failure'); };
  try {
    const failedAuditRequest = await request('/parent/meetings', parentAToken, { method: 'POST', body: payload('PTM-STUDENT-A', '13:00', 'Audit rollback check') });
    assert.equal(failedAuditRequest.status, 500);
  } finally {
    (AuditLogModel as any).create = originalAuditCreate;
  }
  assert.equal(await ParentTeacherMeetingModel.countDocuments({ parent_user_id: parentA.record_id, meeting_time: '13:00' }), 0, 'Failed request audit must roll back the meeting record.');

  const first = await request('/parent/meetings', parentAToken, { method: 'POST', body: payload('PTM-STUDENT-A', '10:00', 'Concurrent approval A') });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const duplicate = await request('/parent/meetings', parentAToken, { method: 'POST', body: payload('PTM-STUDENT-A', '10:00', 'Duplicate request') });
  assert.equal(duplicate.status, 409, JSON.stringify(duplicate.body));

  // Two simultaneous submissions for the same parent, child and slot must be serialized by the database index.
  const duplicateRace = await Promise.all([
    request('/parent/meetings', parentAToken, { method: 'POST', body: payload('PTM-STUDENT-A', '12:00', 'Concurrent duplicate A') }),
    request('/parent/meetings', parentAToken, { method: 'POST', body: payload('PTM-STUDENT-A', '12:00', 'Concurrent duplicate B') }),
  ]);
  assert.deepEqual(duplicateRace.map(result => result.status).sort(), [201, 409]);
  const activeDuplicateRows = await ParentTeacherMeetingModel.countDocuments({
    parent_user_id: parentA.record_id, student_id: 'PTM-STUDENT-A',
    meeting_date: date, meeting_time: '12:00', status: { $in: ['Requested', 'Approved'] },
  });
  assert.equal(activeDuplicateRows, 1, 'Concurrent submissions must leave exactly one active request.');

  const second = await request('/parent/meetings', parentBToken, { method: 'POST', body: payload('PTM-STUDENT-B', '10:00', 'Concurrent approval B') });
  assert.equal(second.status, 201, JSON.stringify(second.body));
  const approvalAttempts = await Promise.all([
    request('/teacher/meetings/' + first.body.meeting.meeting_id, staleTeacherToken, { method: 'PATCH', body: { status: 'Approved' } }),
    request('/teacher/meetings/' + second.body.meeting.meeting_id, teacherToken, { method: 'PATCH', body: { status: 'Approved' } }),
  ]);
  assert.deepEqual(approvalAttempts.map(result => result.status).sort(), [200, 409]);

  const approvedMeeting = approvalAttempts.find(result => result.status === 200)!;
  const approvedId = approvedMeeting.body.meeting.meeting_id;
  const unauthorizedTeacherUpdate = await request('/teacher/meetings/' + approvedId, otherTeacherToken, { method: 'PATCH', body: { status: 'Completed' } });
  assert.equal(unauthorizedTeacherUpdate.status, 404);

  const cancelApprovalRace = await request('/parent/meetings', parentAToken, { method: 'POST', body: payload('PTM-STUDENT-A', '13:30', 'Cancel versus approve') });
  assert.equal(cancelApprovalRace.status, 201);
  const raceMeetingId = cancelApprovalRace.body.meeting.meeting_id;
  const cancelApprovalAttempts = await Promise.all([
    request('/parent/meetings/' + raceMeetingId + '/cancel', parentAToken, { method: 'PATCH' }),
    request('/teacher/meetings/' + raceMeetingId, teacherToken, { method: 'PATCH', body: { status: 'Approved' } }),
  ]);
  assert.equal(cancelApprovalAttempts.filter(result => result.status === 200).length, 1, JSON.stringify(cancelApprovalAttempts));
  assert.ok(cancelApprovalAttempts.every(result => [200, 404, 409].includes(result.status)), JSON.stringify(cancelApprovalAttempts));
  const raceFinal = await ParentTeacherMeetingModel.findOne({ meeting_id: raceMeetingId }).lean();
  assert.ok(['Cancelled', 'Approved'].includes(raceFinal?.status || ''), 'Cancellation and approval must resolve to one valid final state.');

  const auditFailureMeeting = await request('/parent/meetings', parentAToken, { method: 'POST', body: payload('PTM-STUDENT-A', '14:00', 'Audit rollback on review') });
  assert.equal(auditFailureMeeting.status, 201);
  const auditFailureId = auditFailureMeeting.body.meeting.meeting_id;
  (AuditLogModel as any).create = async () => { throw new Error('simulated teacher review audit failure'); };
  try {
    const failedReviewAudit = await request('/teacher/meetings/' + auditFailureId, teacherToken, { method: 'PATCH', body: { status: 'Approved' } });
    assert.equal(failedReviewAudit.status, 500);
  } finally {
    (AuditLogModel as any).create = originalAuditCreate;
  }
  const stillPendingAfterAuditFailure = await ParentTeacherMeetingModel.findOne({ meeting_id: auditFailureId }).lean();
  assert.equal(stillPendingAfterAuditFailure?.status, 'Requested', 'Failed review audit must roll back the status transition.');

  const pending = await request('/parent/meetings', parentAToken, { method: 'POST', body: payload('PTM-STUDENT-A', '11:00', 'Cancel this request') });
  assert.equal(pending.status, 201, JSON.stringify(pending.body));
  const cancelled = await request('/parent/meetings/' + pending.body.meeting.meeting_id + '/cancel', parentAToken, { method: 'PATCH' });
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
  assert.equal(cancelled.body.meeting.status, 'Cancelled');

  const parentHistory = await request('/parent/meetings', parentAToken);
  assert.equal(parentHistory.status, 200);
  assert.match(parentHistory.cacheControl,/no-store/i);
  assert.ok(parentHistory.body.meetings.every((meeting: any) => meeting.parent_user_id === parentA.record_id));
  const teacherHistory = await request('/teacher/meetings', staleTeacherToken);
  assert.equal(teacherHistory.status, 200);
  assert.match(teacherHistory.cacheControl,/no-store/i);
  assert.ok(teacherHistory.body.meetings.every((meeting: any) => meeting.teacher_id === 'PTM-TEACHER'));

  const auditRows = await AuditLogModel.find({ target_type: 'ParentTeacherMeeting' }).lean();
  assert.ok(auditRows.some(row => row.action === 'Requested parent-teacher meeting'));
  assert.ok(auditRows.some(row => row.action === 'Cancelled parent-teacher meeting'));
  assert.ok(auditRows.some(row => row.action === 'Updated parent-teacher meeting' && row.target_id === approvedId));
  const duplicateIndex = ParentTeacherMeetingModel.schema.indexes().find(([keys, options]: any) =>
    keys.parent_user_id === 1 && keys.student_id === 1 && options.unique === true
  );
  assert.ok(duplicateIndex, 'A compound unique index must protect concurrent duplicate active requests.');

  await StudentModel.updateOne({record_id:'PTM-STUDENT-A'},{$set:{academic_status:'Inactive'}});
  const inactiveStudentBooking=await request('/parent/meetings',parentAToken,{method:'POST',body:payload('PTM-STUDENT-A','14:30','Inactive student booking')});
  assert.equal(inactiveStudentBooking.status,403,'Parents cannot book meetings for inactive student profiles.');
  await StudentModel.updateOne({record_id:'PTM-STUDENT-A'},{$set:{academic_status:'Active'}});

  const pendingAfterHistory=await request('/parent/meetings',parentAToken,{method:'POST',body:payload('PTM-STUDENT-A','15:00','Parent unlink access test')});
  assert.equal(pendingAfterHistory.status,201);
  await UserModel.updateOne({record_id:'PTM-PARENT-A'},{$set:{linked_student_ids:[],linked_id:''}});
  await StudentModel.updateOne({record_id:'PTM-STUDENT-A'},{$set:{parent_user_id:''}});
  const historyAfterUnlink=await request('/parent/meetings',parentAToken);
  assert.equal(historyAfterUnlink.status,200);
  assert.equal(historyAfterUnlink.body.meetings.length,0);
  const createAfterUnlink=await request('/parent/meetings',parentAToken,{method:'POST',body:payload('PTM-STUDENT-A','16:00','Must be denied after unlink')});
  assert.equal(createAfterUnlink.status,403);
  const cancelAfterUnlink=await request('/parent/meetings/'+pendingAfterHistory.body.meeting.meeting_id+'/cancel',parentAToken,{method:'PATCH'});
  assert.equal(cancelAfterUnlink.status,403);
});
