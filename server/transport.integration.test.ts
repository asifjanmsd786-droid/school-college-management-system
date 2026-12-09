import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import { router } from './routes.ts';
import { generateToken } from './auth.ts';
import { UserModel } from './models/User.ts';
import { StudentModel } from './models/Student.ts';
import { TransportVehicleModel, TransportRouteModel, TransportAssignmentModel } from './models/Transport.ts';
import { AuditLogModel } from './models/AuditLog.ts';

const BASE_TEST_DATABASE_NAME = 'school_management_integration_test';
const TEST_DATABASE_NAME = `${BASE_TEST_DATABASE_NAME}_transport_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: any;
let baseUrl = '';

function token(user: { id: string; email: string; role: 'admin' | 'super_admin' | 'teacher'; name: string }) {
  return generateToken({ ...user, linked_student_ids: [] });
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
  if (!mongoUri) throw new Error('MONGODB_TEST_URI is required for the real MongoDB transport integration suite.');
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error('A dedicated 32+ character test JWT_SECRET is required.');
  const parsed = new URL(mongoUri);
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || parsed.pathname.slice(1) !== BASE_TEST_DATABASE_NAME) {
    throw new Error('Transport tests may only use localhost and the isolated integration-test database.');
  }
  parsed.pathname = '/' + TEST_DATABASE_NAME;
  await mongoose.connect(parsed.toString());
  await mongoose.connection.db!.dropDatabase();
  await Promise.all([
    UserModel.init(), StudentModel.init(), TransportVehicleModel.init(), TransportRouteModel.init(),
    TransportAssignmentModel.init(), AuditLogModel.init(),
  ]);
  await Promise.all([
    TransportVehicleModel.createIndexes(), TransportRouteModel.createIndexes(), TransportAssignmentModel.createIndexes(),
  ]);
  const app = express();
  app.use(express.json());
  app.use('/api', router);
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  baseUrl = 'http://127.0.0.1:' + server.address().port + '/api';
});

after(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close((error: Error | undefined) => error ? reject(error) : resolve()));
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.db!.dropDatabase();
    await mongoose.disconnect();
  }
});

test('real MongoDB: transport access, vehicle/route setup, active-student assignment, capacity concurrency and atomic cancellation', async () => {
  const admin = await UserModel.create({
    record_id: 'TRANSPORT-ADMIN', email: 'transport-admin@example.test', password_hash: 'integration-only',
    name: 'Transport Admin', role: 'admin', status: 'active',
  });
  const teacher = await UserModel.create({
    record_id: 'TRANSPORT-TEACHER', email: 'transport-teacher@example.test', password_hash: 'integration-only',
    name: 'Transport Teacher', role: 'teacher', status: 'active',
  });
  const students = await StudentModel.create([
    { record_id: 'TR-STU-001', admission_no: 'TR-ADM-001', roll_no: '01', full_name: 'Transport Student One', father_name: 'Parent One', gender: 'Male', class_name: 'Class 7', section: 'A', academic_status: 'Active' },
    { record_id: 'TR-STU-002', admission_no: 'TR-ADM-002', roll_no: '02', full_name: 'Transport Student Two', father_name: 'Parent Two', gender: 'Female', class_name: 'Class 7', section: 'A', academic_status: 'Active' },
    { record_id: 'TR-STU-003', admission_no: 'TR-ADM-003', roll_no: '03', full_name: 'Transport Student Three', father_name: 'Parent Three', gender: 'Male', class_name: 'Class 7', section: 'A', academic_status: 'Active' },
    { record_id: 'TR-STU-004', admission_no: 'TR-ADM-004', roll_no: '04', full_name: 'Inactive Transport Student', father_name: 'Parent Four', gender: 'Female', class_name: 'Class 7', section: 'A', academic_status: 'Inactive' },
  ]);
  const adminToken = token({ id: admin.record_id!, email: admin.email, role: 'admin', name: admin.name });
  const teacherToken = token({ id: teacher.record_id!, email: teacher.email, role: 'teacher', name: teacher.name });

  const denied = await request('/transport/overview', teacherToken);
  assert.equal(denied.status, 403);
  assert.match(denied.cacheControl, /no-store/i);

  const invalidVehicle = await request('/transport/vehicles', adminToken, {
    method: 'POST', body: { registration_no: 'TR-001', vehicle_type: 'Coaster', driver_name: 'Driver', capacity: 0 },
  });
  assert.equal(invalidVehicle.status, 400);

  const vehicle = await request('/transport/vehicles', adminToken, {
    method: 'POST', body: { registration_no: 'TR-001', vehicle_type: 'Coaster', driver_name: 'Driver One', driver_phone: '03001234567', capacity: 2 },
  });
  assert.equal(vehicle.status, 201, JSON.stringify(vehicle.body));
  assert.equal(Object.prototype.hasOwnProperty.call(vehicle.body, 'capacity_lock'), false, 'Internal vehicle lock must not be exposed on create.');
  const vehicleId = vehicle.body.vehicle_id;

  const duplicateVehicle = await request('/transport/vehicles', adminToken, {
    method: 'POST', body: { registration_no: 'tr-001', vehicle_type: 'Van', driver_name: 'Driver Two', capacity: 10 },
  });
  assert.equal(duplicateVehicle.status, 409);

  const route = await request('/transport/routes', adminToken, {
    method: 'POST', body: { name: 'Main City Route', area: 'City Centre', vehicle_id: vehicleId, monthly_fee: 2500, pickup_points: ['Main Chowk', 'School Gate'] },
  });
  assert.equal(route.status, 201, JSON.stringify(route.body));
  const routeId = route.body.route_id;

  const secondActiveRoute = await request('/transport/routes', adminToken, {
    method: 'POST', body: { name: 'Second Shared Vehicle Route', area: 'Other Area', vehicle_id: vehicleId, monthly_fee: 2000, pickup_points: ['Market'] },
  });
  assert.equal(secondActiveRoute.status, 201, 'Multiple active routes may share one vehicle.');
  const secondRouteId = secondActiveRoute.body.route_id;

  const malformedStudentId = await request('/transport/assignments', adminToken, {
    method: 'POST', body: { student_id: 'abcdefghijkl', route_id: routeId, pickup_point: 'Main Chowk' },
  });
  assert.equal(malformedStudentId.status, 404, 'Malformed ObjectId-like student IDs must return a normal not-found response.');

  const invalidPickup = await request('/transport/assignments', adminToken, {
    method: 'POST', body: { student_id: students[0].record_id, route_id: routeId, pickup_point: 'Unknown Stop' },
  });
  assert.equal(invalidPickup.status, 400);
  const inactiveStudent = await request('/transport/assignments', adminToken, {
    method: 'POST', body: { student_id: students[3].record_id, route_id: routeId, pickup_point: 'Main Chowk' },
  });
  assert.equal(inactiveStudent.status, 404);
  let storedRoute = await TransportRouteModel.findOne({ route_id: routeId }).lean();
  assert.equal(storedRoute?.active_assignments_count, 0, 'Rejected assignments must not reserve capacity.');

  const first = await request('/transport/assignments', adminToken, {
    method: 'POST', body: { student_id: students[0].record_id, route_id: routeId, pickup_point: 'Main Chowk' },
  });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const firstAssignmentId = first.body.assignment_id;
  storedRoute = await TransportRouteModel.findOne({ route_id: routeId }).lean();
  assert.equal(storedRoute?.active_assignments_count, 1);

  const removeUsedPickup = await request('/transport/routes/' + routeId, adminToken, {
    method: 'PATCH', body: { pickup_points: ['School Gate'] },
  });
  assert.equal(removeUsedPickup.status, 409, 'A pickup point used by an active student cannot be removed.');
  const originalAuditCreateForRename = (AuditLogModel as any).create;
  (AuditLogModel as any).create = async () => { throw new Error('simulated route rename audit failure'); };
  try {
    const failedRename = await request('/transport/routes/' + routeId, adminToken, {
      method: 'PATCH', body: { name: 'Rejected Route Rename' },
    });
    assert.equal(failedRename.status, 500);
  } finally {
    (AuditLogModel as any).create = originalAuditCreateForRename;
  }
  const routeAfterFailedRename = await TransportRouteModel.findOne({ route_id: routeId }).lean();
  assert.equal(routeAfterFailedRename?.name, 'Main City Route', 'A failed rename audit must roll back the route name.');
  const assignmentAfterFailedRename = await TransportAssignmentModel.findOne({ assignment_id: firstAssignmentId }).lean();
  assert.equal(assignmentAfterFailedRename?.route_name, 'Main City Route', 'A failed rename audit must roll back active assignment snapshots.');

  const editedRoute = await request('/transport/routes/' + routeId, adminToken, {
    method: 'PATCH', body: { name: 'Main City Route Revised', monthly_fee: 2600, pickup_points: ['Main Chowk', 'School Gate', 'North Stop'] },
  });
  assert.equal(editedRoute.status, 200, JSON.stringify(editedRoute.body));
  assert.equal(editedRoute.body.name, 'Main City Route Revised');
  const assignmentAfterRouteRename = await TransportAssignmentModel.findOne({ assignment_id: firstAssignmentId }).lean();
  assert.equal(assignmentAfterRouteRename?.route_name, 'Main City Route Revised', 'Renaming a route must refresh active assignment display snapshots.');
  const prematureRouteArchive = await request('/transport/routes/' + routeId, adminToken, { method: 'DELETE' });
  assert.equal(prematureRouteArchive.status, 409);

  const duplicateStudentAssignment = await request('/transport/assignments', adminToken, {
    method: 'POST', body: { student_id: students[0].record_id, route_id: secondRouteId, pickup_point: 'Market' },
  });
  assert.equal(duplicateStudentAssignment.status, 409);
  storedRoute = await TransportRouteModel.findOne({ route_id: routeId }).lean();
  assert.equal(storedRoute?.active_assignments_count, 1);

  const originalAuditCreate = (AuditLogModel as any).create;
  (AuditLogModel as any).create = async () => { throw new Error('simulated transport assignment audit failure'); };
  try {
    const failedAssignment = await request('/transport/assignments', adminToken, {
      method: 'POST', body: { student_id: students[1].record_id, route_id: secondRouteId, pickup_point: 'Market' },
    });
    assert.equal(failedAssignment.status, 500);
  } finally {
    (AuditLogModel as any).create = originalAuditCreate;
  }
  storedRoute = await TransportRouteModel.findOne({ route_id: routeId }).lean();
  assert.equal(storedRoute?.active_assignments_count, 1, 'Failed audit must roll back the capacity reservation.');
  assert.equal(await TransportAssignmentModel.countDocuments({ route_id: routeId, status: 'Active' }), 1);

  const concurrent = await Promise.all([
    request('/transport/assignments', adminToken, { method: 'POST', body: { student_id: students[1].record_id, route_id: secondRouteId, pickup_point: 'Market' } }),
    request('/transport/assignments', adminToken, { method: 'POST', body: { student_id: students[2].record_id, route_id: routeId, pickup_point: 'Main Chowk' } }),
  ]);
  assert.deepEqual(concurrent.map(result => result.status).sort(), [201, 409], 'Concurrent requests across routes must not exceed the shared vehicle capacity.');
  const successfulConcurrent = concurrent.find(result => result.status === 201)!;
  const secondAssignmentId = successfulConcurrent.body.assignment_id;
  assert.equal(await TransportAssignmentModel.countDocuments({ route_id: { $in: [routeId, secondRouteId] }, status: 'Active' }), 2);

  const tooSmallVehicle = await request('/transport/vehicles/' + vehicleId, adminToken, {
    method: 'PATCH', body: { capacity: 1 },
  });
  assert.equal(tooSmallVehicle.status, 409, 'Vehicle capacity cannot be reduced below active occupancy.');
  const editedVehicle = await request('/transport/vehicles/' + vehicleId, adminToken, {
    method: 'PATCH', body: { registration_no: 'TR-001-UPDATED', driver_name: 'Updated Driver', capacity: 3 },
  });
  assert.equal(editedVehicle.status, 200, JSON.stringify(editedVehicle.body));
  assert.equal(editedVehicle.body.capacity, 3);
  assert.equal(Object.prototype.hasOwnProperty.call(editedVehicle.body, 'capacity_lock'), false);
  const routeLabelAfterVehicleEdit = await TransportRouteModel.findOne({ route_id: routeId }).lean();
  assert.equal(routeLabelAfterVehicleEdit?.vehicle_label, 'TR-001-UPDATED', 'Vehicle registration changes must refresh route display labels.');
  const restoreCapacity = await request('/transport/vehicles/' + vehicleId, adminToken, {
    method: 'PATCH', body: { capacity: 2 },
  });
  assert.equal(restoreCapacity.status, 200);
  const prematureVehicleArchive = await request('/transport/vehicles/' + vehicleId, adminToken, { method: 'DELETE' });
  assert.equal(prematureVehicleArchive.status, 409);

  const fifthStudent = await StudentModel.create({
    record_id: 'TR-STU-005', admission_no: 'TR-ADM-005', roll_no: '05', full_name: 'Fifth Transport Student',
    father_name: 'Parent Five', gender: 'Male', class_name: 'Class 7', section: 'A', academic_status: 'Active',
  });
  const overCapacity = await request('/transport/assignments', adminToken, {
    method: 'POST', body: { student_id: fifthStudent.record_id, route_id: secondRouteId, pickup_point: 'Market' },
  });
  assert.equal(overCapacity.status, 409, 'Capacity must be shared across all routes for the vehicle.');

  (AuditLogModel as any).create = async () => { throw new Error('simulated transport cancellation audit failure'); };
  try {
    const failedCancel = await request('/transport/assignments/' + firstAssignmentId + '/cancel', adminToken, { method: 'POST' });
    assert.equal(failedCancel.status, 500);
  } finally {
    (AuditLogModel as any).create = originalAuditCreate;
  }
  const firstAfterFailedCancel = await TransportAssignmentModel.findOne({ assignment_id: firstAssignmentId }).lean();
  assert.equal(firstAfterFailedCancel?.status, 'Active');
  assert.equal(await TransportAssignmentModel.countDocuments({ route_id: { $in: [routeId, secondRouteId] }, status: 'Active' }), 2, 'Failed cancellation audit must roll back assignment status.');

  const cancelled = await request('/transport/assignments/' + firstAssignmentId + '/cancel', adminToken, { method: 'POST' });
  assert.equal(cancelled.status, 200);
  const doubleCancel = await request('/transport/assignments/' + firstAssignmentId + '/cancel', adminToken, { method: 'POST' });
  assert.equal(doubleCancel.status, 404);
  assert.equal(await TransportAssignmentModel.countDocuments({ route_id: { $in: [routeId, secondRouteId] }, status: 'Active' }), 1);

  const routeOneAfterCancel = await TransportRouteModel.findOne({ route_id: routeId }).lean();
  const routeTwoAfterCancel = await TransportRouteModel.findOne({ route_id: secondRouteId }).lean();
  assert.equal(routeOneAfterCancel?.active_assignments_count, await TransportAssignmentModel.countDocuments({ route_id: routeId, status: 'Active' }));
  assert.equal(routeTwoAfterCancel?.active_assignments_count, await TransportAssignmentModel.countDocuments({ route_id: secondRouteId, status: 'Active' }));

  const afterCapacityRelease = await request('/transport/assignments', adminToken, {
    method: 'POST', body: { student_id: fifthStudent.record_id, route_id: secondRouteId, pickup_point: 'Market' },
  });
  assert.equal(afterCapacityRelease.status, 201, 'Cancelling one assignment must release a shared vehicle seat.');

  const overview = await request('/transport/overview', adminToken);
  assert.equal(overview.status, 200);
  assert.equal(overview.body.assignments.length, 2);
  assert.ok(overview.body.vehicles.every((row: any) => !Object.prototype.hasOwnProperty.call(row, 'capacity_lock')), 'Internal vehicle lock counters must not be exposed.');
  assert.ok(overview.body.assignments.some((row: any) => row.assignment_id === secondAssignmentId));

  const cancelSecond = await request('/transport/assignments/' + secondAssignmentId + '/cancel', adminToken, { method: 'POST' });
  assert.equal(cancelSecond.status, 200);
  const cancelFifth = await request('/transport/assignments/' + afterCapacityRelease.body.assignment_id + '/cancel', adminToken, { method: 'POST' });
  assert.equal(cancelFifth.status, 200);
  assert.equal(await TransportAssignmentModel.countDocuments({ route_id: { $in: [routeId, secondRouteId] }, status: 'Active' }), 0);
  const renameAfterAllCancellations = await request('/transport/routes/' + routeId, adminToken, {
    method: 'PATCH', body: { name: 'Main City Route Final' },
  });
  assert.equal(renameAfterAllCancellations.status, 200);
  const preservedHistory = await TransportAssignmentModel.findOne({ assignment_id: firstAssignmentId }).lean();
  assert.equal(preservedHistory?.route_name, 'Main City Route Revised', 'Renames must not rewrite cancelled assignment history.');

  const archiveFirstRoute = await request('/transport/routes/' + routeId, adminToken, { method: 'DELETE' });
  assert.equal(archiveFirstRoute.status, 200);
  const archiveSecondRoute = await request('/transport/routes/' + secondRouteId, adminToken, { method: 'DELETE' });
  assert.equal(archiveSecondRoute.status, 200);
  const archiveVehicle = await request('/transport/vehicles/' + vehicleId, adminToken, { method: 'DELETE' });
  assert.equal(archiveVehicle.status, 200);
  const finalOverview = await request('/transport/overview', adminToken);
  assert.equal(finalOverview.body.vehicles.some((row: any) => row.vehicle_id === vehicleId), false);
  assert.equal(finalOverview.body.routes.some((row: any) => [routeId, secondRouteId].includes(row.route_id)), false);

  const audits = await AuditLogModel.find({ target_type: { $in: ['TransportAssignment', 'TransportVehicle', 'TransportRoute'] } }).lean();
  assert.ok(audits.some(row => row.action === 'TRANSPORT_VEHICLE_CREATED'));
  assert.ok(audits.some(row => row.action === 'TRANSPORT_VEHICLE_UPDATED'));
  assert.ok(audits.some(row => row.action === 'TRANSPORT_VEHICLE_ARCHIVED'));
  assert.ok(audits.some(row => row.action === 'TRANSPORT_ROUTE_CREATED'));
  assert.ok(audits.some(row => row.action === 'TRANSPORT_ROUTE_UPDATED'));
  assert.ok(audits.some(row => row.action === 'TRANSPORT_ROUTE_ARCHIVED'));
  assert.ok(audits.some(row => row.action === 'TRANSPORT_STUDENT_ASSIGNED'));
  assert.ok(audits.some(row => row.action === 'TRANSPORT_ASSIGNMENT_CANCELLED'));
});