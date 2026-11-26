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
  // Reset only this process-scoped disposable database before creating fixtures.
  await mongoose.connection.db!.dropDatabase();
  await Promise.all([
    UserModel.init(), StudentModel.init(), TeacherModel.init(), TeacherAssignmentModel.init(), AttendanceModel.init(),
    LibraryBookModel.init(), LibraryLoanModel.init(), TransportVehicleModel.init(), TransportRouteModel.init(),
    TransportAssignmentModel.init(), QrAttendanceTokenModel.init(), AuditLogModel.init(),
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
  const legacyStudentUser = await UserModel.create({
    record_id: 'RESOURCE-LEGACY-USER', email: 'resource-legacy@example.test', password_hash: 'integration-only',
    name: 'Legacy Resource Student', role: 'student', status: 'active', linked_id: 'RESOURCE-LEGACY-A',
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
    { record_id: 'RESOURCE-STUDENT-INACTIVE', user_id: studentUser.record_id, admission_no: 'RESOURCE-ADM-INACTIVE', roll_no: 'R-10', full_name: 'Inactive Duplicate Profile', father_name: 'Resource Parent', gender: 'Male', class_name: 'Class 10', section: 'B', academic_status: 'Inactive' },
    { record_id: 'RESOURCE-STUDENT-B', admission_no: 'RESOURCE-ADM-B', roll_no: 'R-02', full_name: 'Resource Student B', father_name: 'Other Parent', gender: 'Female', class_name: 'Class 5', section: 'A', academic_status: 'Active' },
    { record_id: 'RESOURCE-LEGACY-A', admission_no: 'RESOURCE-LEGACY-ADM-A', roll_no: 'R-08', full_name: 'Legacy Resource Student A', father_name: 'Legacy Parent', gender: 'Male', class_name: 'Class 8', section: 'A', academic_status: 'Active' },
    { record_id: 'RESOURCE-LEGACY-B', admission_no: 'RESOURCE-LEGACY-ADM-B', roll_no: 'R-09', full_name: 'Stale JWT Resource Student B', father_name: 'Legacy Parent', gender: 'Female', class_name: 'Class 9', section: 'B', academic_status: 'Active' },
  ]);

  const adminToken = token({ id: admin.record_id!, email: admin.email, role: 'admin', name: admin.name });
  const teacherToken = token({ id: teacher.record_id!, email: teacher.email, role: 'teacher', name: teacher.name, linked_id: 'RESOURCE-TEACHER' });
  const studentToken = token({ id: studentUser.record_id!, email: studentUser.email, role: 'student', name: studentUser.name, linked_id: 'RESOURCE-STUDENT-A' });
  const staleStudentToken = token({ id: studentUser.record_id!, email: studentUser.email, role: 'student', name: studentUser.name, linked_id: 'RESOURCE-STUDENT-B' });
  const staleLegacyStudentToken = token({ id: legacyStudentUser.record_id!, email: legacyStudentUser.email, role: 'student', name: legacyStudentUser.name, linked_id: 'RESOURCE-LEGACY-B' });
  const parentToken = token({ id: parent.record_id!, email: parent.email, role: 'parent', name: parent.name, linked_student_ids: ['RESOURCE-STUDENT-A'] });
  const today = new Date().toISOString().slice(0, 10);
  const dueDate = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);

  const teacherLibraryDenied = await request('/library/books', teacherToken);
  assert.equal(teacherLibraryDenied.status, 403);
  const libraryBooks=await request('/library/books',adminToken);
  assert.match(libraryBooks.cacheControl,/no-store/i);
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
  const transportOverview=await request('/transport/overview',adminToken);
  assert.match(transportOverview.cacheControl,/no-store/i);

  const route = await request('/transport/routes', adminToken, {
    method: 'POST', body: { name: 'Resource Route', area: 'Paharpur', vehicle_id: vehicle.body.vehicle_id, monthly_fee: 1000, pickup_points: ['Main Stop'] },
  });
  assert.equal(route.status, 201, JSON.stringify(route.body));

  const originalTransportAudit=(AuditLogModel as any).create;
  (AuditLogModel as any).create=async()=>{throw new Error('simulated transport assignment audit failure');};
  try{
    const failedAssignment=await request('/transport/assignments',adminToken,{method:'POST',body:{student_id:'RESOURCE-STUDENT-A',route_id:route.body.route_id,pickup_point:'Main Stop'}});
    assert.equal(failedAssignment.status,500);
  }finally{(AuditLogModel as any).create=originalTransportAudit;}
  const routeAfterAuditFailure=await TransportRouteModel.findOne({route_id:route.body.route_id}).lean();
  assert.equal(routeAfterAuditFailure?.active_assignments_count,0,'Failed audit must roll back reserved transport capacity.');
  assert.equal(await TransportAssignmentModel.countDocuments({route_id:route.body.route_id,status:'Active'}),0);
  const assignmentAttempts = await Promise.all([
    request('/transport/assignments', adminToken, { method: 'POST', body: { student_id: 'RESOURCE-STUDENT-A', route_id: route.body.route_id, pickup_point: 'Main Stop' } }),
    request('/transport/assignments', adminToken, { method: 'POST', body: { student_id: 'RESOURCE-STUDENT-B', route_id: route.body.route_id, pickup_point: 'Main Stop' } }),
  ]);
  assert.deepEqual(assignmentAttempts.map(result => result.status).sort(), [201, 409]);
  assert.equal(await TransportAssignmentModel.countDocuments({ route_id: route.body.route_id, status: 'Active' }), 1);

  const activeAssignment = assignmentAttempts.find(result => result.status === 201)!;
  (AuditLogModel as any).create=async()=>{throw new Error('simulated transport cancellation audit failure');};
  try{
    const failedCancel=await request('/transport/assignments/'+activeAssignment.body.assignment_id+'/cancel',adminToken,{method:'POST'});
    assert.equal(failedCancel.status,500);
  }finally{(AuditLogModel as any).create=originalTransportAudit;}
  const routeAfterCancelAuditFailure=await TransportRouteModel.findOne({route_id:route.body.route_id}).lean();
  assert.equal(routeAfterCancelAuditFailure?.active_assignments_count,1,'Failed cancellation audit must preserve the active seat reservation.');
  assert.equal(await TransportAssignmentModel.countDocuments({assignment_id:activeAssignment.body.assignment_id,status:'Active'}),1);
  const cancelled = await request('/transport/assignments/' + activeAssignment.body.assignment_id + '/cancel', adminToken, { method: 'POST' });
  assert.equal(cancelled.status, 200);
  const remainingStudentId = activeAssignment.body.student_id === 'RESOURCE-STUDENT-A' ? 'RESOURCE-STUDENT-B' : 'RESOURCE-STUDENT-A';
  const afterCancel = await request('/transport/assignments', adminToken, {
    method: 'POST', body: { student_id: remainingStudentId, route_id: route.body.route_id, pickup_point: 'Main Stop' },
  });
  assert.equal(afterCancel.status, 201, JSON.stringify(afterCancel.body));

  const studentResources = await request('/student/resources', studentToken);
  assert.equal(studentResources.status, 200);
  assert.match(studentResources.cacheControl,/no-store/i);
  assert.equal(studentResources.body.students.length, 1);
  assert.equal(studentResources.body.students[0].id, 'RESOURCE-STUDENT-A');
  assert.ok(studentResources.body.students.every((row: any) => row.academic_status === 'Active'), 'Inactive profiles owned by the same account must not appear in resources.');

  const staleStudentResources = await request('/student/resources', staleStudentToken);
  assert.equal(staleStudentResources.status, 200);
  assert.deepEqual(staleStudentResources.body.students.map((row: any) => row.id), ['RESOURCE-STUDENT-A']);
  const staleStudentQr = await request('/student/resources/qr-token', staleStudentToken, {
    method: 'POST', body: { student_id: 'RESOURCE-STUDENT-B' },
  });
  assert.equal(staleStudentQr.status, 403);
  assert.ok(studentResources.body.loans.every((row: any) => row.loan_id === issued.body.loan_id));
  const legacyStudentResources = await request('/student/resources', staleLegacyStudentToken);
  assert.equal(legacyStudentResources.status, 200);
  assert.deepEqual(legacyStudentResources.body.students.map((row: any) => row.id), ['RESOURCE-LEGACY-A']);

  const legacyStudentQr = await request('/student/resources/qr-token', staleLegacyStudentToken, {
    method: 'POST', body: { student_id: 'RESOURCE-LEGACY-A' },
  });
  assert.equal(legacyStudentQr.status, 201, JSON.stringify(legacyStudentQr.body));
  const staleLinkedStudentQr = await request('/student/resources/qr-token', staleLegacyStudentToken, {
    method: 'POST', body: { student_id: 'RESOURCE-LEGACY-B' },
  });
  assert.equal(staleLinkedStudentQr.status, 403);

  const parentResources = await request('/student/resources', parentToken);
  assert.equal(parentResources.status, 200);
  assert.match(parentResources.cacheControl,/no-store/i);
  assert.deepEqual(parentResources.body.students.map((row: any) => row.id), ['RESOURCE-STUDENT-A']);

  // Concurrent refreshes must leave exactly one active token for this student.
  const qrRefreshRace = await Promise.all([
    request('/student/resources/qr-token', parentToken, { method: 'POST', body: { student_id: 'RESOURCE-STUDENT-A' } }),
    request('/student/resources/qr-token', parentToken, { method: 'POST', body: { student_id: 'RESOURCE-STUDENT-A' } }),
  ]);
  assert.deepEqual(qrRefreshRace.map(result => result.status).sort(), [201, 409]);
  assert.equal(await QrAttendanceTokenModel.countDocuments({ student_id: 'RESOURCE-STUDENT-A', used_at: { $exists: false } }), 1);

  const parentQr=await request('/student/resources/qr-token',parentToken,{method:'POST',body:{student_id:'RESOURCE-STUDENT-A'}});
  assert.equal(parentQr.status,201,JSON.stringify(parentQr.body));
  assert.match(parentQr.cacheControl,/no-store/i);
  assert.equal(await QrAttendanceTokenModel.countDocuments({student_id:'RESOURCE-STUDENT-A',used_at:{$exists:false}}),1);
  const rawQr=String(parentQr.body.qr_value).replace('SHW-ATTENDANCE:','');
  const qrHash=crypto.createHash('sha256').update(rawQr).digest('hex');
  const storedQr=await QrAttendanceTokenModel.findOne({token_hash:qrHash}).lean();
  assert.ok(storedQr,'The SHA-256 token hash must be stored.');
  assert.notEqual(storedQr?.token_hash,rawQr,'Never persist the raw QR token.');

  const printedIdQr = await request('/teacher/attendance/qr-checkin', teacherToken, {
    method: 'POST', body: { qr_value: 'SHW-STUDENT:RESOURCE-ADM-A', date: today, class_name: 'Class 5', section: 'A' },
  });
  assert.equal(printedIdQr.status, 400, 'Printed ID-card QR codes must not be accepted for attendance.');

  const originalQrAuditCreate = (AuditLogModel as any).create;
  (AuditLogModel as any).create = async () => { throw new Error('simulated QR attendance audit failure'); };
  try {
    const failedQrCheckin = await request('/teacher/attendance/qr-checkin', teacherToken, {
      method: 'POST', body: { qr_value: parentQr.body.qr_value, date: today, class_name: 'Class 5', section: 'A' },
    });
    assert.equal(failedQrCheckin.status, 500);
  } finally {
    (AuditLogModel as any).create = originalQrAuditCreate;
  }
  assert.equal(
    await QrAttendanceTokenModel.countDocuments({ token_hash: qrHash, used_at: { $exists: true } }),
    0,
    'A failed audit must roll back QR token consumption.',
  );
  assert.equal(
    await AttendanceModel.countDocuments({ student_id: 'RESOURCE-STUDENT-A', date: today }),
    0,
    'A failed audit must roll back the attendance record.',
  );

  const qrCheckin = await request('/teacher/attendance/qr-checkin', teacherToken, {
    method: 'POST', body: { qr_value: parentQr.body.qr_value, date: today, class_name: 'Class 5', section: 'A' },
  });
  assert.equal(qrCheckin.status, 201, JSON.stringify(qrCheckin.body));
  assert.ok(await QrAttendanceTokenModel.findOne({ token_hash: qrHash, used_at: { $exists: true } }), 'A successful check-in must consume its live QR token.');

  const duplicateQr = await request('/teacher/attendance/qr-checkin', teacherToken, {
    method: 'POST', body: { qr_value: parentQr.body.qr_value, date: today, class_name: 'Class 5', section: 'A' },
  });
  assert.equal(duplicateQr.status, 409, 'A live QR token must not be reusable.');

  const wrongClassQr = await request('/student/resources/qr-token', parentToken, {
    method: 'POST', body: { student_id: 'RESOURCE-STUDENT-A' },
  });
  assert.equal(wrongClassQr.status, 201, JSON.stringify(wrongClassQr.body));
  const wrongClass = await request('/teacher/attendance/qr-checkin', teacherToken, {
    method: 'POST', body: { qr_value: wrongClassQr.body.qr_value, date: today, class_name: 'Class 9', section: 'A' },
  });
  assert.equal(wrongClass.status, 403);

  const audits = await AuditLogModel.find({}).lean();
  assert.ok(audits.some(row => row.action === 'LIBRARY_BOOK_CREATED'));
  assert.ok(audits.some(row => row.action === 'LIBRARY_BOOK_ISSUED'));
  assert.ok(audits.some(row => row.action === 'LIBRARY_BOOK_RETURNED'));
  assert.ok(audits.some(row => row.action === 'TRANSPORT_STUDENT_ASSIGNED'));
  assert.ok(audits.some(row => row.action === 'TRANSPORT_ASSIGNMENT_CANCELLED'));
  assert.ok(audits.some(row => row.action === 'Live QR Attendance Check-in'));

  await StudentModel.updateOne({record_id:'RESOURCE-STUDENT-A'},{$set:{academic_status:'Inactive'}});
  const inactiveStudentResources=await request('/student/resources',studentToken);
  assert.equal(inactiveStudentResources.status,200);
  assert.equal(inactiveStudentResources.body.students.length,0,'Inactive student profiles must not expose resources.');
  const inactiveStudentQr=await request('/student/resources/qr-token',studentToken,{method:'POST',body:{student_id:'RESOURCE-STUDENT-A'}});
  assert.equal(inactiveStudentQr.status,403);
  const inactiveChildQr=await request('/student/resources/qr-token',parentToken,{method:'POST',body:{student_id:'RESOURCE-STUDENT-A'}});
  assert.equal(inactiveChildQr.status,403,'Parents must not issue attendance QR for inactive children.');
  await StudentModel.updateOne({record_id:'RESOURCE-STUDENT-A'},{$set:{academic_status:'Active'}});

  await UserModel.updateOne({record_id:'RESOURCE-PARENT'},{$set:{linked_student_ids:[],linked_id:''}});
  await StudentModel.updateOne({record_id:'RESOURCE-STUDENT-A'},{$set:{parent_user_id:''}});
  const resourcesAfterUnlink=await request('/student/resources',parentToken);
  assert.equal(resourcesAfterUnlink.status,200);
  assert.equal(resourcesAfterUnlink.body.students.length,0);
  const qrAfterUnlink=await request('/student/resources/qr-token',parentToken,{method:'POST',body:{student_id:'RESOURCE-STUDENT-A'}});
  assert.equal(qrAfterUnlink.status,403);
  await UserModel.updateOne({record_id:'RESOURCE-PARENT'},{$set:{status:'inactive'}});
  const inactiveParentResources=await request('/student/resources',parentToken);
  assert.equal(inactiveParentResources.status,403,'Inactive parent accounts must not access student resources.');
});
