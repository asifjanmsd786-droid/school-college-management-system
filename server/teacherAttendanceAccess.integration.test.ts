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
import { AttendanceModel } from './models/Attendance.ts';
import { TimetableModel } from './models/Timetable.ts';

const BASE_DATABASE = 'school_management_integration_test';
const TEST_DATABASE = `${BASE_DATABASE}_teacher_attendance_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: any;
let baseUrl = '';

function token(id: string) {
  return generateToken({
    id,
    email: 'attendance-teacher@example.test',
    role: 'teacher',
    name: 'Attendance Teacher',
    linked_student_ids: [],
  });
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
  return { status: response.status, body: data };
}

before(async () => {
  if (!mongoUri) throw new Error('MONGODB_TEST_URI is required for the teacher attendance integration suite.');
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    throw new Error('A dedicated 32+ character test JWT_SECRET is required.');
  }
  const parsed = new URL(mongoUri);
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) ||
      parsed.pathname.replace(/^\//, '') !== BASE_DATABASE) {
    throw new Error('Teacher attendance tests may only use localhost and the isolated integration-test database.');
  }
  parsed.pathname = '/' + TEST_DATABASE;
  await mongoose.connect(parsed.toString());
  await mongoose.connection.db!.dropDatabase();
  await Promise.all([
    UserModel.init(), StudentModel.init(), TeacherModel.init(),
    TeacherAssignmentModel.init(), AttendanceModel.init(), TimetableModel.init(),
  ]);

  await UserModel.create({
    record_id: 'ATTENDANCE-TEACHER-USER',
    email: 'attendance-teacher@example.test',
    password_hash: 'test-only',
    name: 'Attendance Teacher',
    role: 'teacher',
    status: 'active',
  });

  await TeacherModel.create({
    record_id: 'ATTENDANCE-TEACHER',
    user_id: 'ATTENDANCE-TEACHER-USER',
    name: 'Attendance Teacher',
    subject: 'Math',
    // Deliberately stale/broad profile classes: assignment rows must narrow access.
    classes: ['Class 5', 'Class 6'],
    status: 'Active',
  });

  await TeacherAssignmentModel.create({
    teacher_id: 'ATTENDANCE-TEACHER',
    teacher_name: 'Attendance Teacher',
    class_name: 'Class 5',
    section: 'A',
    subject: 'Math',
    academic_session: '2026-2027',
    assigned_date: '2026-11-01',
  });

  await UserModel.create({
    record_id: 'ATTENDANCE-TEACHER-USER-2',
    email: 'attendance-teacher-2@example.test',
    password_hash: 'test-only',
    name: 'Attendance Teacher',
    role: 'teacher',
    status: 'active',
  });

  // Same display name, but a distinct authenticated account and teacher record.
  await TeacherModel.create({
    record_id: 'ATTENDANCE-TEACHER-2',
    user_id: 'ATTENDANCE-TEACHER-USER-2',
    name: 'Attendance Teacher',
    subject: 'Science',
    classes: ['Class 6'],
    status: 'Active',
  });

  await TeacherAssignmentModel.create({
    teacher_id: 'ATTENDANCE-TEACHER-2',
    teacher_name: 'Attendance Teacher',
    class_name: 'Class 6',
    section: 'A',
    subject: 'Science',
    academic_session: '2026-2027',
    assigned_date: '2026-11-01',
  });

  await TimetableModel.create([
    {
      record_id: 'ATT-TT-TEACHER-1', teacher_id: 'ATTENDANCE-TEACHER',
      teacher_name: 'Attendance Teacher', class_name: 'Class 5', section: 'A',
      subject: 'Math', day: 'Monday', start_time: '08:00', end_time: '08:40', room: 'R5',
    },
    {
      record_id: 'ATT-TT-TEACHER-2', teacher_id: 'ATTENDANCE-TEACHER-2',
      teacher_name: 'Attendance Teacher', class_name: 'Class 6', section: 'A',
      subject: 'Science', day: 'Monday', start_time: '08:00', end_time: '08:40', room: 'R6',
    },
    {
      record_id: 'ATT-TT-LEGACY-1', teacher_name: 'Attendance Teacher',
      class_name: 'Class 5', section: 'A', subject: 'Math',
      day: 'Tuesday', start_time: '09:00', end_time: '09:40', room: 'Legacy 5',
    },
    {
      record_id: 'ATT-TT-LEGACY-2', teacher_name: 'Attendance Teacher',
      class_name: 'Class 6', section: 'A', subject: 'Science',
      day: 'Tuesday', start_time: '09:00', end_time: '09:40', room: 'Legacy 6',
    },
  ]);

  await StudentModel.create([
    {
      record_id: 'ATTENDANCE-STUDENT-5A', admission_no: 'ATT-5A', roll_no: '01',
      full_name: 'Student Five A', father_name: 'Parent A', gender: 'Male',
      class_name: 'Class 5', section: 'A', academic_status: 'Active',
    },
    {
      record_id: 'ATTENDANCE-STUDENT-5B', admission_no: 'ATT-5B', roll_no: '02',
      full_name: 'Student Five B', father_name: 'Parent B', gender: 'Female',
      class_name: 'Class 5', section: 'B', academic_status: 'Active',
    },
    {
      record_id: 'ATTENDANCE-STUDENT-6A', admission_no: 'ATT-6A', roll_no: '03',
      full_name: 'Student Six A', father_name: 'Parent C', gender: 'Male',
      class_name: 'Class 6', section: 'A', academic_status: 'Active',
    },
  ]);

  await AttendanceModel.create([
    {
      record_id: 'ATT-RECORD-5A', student_id: 'ATTENDANCE-STUDENT-5A',
      student_name: 'Student Five A', class_name: 'Class 5', section: 'A',
      date: '2026-11-20', status: 'Present', marked_by: 'Attendance Teacher',
    },
    {
      record_id: 'ATT-RECORD-5B', student_id: 'ATTENDANCE-STUDENT-5B',
      student_name: 'Student Five B', class_name: 'Class 5', section: 'B',
      date: '2026-11-20', status: 'Absent', marked_by: 'Other Teacher',
    },
    {
      record_id: 'ATT-RECORD-6A', student_id: 'ATTENDANCE-STUDENT-6A',
      student_name: 'Student Six A', class_name: 'Class 6', section: 'A',
      date: '2026-11-20', status: 'Late', marked_by: 'Other Teacher',
    },
  ]);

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

test('real MongoDB: teacher attendance reads are limited to assigned class and section', async () => {
  const teacher = token('ATTENDANCE-TEACHER-USER');

  const sharedList = await call('/attendance?date=2026-11-20', teacher);
  assert.equal(sharedList.status, 200);
  assert.deepEqual(
    sharedList.body.map((row: any) => row.student_id),
    ['ATTENDANCE-STUDENT-5A'],
    'Shared attendance must not expose another section or a stale profile class.',
  );

  const assignedDetail = await call('/attendance/student/ATTENDANCE-STUDENT-5A', teacher);
  assert.equal(assignedDetail.status, 200);
  assert.equal(assignedDetail.body.records.length, 1);

  const otherSectionDetail = await call('/attendance/student/ATTENDANCE-STUDENT-5B', teacher);
  assert.equal(otherSectionDetail.status, 403);

  const otherClassDetail = await call('/attendance/student/ATTENDANCE-STUDENT-6A', teacher);
  assert.equal(otherClassDetail.status, 403);

  const teacherList = await call('/teacher/attendance?class_name=Class%205&section=A', teacher);
  assert.equal(teacherList.status, 200);
  assert.deepEqual(
    teacherList.body.records.map((row: any) => row.student_id),
    ['ATTENDANCE-STUDENT-5A'],
  );
});


test('real MongoDB: same-name teachers see only ID-owned timetable rows and ambiguous legacy rows stay hidden', async () => {
  const firstTeacher = token('ATTENDANCE-TEACHER-USER');
  const secondTeacher = token('ATTENDANCE-TEACHER-USER-2');

  const firstSchedule = await call('/teacher/timetable', firstTeacher);
  assert.equal(firstSchedule.status, 200);
  assert.deepEqual(
    firstSchedule.body.timetable.map((row: any) => row.id),
    ['ATT-TT-TEACHER-1'],
    'First same-name teacher must see only their ID-owned timetable row; ambiguous legacy rows must stay hidden.',
  );

  const secondSchedule = await call('/teacher/timetable', secondTeacher);
  assert.equal(secondSchedule.status, 200);
  assert.deepEqual(
    secondSchedule.body.timetable.map((row: any) => row.id),
    ['ATT-TT-TEACHER-2'],
    'Second same-name teacher must not see the first teacher or ambiguous legacy timetable rows.',
  );
});
