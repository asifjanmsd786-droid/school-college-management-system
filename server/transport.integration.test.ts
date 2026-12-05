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

const BASE_DATABASE = 'school_management_integration_test';
const TEST_DATABASE = `${BASE_DATABASE}_transport_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: any;
let baseUrl = '';

const makeToken = (id: string, role: 'admin' | 'teacher') =>
  generateToken({ id, email: id.toLowerCase() + '@example.test', role, name: id, linked_student_ids: [] });

async function call(path: string, auth = '', method = 'GET', body?: unknown) {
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
  return { status: response.status, body: data, cache: response.headers.get('cache-control') || '' };
}

async function createStudent(recordId: string) {
  return StudentModel.create({
    record_id: recordId,
    admission_no: 'ADM-' + recordId,
    roll_no: recordId.slice(-2),
    full_name: 'Student ' + recordId,
    father_name: 'Parent ' + recordId,
    gender: 'Male',
    class_name: 'Class 8',
    section: 'A',
    academic_status: 'Active',
  });
}

before(async () => {
  if (!mongoUri) throw new Error('MONGODB_TEST_URI is required for the transport integration suite.');
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    throw new Error('A dedicated 32+ character test JWT_SECRET is required.');
  }
  const parsed = new URL(mongoUri);
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || parsed.pathname.replace(/^\//, '') !== BASE_DATABASE) {
    throw new Error('Transport tests may only use localhost and the isolated integration-test database.');
  }
  parsed.pathname = '/' + TEST_DATABASE;
  await mongoose.connect(parsed.toString());
  await mongoose.connection.db!.dropDatabase();
  await Promise.all([
    UserModel.init(),
    StudentModel.init(),
    TransportVehicleModel.init(),
    TransportRouteModel.init(),
    TransportAssignmentModel.init(),
    AuditLogModel.init(),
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
  if (server) await new Promise<void>((resolve, reject) =>
    server.close((error: Error | undefined) => error ? reject(error) : resolve()));
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.db!.dropDatabase();
    await mongoose.disconnect();
  }
});

test('real MongoDB: transport access, route editing, capacity, concurrency and audit rollback', async () => {
  const adminId = 'TRANSPORT-ADMIN-' + process.pid;
  const teacherId = 'TRANSPORT-TEACHER-' + process.pid;
  const admin = makeToken(adminId, 'admin');
  const teacher = makeToken(teacherId, 'teacher');
  await UserModel.create([
    { record_id: adminId, email: adminId.toLowerCase() + '@example.test', password_hash: 'test-only', name: 'Transport Admin', role: 'admin', status: 'active' },
    { record_id: teacherId, email: teacherId.toLowerCase() + '@example.test', password_hash: 'test-only', name: 'Transport Teacher', role: 'teacher', status: 'active' },
  ]);

  const anonymous = await call('/transport/overview');
  assert.equal(anonymous.status, 401);
  const forbidden = await call('/transport/overview', teacher);
  assert.equal(forbidden.status, 403);
  assert.match(forbidden.cache, /no-store/i);

  const students = await Promise.all(['TR-STU-01', 'TR-STU-02', 'TR-STU-03', 'TR-STU-04'].map(createStudent));
  const vehicleResult = await call('/transport/vehicles', admin, 'POST', {
    registration_no: 'TR-001', vehicle_type: 'Coaster', capacity: 2, driver_name: 'Driver One', driver_phone: '03000000000',
  });
  assert.equal(vehicleResult.status, 201, JSON.stringify(vehicleResult.body));
  const vehicleId = vehicleResult.body.vehicle_id;

  const routeResult = await call('/transport/routes', admin, 'POST', {
    name: 'North Route', area: 'North', vehicle_id: vehicleId, monthly_fee: 2500, pickup_points: ['Gate A', 'Market Stop'],
  });
  assert.equal(routeResult.status, 201, JSON.stringify(routeResult.body));
  const routeId = routeResult.body.route_id;

  const first = await call('/transport/assignments', admin, 'POST', {
    student_id: students[0].record_id, route_id: routeId, pickup_point: 'Gate A',
  });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const second = await call('/transport/assignments', admin, 'POST', {
    student_id: students[1].record_id, route_id: routeId, pickup_point: 'Market Stop',
  });
  assert.equal(second.status, 201, JSON.stringify(second.body));
  const full = await call('/transport/assignments', admin, 'POST', {
    student_id: students[2].record_id, route_id: routeId, pickup_point: 'Gate A',
  });
  assert.equal(full.status, 409, 'A route must not exceed the vehicle seat capacity.');

  const rejectedCapacity = await call('/transport/vehicles/' + vehicleId, admin, 'PUT', {
    registration_no: 'TR-001', vehicle_type: 'Coaster', capacity: 1, driver_name: 'Driver One', driver_phone: '03000000000',
  });
  assert.equal(rejectedCapacity.status, 409);
  assert.equal((await TransportVehicleModel.findOne({ vehicle_id: vehicleId }).lean())?.capacity, 2);

  const removeUsedPickup = await call('/transport/routes/' + routeId, admin, 'PUT', {
    name: 'North Route Revised', area: 'North Updated', monthly_fee: 2600, pickup_points: ['Market Stop'],
  });
  assert.equal(removeUsedPickup.status, 409, 'A pickup point in use by an active student cannot be removed.');

  const routeEdit = await call('/transport/routes/' + routeId, admin, 'PUT', {
    name: 'North Route Revised', area: 'North Updated', monthly_fee: 2600, pickup_points: ['Gate A', 'Market Stop', 'School Gate'],
  });
  assert.equal(routeEdit.status, 200, JSON.stringify(routeEdit.body));
  assert.equal((await TransportAssignmentModel.findOne({ assignment_id: first.body.assignment_id }).lean())?.route_name, 'North Route Revised');

  const originalAuditCreate = (AuditLogModel as any).create;
  (AuditLogModel as any).create = async () => { throw new Error('simulated transport audit failure'); };
  try {
    const failedRouteEdit = await call('/transport/routes/' + routeId, admin, 'PUT', {
      name: 'Should Roll Back', area: 'Changed', monthly_fee: 2700, pickup_points: ['Gate A', 'Market Stop'],
    });
    assert.equal(failedRouteEdit.status, 500);
    const failedVehicleEdit = await call('/transport/vehicles/' + vehicleId, admin, 'PUT', {
      registration_no: 'TR-001-CHANGED', vehicle_type: 'Coaster', capacity: 2, driver_name: 'Changed Driver', driver_phone: '',
    });
    assert.equal(failedVehicleEdit.status, 500);
  } finally {
    (AuditLogModel as any).create = originalAuditCreate;
  }
  const unchangedRoute = await TransportRouteModel.findOne({ route_id: routeId }).lean();
  const unchangedVehicle = await TransportVehicleModel.findOne({ vehicle_id: vehicleId }).lean();
  assert.equal(unchangedRoute?.name, 'North Route Revised');
  assert.equal(unchangedRoute?.area, 'North Updated');
  assert.equal(unchangedVehicle?.registration_no, 'TR-001');
  assert.equal(unchangedVehicle?.driver_name, 'Driver One');

  const cancel = await call('/transport/assignments/' + second.body.assignment_id + '/cancel', admin, 'POST', {});
  assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
  const reducedCapacity = await call('/transport/vehicles/' + vehicleId, admin, 'PUT', {
    registration_no: 'TR-001', vehicle_type: 'Coaster', capacity: 1, driver_name: 'Driver One', driver_phone: '03000000000',
  });
  assert.equal(reducedCapacity.status, 200, JSON.stringify(reducedCapacity.body));
  assert.equal(reducedCapacity.body.capacity, 1);
  const routeAfterCapacityEdit = await TransportRouteModel.findOne({ route_id: routeId }).lean();
  assert.equal(routeAfterCapacityEdit?.active_assignments_count, 1);
  assert.ok((routeAfterCapacityEdit?.capacity_revision || 0) >= 1, 'Capacity edits must write a route revision so concurrent reservations serialize.');

  const renamedVehicle = await call('/transport/vehicles/' + vehicleId, admin, 'PUT', {
    registration_no: 'TR-001-UPDATED', vehicle_type: 'Coaster', capacity: 1, driver_name: 'Driver One', driver_phone: '03000000000',
  });
  assert.equal(renamedVehicle.status, 200, JSON.stringify(renamedVehicle.body));
  assert.equal((await TransportRouteModel.findOne({ route_id: routeId }).lean())?.vehicle_label, 'TR-001-UPDATED');

  const invalidCapacity = await call('/transport/vehicles/' + vehicleId, admin, 'PUT', {
    registration_no: 'TR-001', vehicle_type: 'Coaster', capacity: 0, driver_name: 'Driver One', driver_phone: '',
  });
  assert.equal(invalidCapacity.status, 400);

  const concurrentVehicle = await call('/transport/vehicles', admin, 'POST', {
    registration_no: 'TR-002', vehicle_type: 'Van', capacity: 1, driver_name: 'Driver Two', driver_phone: '',
  });
  assert.equal(concurrentVehicle.status, 201);
  const concurrentRoute = await call('/transport/routes', admin, 'POST', {
    name: 'South Route', area: 'South', vehicle_id: concurrentVehicle.body.vehicle_id, monthly_fee: 1800, pickup_points: ['Bus Stop'],
  });
  assert.equal(concurrentRoute.status, 201);
  const simultaneous = await Promise.all([
    call('/transport/assignments', admin, 'POST', { student_id: students[2].record_id, route_id: concurrentRoute.body.route_id, pickup_point: 'Bus Stop' }),
    call('/transport/assignments', admin, 'POST', { student_id: students[3].record_id, route_id: concurrentRoute.body.route_id, pickup_point: 'Bus Stop' }),
  ]);
  assert.equal(simultaneous.filter(result => result.status === 201).length, 1, 'Only one concurrent reservation may consume the final seat.');
  assert.equal(simultaneous.filter(result => result.status === 409).length, 1);
  assert.equal((await TransportRouteModel.findOne({ route_id: concurrentRoute.body.route_id }).lean())?.active_assignments_count, 1);

  const overview = await call('/transport/overview', admin);
  assert.equal(overview.status, 200);
  assert.equal(overview.body.vehicles.length, 2);
  assert.equal(overview.body.routes.length, 2);
  assert.equal(overview.body.assignments.filter((row: any) => row.status === 'Active').length, 2);
});
