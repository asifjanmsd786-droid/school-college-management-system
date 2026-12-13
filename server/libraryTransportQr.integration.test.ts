import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import type { Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { router } from './routes.ts';
import { getArrivalAttendanceStatus } from './attendanceAbsencePolicy.ts';
import { runAttendanceAbsenceSweep } from './services/attendanceAbsenceScheduler.ts';
import { ParentModel } from './models/Parent.ts';
import { NotificationModel } from './models/Notification.ts';
import { generateToken } from './auth.ts';
import { UserModel } from './models/User.ts';
import { StudentModel } from './models/Student.ts';
import { TeacherModel } from './models/Teacher.ts';
import { TeacherAssignmentModel } from './models/TeacherAssignment.ts';
import { AttendanceModel } from './models/Attendance.ts';
import { AuditLogModel } from './models/AuditLog.ts';
import { LibraryBookModel, LibraryLoanModel } from './models/Library.ts';
import { TransportAssignmentModel, TransportRouteModel, TransportVehicleModel } from './models/Transport.ts';
import { QrAttendanceTokenModel } from './models/QrAttendanceToken.ts';

const BASE_DATABASE = 'school_management_integration_test';
const TEST_DATABASE = `school_test_${randomUUID().replace(/-/g, '')}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: Server | undefined;
let baseUrl = '';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function schoolToday(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  const values = new Map(parts.map(part => [part.type, part.value]));
  return `${values.get('year')}-${values.get('month')}-${values.get('day')}`;
}

function futureDate(days: number): string {
  const today = schoolToday().split('-').map(Number);
  const date = new Date(Date.UTC(today[0], today[1] - 1, today[2] + days));
  return date.toISOString().slice(0, 10);
}

async function callApi(path: string, token: string, method = 'GET', body?: unknown) {
  const response = await fetch(baseUrl + path, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const payload: unknown = await response.json();
  return { status: response.status, body: payload };
}

const adminToken = generateToken({
  id: 'usr_library_transport_admin',
  email: 'library-transport-admin@example.test',
  role: 'admin',
  name: 'Integration Admin',
});
const studentToken = generateToken({
  id: 'usr_library_transport_student',
  email: 'library-transport-student@example.test',
  role: 'student',
  name: 'Integration Student',
  linked_id: 'std_library_transport_001',
});
const teacherToken = generateToken({
  id: 'usr_library_transport_teacher',
  email: 'library-transport-teacher@example.test',
  role: 'teacher',
  name: 'Integration Teacher',
  linked_id: 'tch_library_transport_001',
});

before(async () => {
  if (!mongoUri) throw new Error('MONGODB_TEST_URI is required for Library, Transport and QR integration tests.');
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    throw new Error('A dedicated 32+ character test JWT_SECRET is required.');
  }
  const parsed = new URL(mongoUri);
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || parsed.pathname.replace(/^\//, '') !== BASE_DATABASE) {
    throw new Error('These integration tests may only use localhost and the isolated integration-test database.');
  }
  parsed.pathname = `/${TEST_DATABASE}`;
  await mongoose.connect(parsed.toString());
  if (!mongoose.connection.db) throw new Error('Test database connection is unavailable.');

  await Promise.all([
    UserModel.init(),
    StudentModel.init(),
    TeacherModel.init(),
    TeacherAssignmentModel.init(),
    AttendanceModel.init(),
    ParentModel.init(),
    NotificationModel.init(),
    AuditLogModel.init(),
    LibraryBookModel.init(),
    LibraryLoanModel.init(),
    TransportVehicleModel.init(),
    TransportRouteModel.init(),
    TransportAssignmentModel.init(),
    QrAttendanceTokenModel.init(),
  ]);

  await UserModel.create([
    { record_id: 'usr_library_transport_admin', email: 'library-transport-admin@example.test', password_hash: 'test-hash', name: 'Integration Admin', role: 'admin', status: 'active' },
    { record_id: 'usr_library_transport_student', email: 'library-transport-student@example.test', password_hash: 'test-hash', name: 'Integration Student', role: 'student', linked_id: 'std_library_transport_001', status: 'active' },
    { record_id: 'usr_library_transport_teacher', email: 'library-transport-teacher@example.test', password_hash: 'test-hash', name: 'Integration Teacher', role: 'teacher', linked_id: 'tch_library_transport_001', status: 'active' },
  ]);
  await StudentModel.create({
    record_id: 'std_library_transport_001',
    user_id: 'usr_library_transport_student',
    admission_no: 'ADM-LIB-TR-001',
    roll_no: '801',
    full_name: 'Integration Student',
    father_name: 'Integration Parent',
    gender: 'Male',
    class_name: 'Class 8',
    section: 'A',
    academic_status: 'Active',
  });
  await TeacherModel.create({
    record_id: 'tch_library_transport_001',
    user_id: 'usr_library_transport_teacher',
    name: 'Integration Teacher',
    subject: 'Mathematics',
    classes: ['Class 8'],
    contact_no: '03000000000',
    joining_date: schoolToday(),
    experience: '5 years',
    status: 'Active',
    bio: '',
  });
  await TeacherAssignmentModel.create({
    record_id: 'tas_library_transport_001',
    teacher_id: 'tch_library_transport_001',
    teacher_name: 'Integration Teacher',
    class_name: 'Class 8',
    section: 'A',
    subject: 'Mathematics',
    academic_session: '2026-2027',
    assigned_date: schoolToday(),
  });

  const app = express();
  app.use(express.json());
  app.use('/api', router);
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    if (!server) return reject(new Error('Test HTTP server did not start.'));
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test HTTP server address is unavailable.');
  baseUrl = `http://127.0.0.1:${address.port}/api`;
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve, reject) => {
      server?.close(error => error ? reject(error) : resolve());
    });
    server = undefined;
  }
  await mongoose.disconnect();
});

test('real MongoDB: Library issue and return commit stock, loan and audit atomically', async () => {
  const bookResponse = await callApi('/library/books', adminToken, 'POST', {
    title: 'Integration Library Book',
    author: 'Integration Author',
    category: 'Science',
    total_copies: 1,
  });
  assert.equal(bookResponse.status, 201);
  assert.ok(isRecord(bookResponse.body));
  const bookId = String(bookResponse.body.book_id);

  const issued = await callApi('/library/loans', adminToken, 'POST', {
    book_id: bookId,
    student_id: 'std_library_transport_001',
    due_date: futureDate(14),
  });
  assert.equal(issued.status, 201);
  assert.ok(isRecord(issued.body));
  const loanId = String(issued.body.loan_id);

  const duplicate = await callApi('/library/loans', adminToken, 'POST', {
    book_id: bookId,
    student_id: 'std_library_transport_001',
    due_date: futureDate(14),
  });
  assert.equal(duplicate.status, 409);

  const internalId = (await StudentModel.findOne({ record_id: 'std_library_transport_001' }).lean())?._id.toString();
  assert.ok(internalId);
  const internalIdRejected = await callApi('/library/loans', adminToken, 'POST', {
    book_id: bookId,
    student_id: internalId,
    due_date: futureDate(14),
  });
  assert.equal(internalIdRejected.status, 404);

  const returned = await callApi(`/library/loans/${encodeURIComponent(loanId)}/return`, adminToken, 'POST');
  assert.equal(returned.status, 200);
  const duplicateReturn = await callApi(`/library/loans/${encodeURIComponent(loanId)}/return`, adminToken, 'POST');
  assert.equal(duplicateReturn.status, 404);

  const book = await LibraryBookModel.findOne({ book_id: bookId }).lean();
  assert.equal(book?.available_copies, 1);
  const loan = await LibraryLoanModel.findOne({ loan_id: loanId }).lean();
  assert.equal(loan?.status, 'Returned');
  const auditCount = await AuditLogModel.countDocuments({ target_id: loanId });
  assert.equal(auditCount, 2);
});

test('real MongoDB: Transport enforces one active student assignment and route capacity', async () => {
  const vehicleResponse = await callApi('/transport/vehicles', adminToken, 'POST', {
    registration_no: 'INT-TR-001',
    vehicle_type: 'School Bus',
    capacity: 1,
    driver_name: 'Integration Driver',
    driver_phone: '03000000001',
  });
  assert.equal(vehicleResponse.status, 201);
  assert.ok(isRecord(vehicleResponse.body));
  const vehicleId = String(vehicleResponse.body.vehicle_id);

  const routeResponse = await callApi('/transport/routes', adminToken, 'POST', {
    name: 'Integration Route',
    area: 'Paharpur',
    vehicle_id: vehicleId,
    pickup_points: ['Main Stop'],
    monthly_fee: 1000,
  });
  assert.equal(routeResponse.status, 201);
  assert.ok(isRecord(routeResponse.body));
  const routeId = String(routeResponse.body.route_id);

  const assigned = await callApi('/transport/assignments', adminToken, 'POST', {
    student_id: 'std_library_transport_001',
    route_id: routeId,
    pickup_point: 'Main Stop',
  });
  assert.equal(assigned.status, 201);
  assert.ok(isRecord(assigned.body));
  const assignmentId = String(assigned.body.assignment_id);

  const duplicate = await callApi('/transport/assignments', adminToken, 'POST', {
    student_id: 'std_library_transport_001',
    route_id: routeId,
    pickup_point: 'Main Stop',
  });
  assert.equal(duplicate.status, 409);

  const assignment = await TransportAssignmentModel.findOne({ assignment_id: assignmentId }).lean();
  assert.equal(assignment?.student_id, 'std_library_transport_001');
  const route = await TransportRouteModel.findOne({ route_id: routeId }).lean();
  assert.equal(route?.active_assignments_count, 1);

  const secondVehicleResponse = await callApi('/transport/vehicles', adminToken, 'POST', {
    registration_no: 'INT-TR-002',
    vehicle_type: 'School Van',
    capacity: 2,
    driver_name: 'Second Integration Driver',
    driver_phone: '03000000002',
  });
  assert.equal(secondVehicleResponse.status, 201);
  assert.ok(isRecord(secondVehicleResponse.body));
  const secondVehicleId = String(secondVehicleResponse.body.vehicle_id);

  const routeEditWhileAssigned = await callApi(`/transport/routes/${encodeURIComponent(routeId)}`, adminToken, 'PATCH', {
    name: 'Integration Route Updated',
    monthly_fee: 1200,
    pickup_points: ['Main Stop', 'Second Stop'],
  });
  assert.equal(routeEditWhileAssigned.status, 200);

  const removeUsedPickupPoint = await callApi(`/transport/routes/${encodeURIComponent(routeId)}`, adminToken, 'PATCH', {
    pickup_points: ['Second Stop'],
  });
  assert.equal(removeUsedPickupPoint.status, 409);

  const vehicleEdit = await callApi(`/transport/vehicles/${encodeURIComponent(vehicleId)}`, adminToken, 'PATCH', {
    capacity: 2,
    driver_name: 'Updated Integration Driver',
  });
  assert.equal(vehicleEdit.status, 200);

  const routeMoveWhileAssigned = await callApi(`/transport/routes/${encodeURIComponent(routeId)}`, adminToken, 'PATCH', {
    vehicle_id: secondVehicleId,
  });
  assert.equal(routeMoveWhileAssigned.status, 409);

  const routeDeactivateWhileAssigned = await callApi(`/transport/routes/${encodeURIComponent(routeId)}`, adminToken, 'DELETE');
  assert.equal(routeDeactivateWhileAssigned.status, 409);
  const vehicleDeactivateWhileRouteActive = await callApi(`/transport/vehicles/${encodeURIComponent(vehicleId)}`, adminToken, 'DELETE');
  assert.equal(vehicleDeactivateWhileRouteActive.status, 409);

  const cancelled = await callApi(`/transport/assignments/${encodeURIComponent(assignmentId)}/cancel`, adminToken, 'POST');
  assert.equal(cancelled.status, 200);
  const updatedRoute = await TransportRouteModel.findOne({ route_id: routeId }).lean();
  assert.equal(updatedRoute?.active_assignments_count, 0);

  const routeMoved = await callApi(`/transport/routes/${encodeURIComponent(routeId)}`, adminToken, 'PATCH', {
    vehicle_id: secondVehicleId,
    name: 'Integration Route Final',
    monthly_fee: 1500,
  });
  assert.equal(routeMoved.status, 200);
  assert.ok(isRecord(routeMoved.body));
  assert.equal(routeMoved.body.vehicle_id, secondVehicleId);

  const oldVehicleUpdated = await callApi(`/transport/vehicles/${encodeURIComponent(vehicleId)}`, adminToken, 'PATCH', {
    registration_no: 'INT-TR-001-UPDATED',
  });
  assert.equal(oldVehicleUpdated.status, 200);

  const oldVehicleDeactivated = await callApi(`/transport/vehicles/${encodeURIComponent(vehicleId)}`, adminToken, 'DELETE');
  assert.equal(oldVehicleDeactivated.status, 200);

  const routeDeactivated = await callApi(`/transport/routes/${encodeURIComponent(routeId)}`, adminToken, 'DELETE');
  assert.equal(routeDeactivated.status, 200);
  const newVehicleDeactivated = await callApi(`/transport/vehicles/${encodeURIComponent(secondVehicleId)}`, adminToken, 'DELETE');
  assert.equal(newVehicleDeactivated.status, 200);
});


test('real MongoDB: absence alert stays pending until a parent account is linked, then sends exactly once', async () => {
  const cutoff = new Date('2026-12-14T04:00:00.000Z');
  const date = '2026-12-14';

  const firstSweep = await runAttendanceAbsenceSweep(cutoff);
  assert.equal(firstSweep.completed, false);
  assert.equal(firstSweep.reason, 'parent_not_linked');
  assert.equal(firstSweep.processedCount, 0);

  const absentRecord = await AttendanceModel.findOne({
    student_id: 'std_library_transport_001',
    date,
  }).lean();
  assert.equal(absentRecord?.status, 'Absent');
  assert.equal(absentRecord?.absence_notified_at, undefined);
  assert.equal(await NotificationModel.countDocuments({ user_id: 'usr_library_transport_parent' }), 0);

  await ParentModel.create({
    record_id: 'par_library_transport_001',
    user_id: 'usr_library_transport_parent',
    name: 'Integration Parent',
    phone: '03000000003',
    email: 'integration-parent@example.test',
    linked_students: ['std_library_transport_001'],
  });

  const secondSweep = await runAttendanceAbsenceSweep(cutoff);
  assert.equal(secondSweep.completed, true);
  assert.equal(secondSweep.processedCount, 1);

  const notifiedRecord = await AttendanceModel.findOne({
    student_id: 'std_library_transport_001',
    date,
  }).lean();
  assert.ok(notifiedRecord?.absence_notified_at instanceof Date);
  assert.equal(await NotificationModel.countDocuments({ user_id: 'usr_library_transport_parent' }), 1);

  const retrySweep = await runAttendanceAbsenceSweep(cutoff);
  assert.equal(retrySweep.completed, true);
  assert.equal(retrySweep.processedCount, 0);
  assert.equal(await NotificationModel.countDocuments({ user_id: 'usr_library_transport_parent' }), 1);
});

test('real MongoDB: student live QR is one-time and attendance/audit are transactional', async () => {
  const tokenResponse = await callApi('/student/attendance/qr-token', studentToken, 'POST');
  assert.equal(tokenResponse.status, 201);
  assert.ok(isRecord(tokenResponse.body));
  const qrValue = String(tokenResponse.body.qr_value);
  assert.match(qrValue, /^SHW-ATTENDANCE:[A-Za-z0-9_-]{43}$/);

  const checkin = await callApi('/teacher/attendance/qr-checkin', teacherToken, 'POST', {
    qr_value: qrValue,
    date: schoolToday(),
  });
  assert.equal(checkin.status, 201);
  const attendance = await AttendanceModel.findOne({
    student_id: 'std_library_transport_001',
    date: schoolToday(),
  }).lean();
  assert.ok(attendance?.check_in_at instanceof Date);
  assert.equal(attendance?.status, getArrivalAttendanceStatus(attendance.check_in_at));
  assert.equal(attendance?.check_in_method, 'qr');

  const repeatedCheckin = await callApi('/teacher/attendance/qr-checkin', teacherToken, 'POST', {
    qr_value: qrValue,
    date: schoolToday(),
  });
  assert.equal(repeatedCheckin.status, 409);

  const tokenHash = await QrAttendanceTokenModel.findOne({ student_id: 'std_library_transport_001' }).lean();
  assert.equal(tokenHash?.is_used, true);
  const auditCount = await AuditLogModel.countDocuments({
    action: 'LIVE_QR_ATTENDANCE_CHECKIN',
    target_id: 'std_library_transport_001',
  });
  assert.equal(auditCount, 1);
});
