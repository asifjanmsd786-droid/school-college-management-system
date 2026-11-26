import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import { examAttendanceRouter } from './examAttendanceRoutes.ts';
import { generateToken } from './auth.ts';
import { UserModel } from './models/User.ts';
import { TeacherModel } from './models/Teacher.ts';
import { ExamSeatingPlanModel } from './models/ExamSeatingPlan.ts';
import { ExamAttendanceModel } from './models/ExamAttendance.ts';
import { AuditLogModel } from './models/AuditLog.ts';

const BASE_DATABASE = 'school_management_integration_test';
const DATABASE = `school_mgmt_it_exam_attendance_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: any;
let baseUrl = '';

const token = (id: string, role: 'super_admin' | 'teacher') =>
  generateToken({ id, email: id + '@example.test', role, name: 'Test', linked_student_ids: [] });

async function call(path: string, auth: string, method = 'GET', body?: unknown) {
  const response = await fetch(baseUrl + path, {
    method,
    headers: { Authorization: 'Bearer ' + auth, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const raw = await response.text();
  let data: any;
  try { data = JSON.parse(raw); } catch { data = raw; }
  return { status: response.status, body: data };
}

before(async () => {
  if (!mongoUri) throw new Error('MONGODB_TEST_URI required');
  const parsed = new URL(mongoUri);
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || parsed.pathname.slice(1) !== BASE_DATABASE) {
    throw new Error('Refusing non-local integration database');
  }
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error('Dedicated test JWT_SECRET required');
  parsed.pathname = '/' + DATABASE;
  await mongoose.connect(parsed.toString());
  await mongoose.connection.db!.dropDatabase();
  await Promise.all([
    UserModel.init(),
    TeacherModel.init(),
    ExamSeatingPlanModel.init(),
    ExamAttendanceModel.init(),
    AuditLogModel.init(),
  ]);
  await ExamAttendanceModel.createIndexes();

  const app = express();
  app.use(express.json());
  app.use(examAttendanceRouter);
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  baseUrl = 'http://127.0.0.1:' + server.address().port;
});

after(async () => {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.db!.dropDatabase();
    await mongoose.disconnect();
  }
});

test('exam attendance requires admin, complete seating roster and atomic audit writes', async () => {
  const admin = await UserModel.create({
    record_id: 'ATT-ADMIN', email: 'att.admin@example.test', password_hash: 'test',
    name: 'Admin', role: 'super_admin', status: 'active',
  });
  const teacherUser = await UserModel.create({
    record_id: 'ATT-TEACHER-USER', email: 'att.teacher.user@example.test', password_hash: 'test',
    name: 'Teacher User', role: 'teacher', status: 'active',
  });
  const teacher = await TeacherModel.create({
    record_id: 'ATT-TEACHER', name: 'Invigilator One', subject: 'Science', status: 'Active',
  });
  const adminToken = token(admin.record_id!, 'super_admin');
  const teacherToken = token(teacherUser.record_id!, 'teacher');

  await ExamSeatingPlanModel.create({
    plan_id: 'ATT-PLAN-1', exam_id: 'ATT-EXAM', exam_title: 'Annual Exam',
    exam_date: '2026-11-18', session: 'Morning', class_name: 'Class 8',
    section: 'A', room: 'Hall A', capacity: 2,
    seats: [
      { student_id: 'ATT-STU-1', student_name: 'Student One', roll_no: '01', seat_number: '1' },
      { student_id: 'ATT-STU-2', student_name: 'Student Two', roll_no: '02', seat_number: '2' },
    ],
  });

  assert.equal((await call('/admin/exam-attendance', teacherToken)).status, 403);
  const bad = await call('/admin/exam-attendance/ATT-PLAN-1', adminToken, 'PUT', {
    invigilator_ids: ['ATT-TEACHER'],
    marks: [{ student_id: 'ATT-STU-1', status: 'Present' }],
  });
  assert.equal(bad.status, 400);

  const originalAuditCreate = (AuditLogModel as any).create;
  (AuditLogModel as any).create = async () => { throw new Error('simulated exam attendance audit failure'); };
  try {
    const failedSave = await call('/admin/exam-attendance/ATT-PLAN-1', adminToken, 'PUT', {
      invigilator_ids: ['ATT-TEACHER'],
      marks: [
        { student_id: 'ATT-STU-1', status: 'Present' },
        { student_id: 'ATT-STU-2', status: 'Absent', note: 'Not present at roll call' },
      ],
    });
    assert.equal(failedSave.status, 500);
  } finally {
    (AuditLogModel as any).create = originalAuditCreate;
  }
  assert.equal(await ExamAttendanceModel.countDocuments({ plan_id: 'ATT-PLAN-1' }), 0);
  assert.equal(await AuditLogModel.countDocuments({ target_type: 'ExamAttendance' }), 0);

  const saved = await call('/admin/exam-attendance/ATT-PLAN-1', adminToken, 'PUT', {
    invigilator_ids: [teacher.record_id],
    marks: [
      { student_id: 'ATT-STU-1', status: 'Present' },
      { student_id: 'ATT-STU-2', status: 'Absent', note: 'Not present at roll call' },
    ],
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.record.marks.length, 2);
  assert.equal(saved.body.record.invigilators[0].teacher_name, 'Invigilator One');
  assert.equal((await call('/admin/exam-attendance', adminToken)).body.records.length, 1);
  assert.equal(await ExamAttendanceModel.countDocuments({ plan_id: 'ATT-PLAN-1' }), 1);
  assert.equal(await AuditLogModel.countDocuments({ target_type: 'ExamAttendance' }), 1);

  (AuditLogModel as any).create = async () => { throw new Error('simulated exam attendance update audit failure'); };
  try {
    const failedUpdate = await call('/admin/exam-attendance/ATT-PLAN-1', adminToken, 'PUT', {
      invigilator_ids: [teacher.record_id],
      marks: [
        { student_id: 'ATT-STU-1', status: 'Absent' },
        { student_id: 'ATT-STU-2', status: 'Present' },
      ],
    });
    assert.equal(failedUpdate.status, 500);
  } finally {
    (AuditLogModel as any).create = originalAuditCreate;
  }
  const unchanged = await ExamAttendanceModel.findOne({ plan_id: 'ATT-PLAN-1' }).lean();
  assert.equal(unchanged?.marks[0].status, 'Present', 'Audit failure must roll back attendance edits.');

  await ExamSeatingPlanModel.create({
    plan_id: 'ATT-PLAN-2', exam_id: 'ATT-EXAM', exam_title: 'Annual Exam',
    exam_date: '2026-11-18', session: 'Morning', class_name: 'Class 9',
    section: 'A', room: 'Hall B', capacity: 1,
    seats: [{ student_id: 'ATT-STU-3', student_name: 'Student Three', roll_no: '03', seat_number: '1' }],
  });
  const dutyClash = await call('/admin/exam-attendance/ATT-PLAN-2', adminToken, 'PUT', {
    invigilator_ids: [teacher.record_id],
    marks: [{ student_id: 'ATT-STU-3', status: 'Present' }],
  });
  assert.equal(dutyClash.status, 409);
  assert.match(dutyClash.body.error, /already assigned/i);

  const alternateTeacherIdClash = await call('/admin/exam-attendance/ATT-PLAN-2', adminToken, 'PUT', {
    invigilator_ids: [String(teacher._id)],
    marks: [{ student_id: 'ATT-STU-3', status: 'Present' }],
  });
  assert.equal(alternateTeacherIdClash.status, 409, 'Mongo _id and record_id aliases must resolve to the same invigilator identity.');

  await ExamSeatingPlanModel.create([
    {
      plan_id: 'ATT-PLAN-3', exam_id: 'ATT-EXAM', exam_title: 'Annual Exam',
      exam_date: '2026-11-18', session: 'Morning', class_name: 'Class 10',
      section: 'A', room: 'Hall C', capacity: 1,
      seats: [{ student_id: 'ATT-STU-4', student_name: 'Student Four', roll_no: '04', seat_number: '1' }],
    },
    {
      plan_id: 'ATT-PLAN-4', exam_id: 'ATT-EXAM', exam_title: 'Annual Exam',
      exam_date: '2026-11-18', session: 'Morning', class_name: 'Class 11',
      section: 'A', room: 'Hall D', capacity: 1,
      seats: [{ student_id: 'ATT-STU-5', student_name: 'Student Five', roll_no: '05', seat_number: '1' }],
    },
  ]);
  const noInvigilatorsOne=await call('/admin/exam-attendance/ATT-PLAN-3',adminToken,'PUT',{
    invigilator_ids:[],marks:[{student_id:'ATT-STU-4',status:'Present'}],
  });
  const noInvigilatorsTwo=await call('/admin/exam-attendance/ATT-PLAN-4',adminToken,'PUT',{
    invigilator_ids:[],marks:[{student_id:'ATT-STU-5',status:'Present'}],
  });
  assert.equal(noInvigilatorsOne.status,200,JSON.stringify(noInvigilatorsOne.body));
  assert.equal(noInvigilatorsTwo.status,200,JSON.stringify(noInvigilatorsTwo.body));
});
