import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const routes = readFileSync(new URL('./routes.ts', import.meta.url), 'utf8');

test('live QR attendance requires MongoDB transaction support before starting a session', () => {
  const start = routes.indexOf("router.post('/teacher/attendance/qr-checkin'");
  const end = routes.indexOf("router.post('/teacher/attendance'", start);
  assert.ok(start >= 0 && end > start, 'live QR attendance route must exist');
  const route = routes.slice(start, end);
  const capabilityCheck = route.indexOf('doesMongoSupportTransactions()');
  const sessionStart = route.indexOf('mongoose.startSession()');
  assert.ok(capabilityCheck >= 0, 'route must check transaction support');
  assert.ok(sessionStart > capabilityCheck, 'transaction support must be checked before session creation');
  assert.match(route, /status\(503\)[\s\S]*replica-set or sharded-cluster transaction support/);
});

test('live QR token consumption, attendance creation, and audit share one transaction', () => {
  const start = routes.indexOf("router.post('/teacher/attendance/qr-checkin'");
  const end = routes.indexOf("router.post('/teacher/attendance'", start);
  const route = routes.slice(start, end);
  assert.match(route, /activeSession\.withTransaction\(async \(\) =>/);
  assert.match(route, /QrAttendanceTokenModel\.findOneAndUpdate\([\s\S]*session/);
  assert.match(route, /AttendanceModel\.create\(\[[\s\S]*\]\s*,\s*\{ session: activeSession \}\)/);
  assert.match(route, /recordMongoAudit\([\s\S]*activeSession\s*\)/);
});

test('QR check-in revalidates active student and live teacher assignment before consuming the token', () => {
  const start = routes.indexOf("router.post('/teacher/attendance/qr-checkin'");
  const end = routes.indexOf("router.post('/teacher/attendance'", start);
  const route = routes.slice(start, end);
  assert.match(route, /getAuthenticatedTeacherMongo\(req, activeSession\)/);
  assert.match(route, /StudentModel\.findOne\([\s\S]*academic_status: 'Active'[\s\S]*\)\.session\(activeSession\)\.lean\(\)/);
  assert.ok(route.indexOf('currentStudent') < route.indexOf('QrAttendanceTokenModel.findOneAndUpdate'));
  assert.match(route, /isTeacherAssignedToClassSection\(liveTeacher\.classes/);
});
