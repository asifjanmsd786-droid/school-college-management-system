import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import crypto from 'node:crypto';
import { router } from './routes.ts';
import { generateToken } from './auth.ts';
import { UserModel } from './models/User.ts';
import { StudentModel } from './models/Student.ts';
import { TeacherModel } from './models/Teacher.ts';
import { TeacherAssignmentModel } from './models/TeacherAssignment.ts';
import { AttendanceModel } from './models/Attendance.ts';
import { LibraryBookModel, LibraryLoanModel } from './models/Library.ts';
import { TransportVehicleModel, TransportRouteModel, TransportAssignmentModel } from './models/Transport.ts';
import { QrAttendanceTokenModel } from './models/QrAttendanceToken.ts';
import { AuditLogModel } from './models/AuditLog.ts';

const BASE_TEST_DATABASE_NAME = 'school_management_integration_test';
const TEST_DATABASE_NAME = `${BASE_TEST_DATABASE_NAME}_student_resources_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: any;
let baseUrl = '';

function token(user: { id: string; email: string; role: 'admin' | 'teacher' | 'student' | 'parent'; name: string; linked_id?: string; linked_student_ids?: string[] }) {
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
    throw new Error('Student resource tests may only use localhost and the isolated integration-test database.');
  }
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error('A dedicated test JWT_SECRET is required.');
  parsed.pathname = '/' + TEST_DATABASE_NAME;
  await mongoose.connect(parsed.toString());
  // Reset only this process-scoped disposable database before creating test indexes.
  await mongoose.connection.db!.dropDatabase();
  await Promise.all([
    UserModel.init(), StudentModel.init(), TeacherModel.init(), TeacherAssignmentModel.init(), AttendanceModel.init(),
    LibraryBookModel.init(), LibraryLoanModel.init(), TransportVehicleModel.init(), TransportRouteModel.init(),
    TransportAssignmentModel.init(), AuditLogModel.init(),
  ]);
  await Promise.all([
    LibraryBookModel.createIndexes(), LibraryLoanModel.createIndexes(),
    TransportVehicleModel.createIndexes(), TransportRouteModel.createIndexes(), TransportAssignmentModel.createIndexes(),
    QrAttendanceTokenModel.createIndexes(),
  ]);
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
      // Drop only this PID-scoped student-resources test database.
      await mongoose.connection.db!.dropDatabase();
      await mongoose.disconnect();
  }
});

test('real MongoDB: library stock and loans, transport capacity and ownership, teacher QR attendance scope', async () => {
  assert.equal(LibraryBookModel.schema.options.autoIndex, false, 'Library book indexes must be installed only through the documented operator rollout.');
  assert.equal(LibraryLoanModel.schema.options.autoIndex, false, 'Library loan indexes must be installed only through the documented operator rollout.');
  assert.equal(TransportVehicleModel.schema.options.autoIndex, false, 'Transport indexes must not be built automatically.');
  assert.equal(TransportRouteModel.schema.options.autoIndex, false, 'Transport route indexes must be installed through the documented operator rollout.');
  assert.equal(TransportAssignmentModel.schema.options.autoIndex, false, 'Transport assignment indexes must be installed through the documented operator rollout.');
  assert.ok(
    TransportAssignmentModel.schema.indexes().some(([keys, options]) =>
      keys.student_id === 1 && keys.status === 1 && options.unique === true &&
      (options.partialFilterExpression as Record<string, unknown> | undefined)?.status === 'Active'
    ),
    'The schema must retain the partial unique index that prevents multiple active assignments per student.'
  );
  const admin = await UserModel.create({
    record_id: 'RESOURCE-ADMIN', email: 'resource-admin@example.test', password_hash: 'integration-only',
    name: 'Resource Admin', role: 'admin', status: 'active',
  });
  const teacher = await UserModel.create({
    record_id: 'RESOURCE-TEACHER-USER', email: 'resource-teacher@example.test', password_hash: 'integration-only',
    name: 'Resource Teacher', role: 'teacher', status: 'active', linked_id: 'RESOURCE-TEACHER',
  });
  const studentUser = await UserModel.create({
    record_id: 'RESOURCE-STUDENT-USER', email: 'resource-student@example.test', password_hash: 'integration-only',
    name: 'Resource Student', role: 'student', status: 'active', linked_id: 'RESOURCE-STUDENT-A',
  });
  const parent = await UserModel.create({
    record_id: 'RESOURCE-PARENT', email: 'resource-parent@example.test', password_hash: 'integration-only',
    name: 'Resource Parent', role: 'parent', status: 'active', linked_student_ids: ['RESOURCE-STUDENT-A'],
  });
  const parentB = await UserModel.create({
    record_id: 'RESOURCE-PARENT-B', email: 'resource-parent-b@example.test', password_hash: 'integration-only',
    name: 'Resource Parent B', role: 'parent', status: 'active', linked_student_ids: ['RESOURCE-STUDENT-B'],
  });
  const otherTeacherUser = await UserModel.create({
    record_id: 'RESOURCE-OTHER-TEACHER-USER', email: 'resource-other-teacher@example.test', password_hash: 'integration-only',
    name: 'Other Resource Teacher', role: 'teacher', status: 'active', linked_id: 'RESOURCE-OTHER-TEACHER',
  });
  await TeacherModel.create({
    record_id: 'RESOURCE-TEACHER', user_id: teacher.record_id, name: 'Resource Teacher',
    subject: 'Math', classes: ['Class 5'], status: 'Active',
  });
  await TeacherModel.create({
    record_id: 'RESOURCE-OTHER-TEACHER', user_id: otherTeacherUser.record_id, name: 'Other Resource Teacher',
    subject: 'Science', classes: ['Class 6'], status: 'Active',
  });
  await TeacherAssignmentModel.create({
    teacher_id: 'RESOURCE-TEACHER', teacher_name: 'Resource Teacher', class_name: 'Class 5',
    section: 'A', subject: 'Math', academic_session: '2026-2027', assigned_date: '2026-11-01',
  });
  await TeacherAssignmentModel.create({
    teacher_id: 'RESOURCE-OTHER-TEACHER', teacher_name: 'Other Resource Teacher', class_name: 'Class 6',
    section: 'A', subject: 'Science', academic_session: '2026-2027', assigned_date: '2026-11-01',
  });
  await StudentModel.create([
    { record_id: 'RESOURCE-STUDENT-A', user_id: studentUser.record_id, parent_user_id: parent.record_id, admission_no: 'RESOURCE-ADM-A', roll_no: 'R-01', full_name: 'Resource Student A', father_name: 'Resource Parent', gender: 'Male', class_name: 'Class 5', section: 'A', academic_status: 'Active' },
    { record_id: 'RESOURCE-STUDENT-B', parent_user_id: parentB.record_id, admission_no: 'RESOURCE-ADM-B', roll_no: 'R-02', full_name: 'Resource Student B', father_name: 'Other Parent', gender: 'Female', class_name: 'Class 6', section: 'A', academic_status: 'Active' },
    { record_id: 'RESOURCE-STUDENT-C', admission_no: 'RESOURCE-ADM-C', roll_no: 'R-03', full_name: 'Resource Student C', father_name: 'Other Parent', gender: 'Male', class_name: 'Class 5', section: 'A', academic_status: 'Active' },
    { record_id: 'RESOURCE-STUDENT-D', admission_no: 'RESOURCE-ADM-D', roll_no: 'R-04', full_name: 'Resource Student D', father_name: 'Other Parent', gender: 'Female', class_name: 'Class 5', section: 'A', academic_status: 'Active' },
    { record_id: 'RESOURCE-STUDENT-E', admission_no: 'RESOURCE-ADM-E', roll_no: 'R-05', full_name: 'Resource Student E', father_name: 'Other Parent', gender: 'Male', class_name: 'Class 5', section: 'A', academic_status: 'Active' },
    { record_id: 'RESOURCE-STUDENT-F', admission_no: 'RESOURCE-ADM-F', roll_no: 'R-06', full_name: 'Resource Student F', father_name: 'Other Parent', gender: 'Female', class_name: 'Class 5', section: 'A', academic_status: 'Active' },
    { record_id: 'RESOURCE-STUDENT-G', admission_no: 'RESOURCE-ADM-G', roll_no: 'R-07', full_name: 'Resource Student G', father_name: 'Other Parent', gender: 'Male', class_name: 'Class 5', section: 'A', academic_status: 'Active' },
  ]);

  const adminToken = token({ id: admin.record_id!, email: admin.email, role: 'admin', name: admin.name });
  const teacherToken = token({ id: teacher.record_id!, email: teacher.email, role: 'teacher', name: teacher.name, linked_id: 'RESOURCE-TEACHER' });
  const staleTeacherToken = token({ id: teacher.record_id!, email: teacher.email, role: 'teacher', name: teacher.name, linked_id: 'RESOURCE-OTHER-TEACHER' });
  const studentToken = token({ id: studentUser.record_id!, email: studentUser.email, role: 'student', name: studentUser.name, linked_id: 'RESOURCE-STUDENT-A' });
  const staleStudentToken = token({ id: studentUser.record_id!, email: studentUser.email, role: 'student', name: studentUser.name, linked_id: 'RESOURCE-STUDENT-B' });
  const parentToken = token({ id: parent.record_id!, email: parent.email, role: 'parent', name: parent.name, linked_student_ids: ['RESOURCE-STUDENT-A'] });
  const parentBToken = token({ id: parentB.record_id!, email: parentB.email, role: 'parent', name: parentB.name, linked_student_ids: ['RESOURCE-STUDENT-B'] });
  const today = new Date().toISOString().slice(0, 10);
  const dueDate = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);

  const invalidStudentId = await request('/transport/assignments', adminToken, {
    method: 'POST', body: { student_id: 'not-an-object-id', route_id: 'missing-route', pickup_point: 'Main Stop' },
  });
  assert.equal(invalidStudentId.status, 404, 'Malformed ObjectId-like student IDs must not trigger a cast error.');

  const teacherLibraryDenied = await request('/library/books', teacherToken);