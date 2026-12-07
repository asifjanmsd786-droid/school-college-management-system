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
  const hasTransportIndex = (model: any, keys: Record<string, number>, unique = false, partialStatus?: string) =>
    model.schema.indexes().some(([actualKeys, options]) =>
      JSON.stringify(actualKeys) === JSON.stringify(keys) &&
      (options.unique === true) === unique &&
      (partialStatus === undefined
        ? options.partialFilterExpression === undefined
        : (options.partialFilterExpression as Record<string, unknown> | undefined)?.status === partialStatus)
    );
  assert.ok(hasTransportIndex(TransportVehicleModel, { vehicle_id: 1 }, true), 'Vehicle ID must have a unique index.');
  assert.ok(hasTransportIndex(TransportVehicleModel, { registration_no: 1 }, true), 'Vehicle registration must have a unique index.');
  assert.ok(hasTransportIndex(TransportVehicleModel, { active: 1 }), 'Vehicle active status must be indexed.');
  assert.ok(hasTransportIndex(TransportRouteModel, { route_id: 1 }, true), 'Route ID must have a unique index.');
  assert.ok(hasTransportIndex(TransportRouteModel, { vehicle_id: 1 }), 'Route vehicle lookup must be indexed.');
  assert.ok(hasTransportIndex(TransportRouteModel, { active: 1 }), 'Route active status must be indexed.');
  assert.ok(hasTransportIndex(TransportAssignmentModel, { assignment_id: 1 }, true), 'Assignment ID must have a unique index.');
  assert.ok(hasTransportIndex(TransportAssignmentModel, { student_id: 1 }), 'Assignment student lookup must be indexed.');
  assert.ok(hasTransportIndex(TransportAssignmentModel, { route_id: 1 }), 'Assignment route lookup must be indexed.');
  assert.ok(hasTransportIndex(TransportAssignmentModel, { status: 1 }), 'Assignment status must be indexed.');
  assert.ok(
    hasTransportIndex(TransportAssignmentModel, { student_id: 1, status: 1 }, true, 'Active'),
    'The partial unique index must prevent multiple active assignments per student.'
  );
  const hasInstalledTransportIndex = async (collection: any, keys: Record<string, number>, unique = false, partialStatus?: string) => {
    const indexes = await collection.indexes();
    return indexes.some(index =>
      JSON.stringify(index.key) === JSON.stringify(keys) &&
      (index.unique === true) === unique &&
      (partialStatus === undefined
        ? index.partialFilterExpression === undefined
        : (index.partialFilterExpression as Record<string, unknown> | undefined)?.status === partialStatus)
    );
  };
  assert.ok(await hasInstalledTransportIndex(TransportVehicleModel.collection, { vehicle_id: 1 }, true), 'The vehicle ID index must be installed in MongoDB.');
  assert.ok(await hasInstalledTransportIndex(TransportVehicleModel.collection, { registration_no: 1 }, true), 'The vehicle registration index must be installed in MongoDB.');
  assert.ok(await hasInstalledTransportIndex(TransportVehicleModel.collection, { active: 1 }), 'The vehicle active index must be installed in MongoDB.');
  assert.ok(await hasInstalledTransportIndex(TransportRouteModel.collection, { route_id: 1 }, true), 'The route ID index must be installed in MongoDB.');
  assert.ok(await hasInstalledTransportIndex(TransportRouteModel.collection, { vehicle_id: 1 }), 'The route vehicle index must be installed in MongoDB.');
  assert.ok(await hasInstalledTransportIndex(TransportRouteModel.collection, { active: 1 }), 'The route active index must be installed in MongoDB.');
  assert.ok(await hasInstalledTransportIndex(TransportAssignmentModel.collection, { assignment_id: 1 }, true), 'The assignment ID index must be installed in MongoDB.');
  assert.ok(await hasInstalledTransportIndex(TransportAssignmentModel.collection, { student_id: 1 }), 'The assignment student index must be installed in MongoDB.');
  assert.ok(await hasInstalledTransportIndex(TransportAssignmentModel.collection, { route_id: 1 }), 'The assignment route index must be installed in MongoDB.');
  assert.ok(await hasInstalledTransportIndex(TransportAssignmentModel.collection, { status: 1 }), 'The assignment status index must be installed in MongoDB.');
  assert.ok(await hasInstalledTransportIndex(TransportAssignmentModel.collection, { student_id: 1, status: 1 }, true, 'Active'), 'The partial unique active-student index must be installed in MongoDB.');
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

  // Transport administration endpoints must reject anonymous and non-admin roles.
  const anonymousTransportOverview = await request('/transport/overview', '');
  assert.equal(anonymousTransportOverview.status, 401, 'Anonymous users must not read transport records.');
  for (const [role, roleToken] of [['teacher', teacherToken], ['student', studentToken], ['parent', parentToken]] as const) {
    const deniedTransportOverview = await request('/transport/overview', roleToken);
    assert.equal(deniedTransportOverview.status, 403, role + ' users must not read admin transport records.');
    const deniedTransportWrite = await request('/transport/vehicles', roleToken, {
      method: 'POST', body: { registration_no: 'UNAUTHORIZED-' + role.toUpperCase(), vehicle_type: 'Van', capacity: 10, driver_name: 'Unauthorized' },
    });
    assert.equal(deniedTransportWrite.status, 403, role + ' users must not create transport vehicles.');
  }

  const invalidStudentId = await request('/transport/assignments', adminToken, {
    method: 'POST', body: { student_id: 'not-an-object-id', route_id: 'missing-route', pickup_point: 'Main Stop' },
  });
  assert.equal(invalidStudentId.status, 404, 'Malformed ObjectId-like student IDs must not trigger a cast error.');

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

  // Verify overview safety caps without inserting thousands of fixture records.
  const originalVehicleFind = (TransportVehicleModel as any).find;
  const originalRouteFind = (TransportRouteModel as any).find;
  const originalAssignmentFind = (TransportAssignmentModel as any).find;
  const makeOverviewQuery = (rows: any[], expectedLimit: number) => ({
    sort() { return this; },
    limit(value: number) { assert.equal(value, expectedLimit); return this; },
    lean: async () => rows,
  });
  try {
    (TransportVehicleModel as any).find = () => makeOverviewQuery(
      Array.from({ length: 501 }, (_, index) => ({ vehicle_id: 'CAP-VEH-' + index })), 501,
    );
    (TransportRouteModel as any).find = () => makeOverviewQuery(
      Array.from({ length: 501 }, (_, index) => ({ route_id: 'CAP-ROUTE-' + index })), 501,
    );
    (TransportAssignmentModel as any).find = () => makeOverviewQuery(
      Array.from({ length: 5001 }, (_, index) => ({ assignment_id: 'CAP-ASG-' + index })), 5001,
    );
    const cappedOverview = await request('/transport/overview', adminToken);
    assert.equal(cappedOverview.status, 200);
    assert.equal(cappedOverview.body.vehicles.length, 500);
    assert.equal(cappedOverview.body.routes.length, 500);
    assert.equal(cappedOverview.body.assignments.length, 5000);
    assert.deepEqual(cappedOverview.body.truncated, { vehicles: true, routes: true, assignments: true });

    (TransportVehicleModel as any).find = () => makeOverviewQuery([{ vehicle_id: 'BELOW-VEH-CAP' }], 501);
    (TransportRouteModel as any).find = () => makeOverviewQuery([{ route_id: 'BELOW-ROUTE-CAP' }], 501);
    (TransportAssignmentModel as any).find = () => makeOverviewQuery([{ assignment_id: 'BELOW-ASG-CAP' }], 5001);
    const completeOverview = await request('/transport/overview', adminToken);
    assert.equal(completeOverview.status, 200);
    assert.deepEqual(completeOverview.body.truncated, { vehicles: false, routes: false, assignments: false });
  } finally {
    (TransportVehicleModel as any).find = originalVehicleFind;
    (TransportRouteModel as any).find = originalRouteFind;
    (TransportAssignmentModel as any).find = originalAssignmentFind;
  }

  const route = await request('/transport/routes', adminToken, {
    method: 'POST', body: { name: 'Resource Route', area: 'Paharpur', vehicle_id: vehicle.body.vehicle_id, monthly_fee: 1000, pickup_points: ['Main Stop'] },
  });
  assert.equal(route.status, 201, JSON.stringify(route.body));
  const updatedVehicle=await request('/transport/vehicles/'+vehicle.body.vehicle_id,adminToken,{method:'PATCH',body:{registration_no:'RESOURCE-001-RENAMED',vehicle_type:'Coaster',capacity:1,driver_name:'Test Driver',driver_phone:'',active:true}});
  assert.equal(updatedVehicle.status,200,JSON.stringify(updatedVehicle.body));
  const routeAfterVehicleRename=await TransportRouteModel.findOne({route_id:route.body.route_id}).lean();
  assert.equal(routeAfterVehicleRename?.vehicle_label,'RESOURCE-001-RENAMED','Renaming a vehicle must update its denormalized label on every linked route.');
  const invalidVehicleCapacity=await request('/transport/vehicles/'+vehicle.body.vehicle_id,adminToken,{method:'PATCH',body:{registration_no:'RESOURCE-001-RENAMED',vehicle_type:'Coaster',capacity:0,driver_name:'Test Driver',driver_phone:'',active:true}});
  assert.equal(invalidVehicleCapacity.status,400,'Vehicle capacity updates must reject invalid seat counts.');
  const updatedRoute=await request('/transport/routes/'+route.body.route_id,adminToken,{method:'PATCH',body:{name:'Resource Route',area:'Paharpur',vehicle_id:vehicle.body.vehicle_id,monthly_fee:1000,pickup_points:['Main Stop'],active:true}});
  assert.equal(updatedRoute.status,200,JSON.stringify(updatedRoute.body));

  // A route with no active assignments may move to another active vehicle.
  const destinationVehicle = await request('/transport/vehicles', adminToken, {
    method: 'POST', body: { registration_no: 'RESOURCE-MOVE-001', vehicle_type: 'Van', capacity: 1, driver_name: 'Move Test Driver' },
  });
  assert.equal(destinationVehicle.status, 201, JSON.stringify(destinationVehicle.body));
  const movedRoute = await request('/transport/routes/' + route.body.route_id, adminToken, {
    method: 'PATCH',
    body: { name: 'Resource Route', area: 'Paharpur', vehicle_id: destinationVehicle.body.vehicle_id, monthly_fee: 1000, pickup_points: ['Main Stop'], active: true },
  });
  assert.equal(movedRoute.status, 200, 'A route without active assignments should be movable to another active vehicle.');
  assert.equal(movedRoute.body.vehicle_id, destinationVehicle.body.vehicle_id);
  assert.equal(movedRoute.body.vehicle_label, 'RESOURCE-MOVE-001');

  const moveGuardAssignment = await request('/transport/assignments', adminToken, {
    method: 'POST', body: { student_id: 'RESOURCE-STUDENT-F', route_id: route.body.route_id, pickup_point: 'Main Stop' },
  });
  assert.equal(moveGuardAssignment.status, 201, JSON.stringify(moveGuardAssignment.body));
  const blockedRouteMove = await request('/transport/routes/' + route.body.route_id, adminToken, {
    method: 'PATCH',
    body: { name: 'Resource Route', area: 'Paharpur', vehicle_id: vehicle.body.vehicle_id, monthly_fee: 1000, pickup_points: ['Main Stop'], active: true },
  });
  assert.equal(blockedRouteMove.status, 409, 'A route with active assignments must not move between vehicles.');
  const releaseMoveGuard = await request('/transport/assignments/' + moveGuardAssignment.body.assignment_id + '/cancel', adminToken, { method: 'POST' });
  assert.equal(releaseMoveGuard.status, 200);
  const movedRouteBack = await request('/transport/routes/' + route.body.route_id, adminToken, {
    method: 'PATCH',
    body: { name: 'Resource Route', area: 'Paharpur', vehicle_id: vehicle.body.vehicle_id, monthly_fee: 1000, pickup_points: ['Main Stop'], active: true },
  });
  assert.equal(movedRouteBack.status, 200, 'After cancellation, the route should be movable again.');
  assert.equal(movedRouteBack.body.vehicle_id, vehicle.body.vehicle_id);

  // An inactive current vehicle may be retained while editing route details.
  const parkedVehicle = await request('/transport/vehicles', adminToken, {
    method: 'POST', body: { registration_no: 'RESOURCE-PARKED-001', vehicle_type: 'Van', capacity: 2, driver_name: 'Parked Vehicle Driver' },
  });
  assert.equal(parkedVehicle.status, 201, JSON.stringify(parkedVehicle.body));
  const moveToParkedVehicle = await request('/transport/routes/' + route.body.route_id, adminToken, {
    method: 'PATCH',
    body: { name: 'Resource Route', area: 'Paharpur', vehicle_id: parkedVehicle.body.vehicle_id, monthly_fee: 1000, pickup_points: ['Main Stop'], active: true },
  });
  assert.equal(moveToParkedVehicle.status, 200, JSON.stringify(moveToParkedVehicle.body));
  const deactivateParkedVehicle = await request('/transport/vehicles/' + parkedVehicle.body.vehicle_id, adminToken, {
    method: 'PATCH',
    body: { registration_no: 'RESOURCE-PARKED-001', vehicle_type: 'Van', capacity: 2, driver_name: 'Parked Vehicle Driver', driver_phone: '', active: false },
  });
  assert.equal(deactivateParkedVehicle.status, 200, JSON.stringify(deactivateParkedVehicle.body));
  const editRouteOnInactiveCurrentVehicle = await request('/transport/routes/' + route.body.route_id, adminToken, {
    method: 'PATCH',
    body: { name: 'Resource Route Updated', area: 'Paharpur East', vehicle_id: parkedVehicle.body.vehicle_id, monthly_fee: 1100, pickup_points: ['Main Stop', 'East Stop'], active: true },
  });
  assert.equal(editRouteOnInactiveCurrentVehicle.status, 200, 'Editing route details must allow retaining its already-assigned inactive vehicle.');
  assert.equal(editRouteOnInactiveCurrentVehicle.body.vehicle_id, parkedVehicle.body.vehicle_id);
  assert.equal(editRouteOnInactiveCurrentVehicle.body.vehicle_label, 'RESOURCE-PARKED-001');
  const unavailableVehicleAssignment = await request('/transport/assignments', adminToken, {
    method: 'POST', body: { student_id: 'RESOURCE-STUDENT-F', route_id: route.body.route_id, pickup_point: 'Main Stop' },
  });
  assert.equal(unavailableVehicleAssignment.status, 409, 'An active route with an inactive vehicle must not accept new assignments.');
  const restoreParkedVehicle = await request('/transport/vehicles/' + parkedVehicle.body.vehicle_id, adminToken, {
    method: 'PATCH',
    body: { registration_no: 'RESOURCE-PARKED-001', vehicle_type: 'Van', capacity: 2, driver_name: 'Parked Vehicle Driver', driver_phone: '', active: true },
  });
  assert.equal(restoreParkedVehicle.status, 200, JSON.stringify(restoreParkedVehicle.body));
  const restoreRouteVehicle = await request('/transport/routes/' + route.body.route_id, adminToken, {
    method: 'PATCH',
    body: { name: 'Resource Route Updated', area: 'Paharpur East', vehicle_id: vehicle.body.vehicle_id, monthly_fee: 1100, pickup_points: ['Main Stop', 'East Stop'], active: true },
  });
  assert.equal(restoreRouteVehicle.status, 200, JSON.stringify(restoreRouteVehicle.body));

  // Deterministically simulate the route becoming inactive after the initial lookup
  // and vehicle lock, but before the assignment's post-lock route revalidation.
  const staleRaceVehicle = await request('/transport/vehicles', adminToken, {
    method: 'POST', body: { registration_no: 'RESOURCE-STALE-001', vehicle_type: 'Van', capacity: 2, driver_name: 'Stale Route Driver' },
  });
  assert.equal(staleRaceVehicle.status, 201);
  const staleRaceRoute = await request('/transport/routes', adminToken, {
    method: 'POST', body: { name: 'Stale Route Race', area: 'Test', vehicle_id: staleRaceVehicle.body.vehicle_id, monthly_fee: 700, pickup_points: ['Race Stop'] },
  });
  assert.equal(staleRaceRoute.status, 201);
  const originalVehicleFindOneAndUpdate = (TransportVehicleModel as any).findOneAndUpdate;
  const originalRouteFindOne = (TransportRouteModel as any).findOne;
  let injectStaleRoute = true;
  (TransportVehicleModel as any).findOneAndUpdate = async function (...args: any[]) {
    const result = await originalVehicleFindOneAndUpdate.apply(this, args);
    const [filter, update] = args;
    if (injectStaleRoute && filter?.vehicle_id === staleRaceVehicle.body.vehicle_id && update?.$inc?.capacity_lock) {
      injectStaleRoute = false;
      (TransportRouteModel as any).findOne = (routeFilter: any, ...rest: any[]) => {
        if (routeFilter?.route_id === staleRaceRoute.body.route_id && routeFilter?.active === true) {
          return { session() { return this; }, lean: async () => null };
        }
        return originalRouteFindOne.call(TransportRouteModel, routeFilter, ...rest);
      };
    }
    return result;
  };
  const auditCountBeforeStaleRace = await AuditLogModel.countDocuments({ action: 'TRANSPORT_STUDENT_ASSIGNED' });
  let staleRouteAssignment: any;
  try {
    staleRouteAssignment = await request('/transport/assignments', adminToken, {
      method: 'POST', body: { student_id: 'RESOURCE-STUDENT-D', route_id: staleRaceRoute.body.route_id, pickup_point: 'Race Stop' },
    });
  } finally {
    (TransportVehicleModel as any).findOneAndUpdate = originalVehicleFindOneAndUpdate;
    (TransportRouteModel as any).findOne = originalRouteFindOne;
  }
  assert.equal(staleRouteAssignment.status, 409, 'A route that becomes unavailable after the vehicle lock must reject the stale assignment.');
  assert.equal(await TransportAssignmentModel.countDocuments({ route_id: staleRaceRoute.body.route_id, status: 'Active' }), 0);
  assert.equal(await AuditLogModel.countDocuments({ action: 'TRANSPORT_STUDENT_ASSIGNED' }), auditCountBeforeStaleRace, 'Rejected stale assignments must not create audit entries.');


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
  const blockedPickupRemoval = await request('/transport/routes/' + route.body.route_id, adminToken, {
    method: 'PATCH',
    body: { name: 'Resource Route Updated', area: 'Paharpur East', vehicle_id: vehicle.body.vehicle_id, monthly_fee: 1100, pickup_points: ['East Stop'], active: true },
  });
  assert.equal(blockedPickupRemoval.status, 409, 'A pickup point used by an active student assignment must not be removed.');
  const renamedAssignedRoute = await request('/transport/routes/' + route.body.route_id, adminToken, {
    method: 'PATCH',
    body: { name: 'Resource Route Renamed', area: 'Paharpur East', vehicle_id: vehicle.body.vehicle_id, monthly_fee: 1100, pickup_points: ['Main Stop', 'East Stop'], active: true },
  });
  assert.equal(renamedAssignedRoute.status, 200, JSON.stringify(renamedAssignedRoute.body));
  const refreshedAssignment = await TransportAssignmentModel.findOne({ assignment_id: activeAssignment.body.assignment_id }).lean();
  assert.equal(refreshedAssignment?.route_name, 'Resource Route Renamed', 'Renaming a route must refresh active assignment route labels.');
  const duplicateTransportAssignment = await request('/transport/assignments', adminToken, {
    method: 'POST',
    body: { student_id: activeAssignment.body.student_id, route_id: route.body.route_id, pickup_point: 'Main Stop' },
  });
  assert.equal(duplicateTransportAssignment.status, 409, 'A student cannot hold two active transport assignments.');
  assert.equal(await TransportAssignmentModel.countDocuments({ student_id: activeAssignment.body.student_id, status: 'Active' }), 1);

  // The same student must not acquire assignments on different vehicles concurrently.
  // Vehicle locks are independent here, so the partial unique index is the final guard.
  const duplicateRaceVehicleOne = await request('/transport/vehicles', adminToken, {
    method: 'POST', body: { registration_no: 'RESOURCE-DUP-RACE-001', vehicle_type: 'Van', capacity: 2, driver_name: 'Duplicate Race Driver One' },
  });
  const duplicateRaceVehicleTwo = await request('/transport/vehicles', adminToken, {
    method: 'POST', body: { registration_no: 'RESOURCE-DUP-RACE-002', vehicle_type: 'Van', capacity: 2, driver_name: 'Duplicate Race Driver Two' },
  });
  assert.equal(duplicateRaceVehicleOne.status, 201);
  assert.equal(duplicateRaceVehicleTwo.status, 201);
  const duplicateRaceRouteOne = await request('/transport/routes', adminToken, {
    method: 'POST', body: { name: 'Duplicate Race Route One', area: 'North', vehicle_id: duplicateRaceVehicleOne.body.vehicle_id, monthly_fee: 800, pickup_points: ['North Stop'] },
  });
  const duplicateRaceRouteTwo = await request('/transport/routes', adminToken, {
    method: 'POST', body: { name: 'Duplicate Race Route Two', area: 'South', vehicle_id: duplicateRaceVehicleTwo.body.vehicle_id, monthly_fee: 800, pickup_points: ['South Stop'] },
  });
  assert.equal(duplicateRaceRouteOne.status, 201);
  assert.equal(duplicateRaceRouteTwo.status, 201);
  const sameStudentAssignmentRace = await Promise.all([
    request('/transport/assignments', adminToken, { method: 'POST', body: { student_id: 'RESOURCE-STUDENT-G', route_id: duplicateRaceRouteOne.body.route_id, pickup_point: 'North Stop' } }),
    request('/transport/assignments', adminToken, { method: 'POST', body: { student_id: 'RESOURCE-STUDENT-G', route_id: duplicateRaceRouteTwo.body.route_id, pickup_point: 'South Stop' } }),
  ]);
  assert.deepEqual(sameStudentAssignmentRace.map(result => result.status).sort(), [201, 409], JSON.stringify(sameStudentAssignmentRace));
  assert.equal(await TransportAssignmentModel.countDocuments({ student_id: 'RESOURCE-STUDENT-G', status: 'Active' }), 1);

  // Either vehicle may win the cross-vehicle race; use the actual successful
  // response instead of assuming the first request always wins.
  const winningRaceIndex = sameStudentAssignmentRace.findIndex(result => result.status === 201);
  assert.notEqual(winningRaceIndex, -1, 'One cross-vehicle assignment must succeed.');
  const winningRaceRoute = winningRaceIndex === 0 ? duplicateRaceRouteOne : duplicateRaceRouteTwo;
  const winningRacePickupPoint = winningRaceIndex === 0 ? 'North Stop' : 'South Stop';

  // Two concurrent cancellation requests for the same assignment must release
  // exactly one seat and produce exactly one cancellation audit event.
  const duplicateRaceAssignment = await TransportAssignmentModel.findOne({
    student_id: 'RESOURCE-STUDENT-G', route_id: winningRaceRoute.body.route_id, status: 'Active',
  }).lean();
  assert.ok(duplicateRaceAssignment, 'The successful cross-vehicle race assignment must exist before cancellation.');
  const cancellationAuditBeforeRace = await AuditLogModel.countDocuments({ action: 'TRANSPORT_ASSIGNMENT_CANCELLED' });
  const concurrentCancellations = await Promise.all([
    request('/transport/assignments/' + duplicateRaceAssignment!.assignment_id + '/cancel', adminToken, { method: 'POST' }),
    request('/transport/assignments/' + duplicateRaceAssignment!.assignment_id + '/cancel', adminToken, { method: 'POST' }),
  ]);
  assert.deepEqual(concurrentCancellations.map(result => result.status).sort(), [200, 404], JSON.stringify(concurrentCancellations));
  assert.equal(await TransportAssignmentModel.countDocuments({ assignment_id: duplicateRaceAssignment!.assignment_id, status: 'Active' }), 0);
  assert.equal((await TransportRouteModel.findOne({ route_id: winningRaceRoute.body.route_id }).lean())?.active_assignments_count, 0);
  assert.equal(await AuditLogModel.countDocuments({ action: 'TRANSPORT_ASSIGNMENT_CANCELLED' }), cancellationAuditBeforeRace + 1, 'Concurrent duplicate cancellation must emit one audit event.');

  // Reassigning the same student while their old assignment is being cancelled
  // must serialize on the vehicle lock and leave the route counter consistent.
  const reassignRaceSeed = await request('/transport/assignments', adminToken, {
    method: 'POST', body: { student_id: 'RESOURCE-STUDENT-G', route_id: winningRaceRoute.body.route_id, pickup_point: winningRacePickupPoint },
  });
  assert.equal(reassignRaceSeed.status, 201);
  const cancelAndReassign = await Promise.all([
    request('/transport/assignments/' + reassignRaceSeed.body.assignment_id + '/cancel', adminToken, { method: 'POST' }),
    request('/transport/assignments', adminToken, {
      method: 'POST', body: { student_id: 'RESOURCE-STUDENT-G', route_id: winningRaceRoute.body.route_id, pickup_point: winningRacePickupPoint },
    }),
  ]);
  assert.equal(cancelAndReassign[0].status, 200, JSON.stringify(cancelAndReassign));
  assert.ok([201, 409].includes(cancelAndReassign[1].status), JSON.stringify(cancelAndReassign));
  const finalRaceActiveCount = await TransportAssignmentModel.countDocuments({ route_id: winningRaceRoute.body.route_id, status: 'Active' });
  const finalRaceRoute = await TransportRouteModel.findOne({ route_id: winningRaceRoute.body.route_id }).lean();
  assert.equal(finalRaceRoute?.active_assignments_count, finalRaceActiveCount, 'Concurrent cancellation and reassignment must leave the route counter equal to active assignment records.');
  assert.ok(finalRaceActiveCount <= 1, 'The student must never hold duplicate active assignments after cancellation/reassignment races.');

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
  const routeAfterSuccessfulCancel = await TransportRouteModel.findOne({ route_id: route.body.route_id }).lean();
  assert.equal(routeAfterSuccessfulCancel?.active_assignments_count, 0, 'Successful cancellation must release the route counter.');
  assert.equal(await TransportAssignmentModel.countDocuments({ route_id: route.body.route_id, status: 'Active' }), 0);
  const repeatedCancel = await request('/transport/assignments/' + activeAssignment.body.assignment_id + '/cancel', adminToken, { method: 'POST' });
  assert.equal(repeatedCancel.status, 404, 'A repeated cancellation must not mutate counters or create another cancellation.');
  assert.equal((await TransportRouteModel.findOne({ route_id: route.body.route_id }).lean())?.active_assignments_count, 0);
  const remainingStudentId = activeAssignment.body.student_id === 'RESOURCE-STUDENT-A' ? 'RESOURCE-STUDENT-B' : 'RESOURCE-STUDENT-A';
  const afterCancel = await request('/transport/assignments', adminToken, {
    method: 'POST', body: { student_id: remainingStudentId, route_id: route.body.route_id, pickup_point: 'Main Stop' },
  });
  assert.equal(afterCancel.status, 201, JSON.stringify(afterCancel.body));
  assert.equal((await TransportRouteModel.findOne({ route_id: route.body.route_id }).lean())?.active_assignments_count, 1, 'A new assignment after cancellation must restore the route counter exactly once.');
  // Capacity is shared by every route using the vehicle, including routes deactivated after assignments were made.
  const secondRoute = await request('/transport/routes', adminToken, {
    method: 'POST', body: { name: 'Second Resource Route', area: 'Paharpur East', vehicle_id: vehicle.body.vehicle_id, monthly_fee: 1000, pickup_points: ['East Stop'] },
  });
  assert.equal(secondRoute.status, 201, JSON.stringify(secondRoute.body));
  const occupiedVehicleDeactivate=await request('/transport/vehicles/'+vehicle.body.vehicle_id,adminToken,{method:'PATCH',body:{registration_no:'RESOURCE-001',vehicle_type:'Coaster',capacity:1,driver_name:'Test Driver',driver_phone:'',active:false}});
  assert.equal(occupiedVehicleDeactivate.status,409,'A vehicle with active student assignments must not be deactivated.');
  await TransportRouteModel.updateOne({ route_id: route.body.route_id }, { $set: { active: false } });
  const crossRouteOverCapacity = await request('/transport/assignments', adminToken, {
    method: 'POST', body: { student_id: 'RESOURCE-STUDENT-C', route_id: secondRoute.body.route_id, pickup_point: 'East Stop' },
  });
  assert.equal(crossRouteOverCapacity.status, 409, 'An inactive route must still reserve seats for its existing active assignments.');
  assert.equal(await TransportAssignmentModel.countDocuments({ status: 'Active', route_id: { $in: [route.body.route_id, secondRoute.body.route_id] } }), 1);

  // Simultaneous assignments on separate routes must serialize through the same vehicle.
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

  // A route cannot be deactivated concurrently with a new assignment. Both operations
  // serialize on the same vehicle document, so exactly one side may commit.
  const routeEditRaceVehicle = await request('/transport/vehicles', adminToken, {
    method: 'POST', body: { registration_no: 'RESOURCE-004', vehicle_type: 'Van', capacity: 2, driver_name: 'Route Edit Driver' },
  });
  assert.equal(routeEditRaceVehicle.status, 201);
  const routeEditRaceRoute = await request('/transport/routes', adminToken, {
    method: 'POST', body: { name: 'Route Edit Race', area: 'Central', vehicle_id: routeEditRaceVehicle.body.vehicle_id, monthly_fee: 900, pickup_points: ['Central Stop'] },
  });
  assert.equal(routeEditRaceRoute.status, 201);
  const routeDeactivationRace = await Promise.all([
    request('/transport/assignments', adminToken, { method: 'POST', body: { student_id: 'RESOURCE-STUDENT-D', route_id: routeEditRaceRoute.body.route_id, pickup_point: 'Central Stop' } }),
    request('/transport/routes/' + routeEditRaceRoute.body.route_id, adminToken, { method: 'PATCH', body: { name: 'Route Edit Race', area: 'Central', vehicle_id: routeEditRaceVehicle.body.vehicle_id, monthly_fee: 900, pickup_points: ['Central Stop'], active: false } }),
  ]);
  const raceAssignment = routeDeactivationRace[0];
  const raceRouteEdit = routeDeactivationRace[1];
  assert.ok(
    (raceAssignment.status === 201 && raceRouteEdit.status === 409) ||
    (raceAssignment.status === 400 && raceRouteEdit.status === 200),
    'Concurrent route deactivation and assignment must serialize: ' + JSON.stringify(routeDeactivationRace),
  );
  const routeEditRaceStored = await TransportRouteModel.findOne({ route_id: routeEditRaceRoute.body.route_id }).lean();
  assert.equal(routeEditRaceStored?.active, raceAssignment.status !== 201);
  assert.equal(
    await TransportAssignmentModel.countDocuments({ route_id: routeEditRaceRoute.body.route_id, status: 'Active' }),
    raceAssignment.status === 201 ? 1 : 0,
  );

  // Vehicle deactivation must serialize with new assignments through the shared vehicle lock.
  const vehicleEditRaceVehicle = await request('/transport/vehicles', adminToken, {
    method: 'POST', body: { registration_no: 'RESOURCE-005', vehicle_type: 'Van', capacity: 1, driver_name: 'Vehicle Edit Driver' },
  });
  assert.equal(vehicleEditRaceVehicle.status, 201);
  const vehicleEditRaceRoute = await request('/transport/routes', adminToken, {
    method: 'POST', body: { name: 'Vehicle Edit Race', area: 'West', vehicle_id: vehicleEditRaceVehicle.body.vehicle_id, monthly_fee: 850, pickup_points: ['West Stop'] },
  });
  assert.equal(vehicleEditRaceRoute.status, 201);
  const vehicleDeactivationRace = await Promise.all([
    request('/transport/assignments', adminToken, { method: 'POST', body: { student_id: 'RESOURCE-STUDENT-E', route_id: vehicleEditRaceRoute.body.route_id, pickup_point: 'West Stop' } }),
    request('/transport/vehicles/' + vehicleEditRaceVehicle.body.vehicle_id, adminToken, { method: 'PATCH', body: { registration_no: 'RESOURCE-005', vehicle_type: 'Van', capacity: 1, driver_name: 'Vehicle Edit Driver', driver_phone: '', active: false } }),
  ]);
  const vehicleRaceAssignment = vehicleDeactivationRace[0];
  const vehicleRaceEdit = vehicleDeactivationRace[1];
  assert.ok(
    (vehicleRaceAssignment.status === 201 && vehicleRaceEdit.status === 409) ||
    (vehicleRaceAssignment.status === 409 && vehicleRaceEdit.status === 200),
    'Concurrent vehicle deactivation and assignment must serialize: ' + JSON.stringify(vehicleDeactivationRace),
  );
  const vehicleEditRaceStored = await TransportVehicleModel.findOne({ vehicle_id: vehicleEditRaceVehicle.body.vehicle_id }).lean();
  assert.equal(vehicleEditRaceStored?.active, vehicleRaceAssignment.status === 201);
  assert.equal(
    await TransportAssignmentModel.countDocuments({ route_id: vehicleEditRaceRoute.body.route_id, status: 'Active' }),
    vehicleRaceAssignment.status === 201 ? 1 : 0,
  );

  const staleStudentResources=await request('/student/resources',staleStudentToken);
  assert.equal(staleStudentResources.status,200);
  assert.deepEqual(staleStudentResources.body.students.map((row:any)=>row.id),['RESOURCE-STUDENT-A'],'Student resource scope must use the live DB-linked profile, not a stale JWT link.');
  const staleStudentQr=await request('/student/resources/qr-token',staleStudentToken,{method:'POST',body:{student_id:'RESOURCE-STUDENT-B'}});
  assert.equal(staleStudentQr.status,403,'A stale student token must not mint an attendance QR for another student.');

  const studentResources = await request('/student/resources', studentToken);
  assert.equal(studentResources.status, 200);
  assert.match(studentResources.cacheControl,/no-store/i);
  assert.equal(studentResources.body.students.length, 1);
  assert.equal(studentResources.body.students[0].id, 'RESOURCE-STUDENT-A');
  assert.ok(studentResources.body.loans.every((row: any) => row.loan_id === issued.body.loan_id));
  const parentResources = await request('/student/resources', parentToken);
  assert.equal(parentResources.status, 200);
  assert.match(parentResources.cacheControl,/no-store/i);
  assert.deepEqual(parentResources.body.students.map((row: any) => row.id), ['RESOURCE-STUDENT-A']);

  // Concurrent QR refreshes must leave exactly one unused token for this student.
  const qrRefreshRace = await Promise.all([
    request('/student/resources/qr-token', parentToken, { method: 'POST', body: { student_id: 'RESOURCE-STUDENT-A' } }),
    request('/student/resources/qr-token', parentToken, { method: 'POST', body: { student_id: 'RESOURCE-STUDENT-A' } }),
  ]);
  assert.ok(qrRefreshRace.every(result => [201, 409].includes(result.status)), JSON.stringify(qrRefreshRace));
  assert.ok(qrRefreshRace.some(result => result.status === 201));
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

  const otherStudentQr=await request('/student/resources/qr-token',parentBToken,{method:'POST',body:{student_id:'RESOURCE-STUDENT-B'}});
  assert.equal(otherStudentQr.status,201,JSON.stringify(otherStudentQr.body));
  const staleTeacherCheckin=await request('/teacher/attendance/qr-checkin',staleTeacherToken,{method:'POST',body:{qr_value:otherStudentQr.body.qr_value,date:today,class_name:'Class 6',section:'A'}});
  assert.equal(staleTeacherCheckin.status,403,'A stale teacher JWT link must not authorize another teacher\'s class.');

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
  await UserModel.updateOne({record_id:'RESOURCE-TEACHER-USER'},{$set:{status:'inactive'}});
  const inactiveTeacherCheckin=await request('/teacher/attendance/qr-checkin',teacherToken,{method:'POST',body:{qr_value:wrongClassQr.body.qr_value,date:today,class_name:'Class 5',section:'A'}});
  assert.equal(inactiveTeacherCheckin.status,404,'Disabled teacher accounts must not mark QR attendance.');
});