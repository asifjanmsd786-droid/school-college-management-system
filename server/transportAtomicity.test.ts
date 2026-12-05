import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const routes = readFileSync(new URL('./transportRoutes.ts', import.meta.url), 'utf8');
const models = readFileSync(new URL('./models/Transport.ts', import.meta.url), 'utf8');
const adminUi = readFileSync(new URL('../src/components/AdminTransportManagement.tsx', import.meta.url), 'utf8');

test('transport endpoints require an authenticated administrator', () => {
  assert.match(routes, /transportRouter\.use\(authenticateToken,\s*requireRole\(\['super_admin',\s*'admin'\]\)\)/);
});

test('transport assignment validates the active student, route and pickup point before reserving capacity', () => {
  const start = routes.indexOf("transportRouter.post('/assignments'");
  const end = routes.indexOf("transportRouter.post('/assignments/:id/cancel'", start);
  assert.ok(start >= 0 && end > start, 'transport assignment route must exist');
  const route = routes.slice(start, end);
  const student = route.indexOf("StudentModel.findOne");
  const active = route.indexOf("student.academic_status!=='Active'");
  const routeLookup = route.indexOf("TransportRouteModel.findOne");
  const pickup = route.indexOf("!route.pickup_points.includes(point)");
  const reserve = route.indexOf("TransportRouteModel.findOneAndUpdate");
  assert.ok(student >= 0 && active > student, 'student must be resolved and verified active');
  assert.ok(routeLookup > active && pickup > routeLookup, 'active route and pickup point must be checked');
  assert.ok(reserve > pickup, 'capacity must not be reserved before input ownership/route validation');
});

test('transport capacity reservation, assignment creation and audit are one transaction', () => {
  const start = routes.indexOf("transportRouter.post('/assignments'");
  const end = routes.indexOf("transportRouter.post('/assignments/:id/cancel'", start);
  const route = routes.slice(start, end);
  assert.match(route, /session\.withTransaction\(async\(\)=>/);
  assert.match(route, /active_assignments_count:\{\$lt:vehicle\.capacity\}/);
  assert.match(route, /\$inc:\{active_assignments_count:1\}/);
  assert.match(route, /TransportAssignmentModel\.create\(\[[\s\S]*\],\{session\}\)/);
  assert.match(route, /await audit\(session,req,'TRANSPORT_STUDENT_ASSIGNED'/);
  assert.match(route, /finally\{await session\.endSession\(\)\}/);
});

test('a student can have at most one active transport assignment', () => {
  assert.match(models, /AssignmentSchema\.index\(\{student_id:1,status:1\},\{unique:true,partialFilterExpression:\{status:'Active'\}\}\)/);
});

test('one active route per vehicle keeps route capacity equal to vehicle occupancy', () => {
  assert.match(models, /RouteSchema\.index\(\{vehicle_id:1\},\{unique:true,partialFilterExpression:\{active:true\},name:'uniq_active_vehicle_route'\}\)/);
});

test('transport cancellation and route capacity decrement are atomic', () => {
  const start = routes.indexOf("transportRouter.post('/assignments/:id/cancel'");
  assert.ok(start >= 0, 'transport cancellation route must exist');
  const route = routes.slice(start);
  assert.match(route, /session\.withTransaction\(async\(\)=>/);
  assert.match(route, /status:'Active'/);
  assert.match(route, /\$set:\{status:'Inactive'\}/);
  assert.match(route, /active_assignments_count:\{\$gt:0\}/);
  assert.match(route, /\$inc:\{active_assignments_count:-1\}/);
  assert.match(route, /await audit\(session,req,'TRANSPORT_ASSIGNMENT_CANCELLED'/);
});

test('transport admin UI lists unassigned vehicles and exposes a manual refresh action', () => {
  assert.match(adminUi, /Vehicle register/);
  assert.match(adminUi, /assignedRoute\?\.name\|\|<span className="text-slate-400">Not assigned<\/span>/);
  assert.match(adminUi, /Refresh records/);
  assert.match(adminUi, /disabled=\{loading\|\|saving\}/);
});

test('transport assignment UI excludes routes that have reached seat capacity', () => {
  assert.match(adminUi, /const availableRoutes=data\.routes\.filter/);
  assert.match(adminUi, /\(r\.active_assignments_count\|\|0\)<assignedVehicle\.capacity/);
  assert.match(adminUi, /availableRoutes\.map\(r=>/);
  assert.match(adminUi, /No routes have available seats/);
});

test('transport admin UI displays route seat occupancy and validates non-negative fees', () => {
  assert.match(adminUi, /active_assignments_count\|\|0/);
  assert.match(adminUi, /\{occupied\} \/ \{v\?\.capacity\?\?'—'\}/);
  assert.match(adminUi, /type=\{key==='monthly_fee'\?'number':'text'\} min=\{key==='monthly_fee'\?0:undefined\}/);
});

test('route updates validate fields and persist the update with an audit entry in one transaction', () => {
  const start = routes.indexOf("transportRouter.put('/routes/:id'");
  const end = routes.indexOf("transportRouter.post('/assignments'", start);
  assert.ok(start >= 0 && end > start, 'route update endpoint must exist');
  const route = routes.slice(start, end);
  assert.match(route, /Number\.isFinite\(fee\)\|\|fee<0/);
  assert.match(route, /\$set:\{name,area,pickup_points:points,monthly_fee:fee\}/);
  assert.match(route, /runValidators:true,session/);
  assert.match(route, /session\.withTransaction\(async\(\)=>/);
  assert.match(route, /await audit\(session,req,'TRANSPORT_ROUTE_UPDATED'/);
  assert.match(route, /finally\{await session\.endSession\(\)\}/);
});

test('transport API and admin UI expose route editing without changing vehicle assignment or capacity', () => {
  assert.match(readFileSync(new URL('../src/services/api.ts', import.meta.url), 'utf8'), /updateTransportRoute/);
  assert.match(adminUi, /Edit route/);
  assert.match(adminUi, /Save route changes/);
  assert.match(adminUi, /api\.updateTransportRoute/);
});

test('vehicle updates preserve seat-capacity safety and write an audit entry atomically', () => {
  const start = routes.indexOf("transportRouter.put('/vehicles/:id'");
  const end = routes.indexOf("transportRouter.put('/routes/:id'", start);
  assert.ok(start >= 0 && end > start, 'vehicle update endpoint must exist');
  const route = routes.slice(start, end);
  assert.match(route, /Number\.isInteger\(capacity\).*capacity<1\|\|capacity>200/);
  assert.match(route, /route\.active_assignments_count\|\|0\)>capacity/);
  assert.match(route, /\$set:\{registration_no:registration,vehicle_type:type,driver_name:driver,driver_phone:phone,capacity\}/);
  assert.match(route, /runValidators:true,session/);
  assert.match(route, /await audit\(session,req,'TRANSPORT_VEHICLE_UPDATED'/);
  assert.match(route, /session\.withTransaction\(async\(\)=>/);
});

test('transport API and admin UI expose vehicle editing', () => {
  assert.match(readFileSync(new URL('../src/services/api.ts', import.meta.url), 'utf8'), /updateTransportVehicle/);
  assert.match(adminUi, /Edit vehicle/);
  assert.match(adminUi, /Save vehicle changes/);
  assert.match(adminUi, /api\.updateTransportVehicle/);
});
