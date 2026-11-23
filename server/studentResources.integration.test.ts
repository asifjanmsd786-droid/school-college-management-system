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
import { LibraryBookModel, LibraryLoanModel } from './models/Library.ts';
import { TransportVehicleModel, TransportRouteModel, TransportAssignmentModel } from './models/Transport.ts';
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
  return { status: response.status, body };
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
  await Promise.all([
    UserModel.init(), StudentModel.init(), TeacherModel.init(), TeacherAssignmentModel.init(), AttendanceModel.init(),
    LibraryBookModel.init(), LibraryLoanModel.init(), TransportVehicleModel.init(), TransportRouteModel.init(),
    TransportAssignmentModel.init(), AuditLogModel.init(),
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
      await mongoose.disconnect();
  }
});

test('real MongoDB: library stock and loans, transport capacity and ownership, teacher QR attendance scope', async () => {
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
  await TeacherModel.create({
    record_id: 'RESOURCE-TEACHER', user_id: teacher.record_id, name: 'Resource Teacher',
    subject: 'Math', classes: ['Class 5'], status: 'Active',
  });
  await TeacherAssignmentModel.create({
    teacher_id: 'RESOURCE-TEACHER', teacher_name: 'Resource Teacher', class_name: 'Class 5',
    section: 'A', subject: 'Math', academic_session: '2026-2027', assigned_date: '2026-11-01',
  });
  await StudentModel.create([
    { record_id: 'RESOURCE-STUDENT-A', user_id: studentUser.record_id, parent_user_id: parent.record_id, admission_no: 'RESOURCE-ADM-A', roll_no: 'R-01', full_name: 'Resource Student A', father_name: 'Resource Parent', gender: 'Male', class_name: 'Class 5', section: 'A', academic_status: 'Active' },
    { record_id: 'RESOURCE-STUDENT-B', admission_no: 'RESOURCE-ADM-B', roll_no: 'R-02', full_name: 'Resource Student B', father_name: 'Other Parent', gender: 'Female', class_name: 'Class 5', section: 'A', academic_status: 'Active' },
    { record_id: 'RESOURCE-STUDENT-C', admission_no: 'RESOURCE-ADM-C', roll_no: 'R-03', full_name: 'Resource Student C', father_name: 'Other Parent', gender: 'Male', class_name: 'Class 5', section: 'A', academic_status: 'Active' },
  ]);

  const adminToken = token({ id: admin.record_id!, email: admin.email, role: 'admin', name: admin.name });
  const teacherToken = token({ id: teacher.record_id!, email: teacher.email, role: 'teacher', name: teacher.name, linked_id: 'RESOURCE-TEACHER' });
  const studentToken = token({ id: studentUser.record_id!, email: studentUser.email, role: 'student', name: studentUser.name, linked_id: 'RESOURCE-STUDENT-A' });
  const parentToken = token({ id: parent.record_id!, email: parent.email, role: 'parent', name: parent.name, linked_student_ids: ['RESOURCE-STUDENT-A'] });
  const today = new Date().toISOString().slice(0, 10);
  const dueDate = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);

  const teacherLibraryDenied = await request('/library/books', teacherToken);
  assert.equal(teacherLibraryDenied.status, 403);
  const originalAuditCreate = (AuditLogModel as any).create;
  (AuditLogModel as any).create = async () => { throw new Error('simulated library audit failure'); };
  try {
    const failedCreate = await request('/library/books', adminToken, {
      method: 'POST', body: { title: 'Must Roll Back', author: 'Test Author', category: 'General', total_copies: 1 },
    });
    assert.equal(failedCreate.status, 500);
  } finally {
    (AuditLogModel as any).create = originalAuditCreate;
  }
  assert.equal(await LibraryBookModel.countDocuments({ title: 'Must Roll Back' }), 0, 'Book creation must roll back when its audit write fails.');

  const createdBook = await request('/library/books', adminToken, {
    method: 'POST', body: { title: 'Integration Reader', author: 'Test Author', category: 'General', total_copies: 1 },
  });
  assert.equal(createdBook.status, 201, JSON.stringify(createdBook.body));
  const bookId = createdBook.body.book_id;
  assert.equal(createdBook.body.available_copies, 1);

  const originalLoanCreate = (LibraryLoanModel as any).create;
  (LibraryLoanModel as any).create = async () => { throw new Error('simulated library loan insert failure'); };
  try {
    const failedLoan = await request('/library/loans', adminToken, {
      method: 'POST', body: { book_id: bookId, student_id: 'RESOURCE-STUDENT-A', due_date: dueDate },
    });
    assert.equal(failedLoan.status, 500);
  } finally {
    (LibraryLoanModel as any).create = originalLoanCreate;
  }
  let book = await LibraryBookModel.findOne({ book_id: bookId }).lean();
  assert.equal(book?.available_copies, 1, 'Failed loan insert must roll back the reserved copy.');
  assert.equal(await LibraryLoanModel.countDocuments({ book_id: bookId }), 0);

  (AuditLogModel as any).create = async () => { throw new Error('simulated library issue audit failure'); };
  try {
    const failedAuditIssue = await request('/library/loans', adminToken, {
      method: 'POST', body: { book_id: bookId, student_id: 'RESOURCE-STUDENT-A', due_date: dueDate },
    });
    assert.equal(failedAuditIssue.status, 500);
  } finally {
    (AuditLogModel as any).create = originalAuditCreate;
  }
  book = await LibraryBookModel.findOne({ book_id: bookId }).lean();
  assert.equal(book?.available_copies, 1, 'Failed issue audit must roll back stock reservation.');
  assert.equal(await LibraryLoanModel.countDocuments({ book_id: bookId }), 0, 'Failed issue audit must roll back loan creation.');

  const issued = await request('/library/loans', adminToken, {
    method: 'POST', body: { book_id: bookId, student_id: 'RESOURCE-STUDENT-A', due_date: dueDate },
  });
  assert.equal(issued.status, 201, JSON.stringify(issued.body));
  const duplicateIssue = await request('/library/loans', adminToken, {
    method: 'POST', body: { book_id: bookId, student_id: 'RESOURCE-STUDENT-A', due_date: dueDate },
  });
  assert.equal(duplicateIssue.status, 409);
  book = await LibraryBookModel.findOne({ book_id: bookId }).lean();
  assert.equal(book?.available_copies, 0);

  (AuditLogModel as any).create = async () => { throw new Error('simulated library return audit failure'); };
  try {
    const failedReturnAudit = await request('/library/loans/' + issued.body.loan_id + '/return', adminToken, { method: 'POST' });
    assert.equal(failedReturnAudit.status, 500);
  } finally {
    (AuditLogModel as any).create = originalAuditCreate;
  }
  book = await LibraryBookModel.findOne({ book_id: bookId }).lean();
  assert.equal(book?.available_copies, 0, 'Failed return audit must roll back the stock increment.');
  const stillIssued = await LibraryLoanModel.findOne({ loan_id: issued.body.loan_id }).lean();
  assert.equal(stillIssued?.status, 'Issued', 'Failed return audit must roll back the loan status.');

  const returned = await request('/library/loans/' + issued.body.loan_id + '/return', adminToken, { method: 'POST' });
  assert.equal(returned.status, 200, JSON.stringify(returned.body));
  book = await LibraryBookModel.findOne({ book_id: bookId }).lean();
  assert.equal(book?.available_copies, 1);

  const raceBook = await request('/library/books', adminToken, {
    method: 'POST', body: { title: 'Concurrent Update Reader', author: 'Test Author', category: 'General', total_copies: 2 },
  });
  assert.equal(raceBook.status, 201);
  const concurrentIssueAndEdit = await Promise.all([
    request('/library/loans', adminToken, { method: 'POST', body: { book_id: raceBook.body.book_id, student_id: 'RESOURCE-STUDENT-B', due_date: dueDate } }),
    request('/library/books/' + raceBook.body.book_id, adminToken, { method: 'PATCH', body: { total_copies: 3 } }),
  ]);
  assert.deepEqual(concurrentIssueAndEdit.map(result => result.status).sort(), [200, 201], JSON.stringify(concurrentIssueAndEdit));
  const raceBookAfter = await LibraryBookModel.findOne({ book_id: raceBook.body.book_id }).lean();
  assert.equal(raceBookAfter?.total_copies, 3);
  assert.equal(raceBookAfter?.available_copies, 2, 'Concurrent catalogue edit must not overwrite an issued copy.');
  assert.equal(await LibraryLoanModel.countDocuments({ book_id: raceBook.body.book_id, status: 'Issued' }), 1);

  const vehicle = await request('/transport/vehicles', adminToken, {
    method: 'POST', body: { registration_no: 'RESOURCE-001', vehicle_type: 'Coaster', capacity: 1, driver_name: 'Test Driver' },
  });
  assert.equal(vehicle.status, 201, JSON.stringify(vehicle.body));
  const route = await request('/transport/routes', adminToken, {
    method: 'POST', body: { name: 'Resource Route', area: 'Paharpur', vehicle_id: vehicle.body.vehicle_id, monthly_fee: 1000, pickup_points: ['Main Stop'] },
  });
  assert.equal(route.status, 201, JSON.stringify(route.body));

  const assignmentAttempts = await Promise.all([
    request('/transport/assignments', adminToken, { method: 'POST', body: { student_id: 'RESOURCE-STUDENT-A', route_id: route.body.route_id, pickup_point: 'Main Stop' } }),
    request('/transport/assignments', adminToken, { method: 'POST', body: { student_id: 'RESOURCE-STUDENT-B', route_id: route.body.route_id, pickup_point: 'Main Stop' } }),
  ]);
  assert.deepEqual(assignmentAttempts.map(result => result.status).sort(), [201, 409]);
  assert.equal(await TransportAssignmentModel.countDocuments({ route_id: route.body.route_id, status: 'Active' }), 1);

  const activeAssignment = assignmentAttempts.find(result => result.status === 201)!;
  const cancelled = await request('/transport/assignments/' + activeAssignment.body.assignment_id + '/cancel', adminToken, { method: 'POST' });
  assert.equal(cancelled.status, 200);
  const remainingStudentId = activeAssignment.body.student_id === 'RESOURCE-STUDENT-A' ? 'RESOURCE-STUDENT-B' : 'RESOURCE-STUDENT-A';
  const afterCancel = await request('/transport/assignments', adminToken, {
    method: 'POST', body: { student_id: remainingStudentId, route_id: route.body.route_id, pickup_point: 'Main Stop' },
  });
  assert.equal(afterCancel.status, 201, JSON.stringify(afterCancel.body));

  // A vehicle's capacity is shared by every active route using that vehicle.
  const secondRoute = await request('/transport/routes', adminToken, {
    method: 'POST', body: { name: 'Second Resource Route', area: 'Paharpur East', vehicle_id: vehicle.body.vehicle_id, monthly_fee: 1000, pickup_points: ['East Stop'] },
  });
  assert.equal(secondRoute.status, 201, JSON.stringify(secondRoute.body));
  const crossRouteOverCapacity = await request('/transport/assignments', adminToken, {
    method: 'POST', body: { student_id: 'RESOURCE-STUDENT-C', route_id: secondRoute.body.route_id, pickup_point: 'East Stop' },
  });
  assert.equal(crossRouteOverCapacity.status, 409, 'A second route must not exceed the shared vehicle capacity.');
  assert.equal(await TransportAssignmentModel.countDocuments({ status: 'Active', route_id: { $in: [route.body.route_id, secondRoute.body.route_id] } }), 1);

  // Concurrent reservations on two different routes must serialize on the same vehicle.
  const concurrentVehicle = await request('/transport/vehicles', adminToken, {
    method: 'POST', body: { registration_no: 'RESOURCE-003', vehicle_type: 'Van', capacity: 1, driver_name: 'Concurrency Driver' },
  });
  assert.equal(concurrentVehicle.status, 201);
  const concurrentRouteOne = await request('/transport/routes', adminToken, {
    method: 'POST', body: { name: 'Concurrent Route One', area: 'North', vehicle_id: concurrentVehicle.body.vehicle_id, monthly_fee: 800, pickup_points: ['North Stop'] },
  });
  const concurrentRouteTwo = await request('/transport/routes', adminToken, {
    method: 'POST', body: { name: 'Concurrent Route Two', area: 'South', vehicle_id: concurrentVehicle.body.vehicle_id, monthly_fee: 800, pickup_points: ['South Stop'] },
  });
  assert.equal(concurrentRouteOne.status, 201);
  assert.equal(concurrentRouteTwo.status, 201);
  const crossRouteRace = await Promise.all([
    request('/transport/assignments', adminToken, { method: 'POST', body: { student_id: activeAssignment.body.student_id, route_id: concurrentRouteOne.body.route_id, pickup_point: 'North Stop' } }),
    request('/transport/assignments', adminToken, { method: 'POST', body: { student_id: 'RESOURCE-STUDENT-C', route_id: concurrentRouteTwo.body.route_id, pickup_point: 'South Stop' } }),
  ]);
  assert.deepEqual(crossRouteRace.map(result => result.status).sort(), [201, 409], JSON.stringify(crossRouteRace));
  assert.equal(await TransportAssignmentModel.countDocuments({ status: 'Active', route_id: { $in: [concurrentRouteOne.body.route_id, concurrentRouteTwo.body.route_id] } }), 1);

  // Assignment, route counter and audit record must roll back together.
  const spareVehicle = await request('/transport/vehicles', adminToken, {
    method: 'POST', body: { registration_no: 'RESOURCE-002', vehicle_type: 'Van', capacity: 2, driver_name: 'Second Driver' },
  });
  assert.equal(spareVehicle.status, 201);
  const spareRoute = await request('/transport/routes', adminToken, {
    method: 'POST', body: { name: 'Audit Failure Route', area: 'Paharpur West', vehicle_id: spareVehicle.body.vehicle_id, monthly_fee: 900, pickup_points: ['West Stop'] },
  });
  assert.equal(spareRoute.status, 201);
  (AuditLogModel as any).create = async () => { throw new Error('simulated transport audit failure'); };
  try {
    const failedTransportAudit = await request('/transport/assignments', adminToken, {
      method: 'POST', body: { student_id: 'RESOURCE-STUDENT-C', route_id: spareRoute.body.route_id, pickup_point: 'West Stop' },
    });
    assert.equal(failedTransportAudit.status, 500);
  } finally {
    (AuditLogModel as any).create = originalAuditCreate;
  }
  assert.equal(await TransportAssignmentModel.countDocuments({ route_id: spareRoute.body.route_id, status: 'Active' }), 0, 'Failed transport audit must roll back the assignment.');
  const spareRouteAfterFailure = await TransportRouteModel.findOne({ route_id: spareRoute.body.route_id }).lean();
  assert.equal(spareRouteAfterFailure?.active_assignments_count, 0, 'Failed transport audit must roll back the route counter.');

  const studentResources = await request('/student/resources', studentToken);
  assert.equal(studentResources.status, 200);
  assert.equal(studentResources.body.students.length, 1);
  assert.equal(studentResources.body.students[0].id, 'RESOURCE-STUDENT-A');
  assert.ok(studentResources.body.loans.every((row: any) => row.loan_id === issued.body.loan_id));
  const parentResources = await request('/student/resources', parentToken);
  assert.equal(parentResources.status, 200);
  assert.deepEqual(parentResources.body.students.map((row: any) => row.id), ['RESOURCE-STUDENT-A']);

  const qrCheckin = await request('/teacher/attendance/qr-checkin', teacherToken, {
    method: 'POST', body: { qr_value: 'SHW-STUDENT:RESOURCE-ADM-A', date: today, class_name: 'Class 5', section: 'A' },
  });
  assert.equal(qrCheckin.status, 201, JSON.stringify(qrCheckin.body));
  const duplicateQr = await request('/teacher/attendance/qr-checkin', teacherToken, {
    method: 'POST', body: { qr_value: 'SHW-STUDENT:RESOURCE-ADM-A', date: today, class_name: 'Class 5', section: 'A' },
  });
  assert.equal(duplicateQr.status, 409);
  const wrongClass = await request('/teacher/attendance/qr-checkin', teacherToken, {
    method: 'POST', body: { qr_value: 'SHW-STUDENT:RESOURCE-ADM-A', date: today, class_name: 'Class 9', section: 'A' },
  });
  assert.equal(wrongClass.status, 403);

  const audits = await AuditLogModel.find({}).lean();
  assert.ok(audits.some(row => row.action === 'LIBRARY_BOOK_CREATED'));
  assert.ok(audits.some(row => row.action === 'LIBRARY_BOOK_ISSUED'));
  assert.ok(audits.some(row => row.action === 'LIBRARY_BOOK_RETURNED'));
  assert.ok(audits.some(row => row.action === 'TRANSPORT_STUDENT_ASSIGNED'));
  assert.ok(audits.some(row => row.action === 'TRANSPORT_ASSIGNMENT_CANCELLED'));
  assert.ok(audits.some(row => row.action === 'QR Attendance Check-in'));
});
