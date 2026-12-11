import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const routes = readFileSync(new URL('./transportRoutes.ts', import.meta.url), 'utf8');
const models = readFileSync(new URL('./models/Transport.ts', import.meta.url), 'utf8');

test('transport endpoints require an authenticated administrator', () => {
  assert.match(routes, /transportRouter\.use\(authenticateToken,\s*requireRole\(\['super_admin',\s*'admin'\]\)\)/);
});

test('transport assignment validates active student, route and pickup point before acquiring the vehicle lock', () => {
  const start = routes.indexOf("transportRouter.post('/assignments'");
  const end = routes.indexOf("transportRouter.post('/assignments/:id/cancel'", start);
  assert.ok(start >= 0 && end > start, 'transport assignment route must exist');
  const route = routes.slice(start, end);
  const student = route.indexOf('StudentModel.findOne');
  const active = route.indexOf("student.academic_status!=='Active'");
  const routeLookup = route.indexOf('TransportRouteModel.findOne');
  const pickup = route.indexOf('!route.pickup_points.includes(point)');
  const lock = route.indexOf('TransportVehicleModel.findOneAndUpdate');
  assert.ok(student >= 0 && active > student, 'student must be resolved and verified active');
  assert.ok(routeLookup > active && pickup > routeLookup, 'active route and pickup point must be checked');
  assert.ok(lock > pickup, 'shared vehicle capacity lock must only be acquired after input validation');
});

test('capacity reservations count occupancy across every active route sharing the vehicle', () => {
  const start = routes.indexOf("transportRouter.post('/assignments'");
  const end = routes.indexOf("transportRouter.post('/assignments/:id/cancel'", start);
  const route = routes.slice(start, end);
  assert.match(route, /session\.withTransaction\(async\(\)=>/);
  assert.match(route, /\$inc:\{capacity_lock:1\}/);
  assert.match(route, /TransportRouteModel\.find\(\{vehicle_id:vehicle\.vehicle_id,active:true\}\)/);
  assert.match(route, /TransportAssignmentModel\.countDocuments\(\{[\s\S]*route_id:\{\$in:vehicleRouteIds\},status:'Active'/);
  assert.match(route, /occupied>=vehicle\.capacity/);
  assert.match(route, /TransportAssignmentModel\.create\(\[[\s\S]*\],\{session\}\)/);
  assert.match(route, /await audit\(session,req,'TRANSPORT_STUDENT_ASSIGNED'/);
  assert.match(route, /finally\\s*\\{\\s*await\\s+session\\.endSession\\(\\)\\s*;\\s*\\}/);
});

test('multiple active routes may share a vehicle and one student has at most one active assignment', () => {
  assert.match(models, /capacity_lock:\{type:Number,min:0,default:0\}/);
  assert.doesNotMatch(models, /uniq_active_vehicle_route/);
  assert.match(models, /AssignmentSchema\.index\(\{student_id:1,status:1\},\{unique:true,partialFilterExpression:\{status:'Active'\}\}\)/);
});

test('capacity lock is hidden from the administrator overview response', () => {
  assert.match(routes, /TransportVehicleModel\.find\(\{active:true\}\)\.select\('-capacity_lock'\)/);
});

test('transport cancellation serializes through the same vehicle lock and reconciles route occupancy atomically', () => {
  const start = routes.indexOf("transportRouter.post('/assignments/:id/cancel'");
  assert.ok(start >= 0, 'transport cancellation route must exist');
  const route = routes.slice(start);
  assert.match(route, /session\.withTransaction\(async\(\)=>/);
  assert.match(route, /findOneAndUpdate\([\s\S]*\$inc:\{capacity_lock:1\}/);
  assert.match(route, /\$set:\{status:'Inactive'\}/);
  assert.match(route, /TransportAssignmentModel\.countDocuments\(\{[\s\S]*status:'Active'/);
  assert.match(route, /active_assignments_count:routeActiveCount/);
  assert.match(route, /await audit\(session,req,'TRANSPORT_ASSIGNMENT_CANCELLED'/);
});
