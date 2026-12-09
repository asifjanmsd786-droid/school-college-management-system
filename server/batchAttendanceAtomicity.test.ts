import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const routes = readFileSync(new URL('./routes.ts', import.meta.url), 'utf8');

test('batch attendance validates all entries and teacher scopes before opening a transaction', () => {
  const start = routes.indexOf("router.post('/attendance/batch'");
  const end = routes.indexOf("\n});", start);
  assert.ok(start >= 0 && end > start, 'batch attendance route must exist');
  const route = routes.slice(start, end);
  const validation = route.indexOf('for (const rec of records)');
  const scopeCheck = route.indexOf("req.user?.role === 'teacher'");
  const capabilityCheck = route.indexOf('doesMongoSupportTransactions()');
  const sessionStart = route.indexOf('mongoose.startSession()');
  assert.ok(validation >= 0 && scopeCheck > validation, 'input and teacher scope checks must run');
  assert.ok(capabilityCheck > scopeCheck, 'transaction support check must follow authorization checks');
  assert.ok(sessionStart > capabilityCheck, 'session must not start before transaction support is confirmed');
  assert.match(route, /status\(503\)[\s\S]*replica-set or sharded-cluster transaction support/);
});

test('batch attendance writes every correction and audit record in one transaction', () => {
  const start = routes.indexOf("router.post('/attendance/batch'");
  const end = routes.indexOf("\n});", start);
  const route = routes.slice(start, end);
  assert.match(route, /session\.withTransaction\(async \(\) =>/);
  assert.match(route, /AttendanceModel\.findByIdAndUpdate\([\s\S]*\{ returnDocument: 'after', session \}/);
  assert.match(route, /AttendanceModel\.findOneAndUpdate\([\s\S]*\{ upsert: true, returnDocument: 'after', session \}/);
  assert.match(route, /recordMongoAudit\([\s\S]*'Marked Class Attendance'[\s\S]*session\s*\)/);
  assert.match(route, /finally \{[\s\S]*await session\.endSession\(\)/);
});

test('batch attendance rejects duplicate student aliases before opening a transaction', () => {
  const start = routes.indexOf("router.post('/attendance/batch'");
  const end = routes.indexOf("\n});", start);
  const route = routes.slice(start, end);
  assert.match(route, /const seenStudentIds = new Set<string>\(\)/);
  assert.match(route, /seenStudentIds\.has\(canonicalStudentId\)/);
  assert.ok(route.indexOf('seenStudentIds.has(canonicalStudentId)') < route.indexOf('mongoose.startSession()'));
});

test('teacher batch attendance revalidates active students and live teacher assignments inside the transaction', () => {
  const start = routes.indexOf("router.post('/attendance/batch'");
  const end = routes.indexOf("router.get('/attendance/student/:studentId'", start);
  const route = routes.slice(start, end);
  assert.match(route, /studentDoc\.academic_status !== 'Active'/);
  assert.match(route, /getAuthenticatedTeacherMongo\(req, session\)/);
  assert.match(route, /StudentModel\.findOne\([\s\S]*academic_status: 'Active'[\s\S]*\)\.session\(session\)\.lean\(\)/);
  assert.match(route, /isTeacherAssignedToClassSection\(\s*liveTeacher\.classes/);
});
