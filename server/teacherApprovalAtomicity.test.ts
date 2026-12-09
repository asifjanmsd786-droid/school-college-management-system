import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const routes = readFileSync(new URL('./routes.ts', import.meta.url), 'utf8');

function routeBetween(startMarker: string, endMarker: string): string {
  const start = routes.indexOf(startMarker);
  const end = routes.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `Expected route block: ${startMarker}`);
  return routes.slice(start, end);
}

test('teacher approval transitions user, profile, assignments, and audit in one transaction', () => {
  const route = routeBetween(
    "router.post('/admin/teacher-requests/:id/approve'",
    '// Reject teacher application'
  );
  assert.match(route, /doesMongoSupportTransactions\(\)/);
  assert.match(route, /mongoose\.startSession\(\)/);
  assert.match(route, /session\.withTransaction\(async \(\) =>/);
  assert.match(route, /UserModel\.findOne\(userQuery\)\.session\(session\)/);
  assert.match(route, /status:\s*'pending'/);
  assert.match(route, /UserModel\.findOneAndUpdate\([\s\S]*status:\s*'pending'[\s\S]*\{ new: true, session \}\)/);
  assert.match(route, /teacherDoc\.save\(\{ session \}\)/);
  assert.match(route, /TeacherAssignmentModel\.findOne\([\s\S]*\.session\(session\)/);
  assert.match(route, /TeacherAssignmentModel\.create\(\[[\s\S]*\], \{ session \}\)/);
  assert.match(route, /recordMongoAudit\([\s\S]*'Approved Teacher Application'[\s\S]*session\s*\)/);
  assert.match(route, /finally\s*\{\s*await session\.endSession\(\)/);
  const endTransaction = route.indexOf('await session.endSession()');
  const notification = route.indexOf('await NotificationModel.create(');
  assert.ok(notification > endTransaction, 'approval notification must be sent only after transaction completion');
  assert.doesNotMatch(route.slice(0, notification), /NotificationModel\.create\(/);
  assert.match(route, /TEACHER_REQUEST_NOT_PENDING/);
});

test('teacher rejection transitions user, profile, and audit atomically', () => {
  const route = routeBetween(
    "router.post('/admin/teacher-requests/:id/reject'",
    '// Admin Teacher Tasks / Responsibilities Management'
  );
  assert.match(route, /doesMongoSupportTransactions\(\)/);
  assert.match(route, /mongoose\.startSession\(\)/);
  assert.match(route, /session\.withTransaction\(async \(\) =>/);
  assert.match(route, /UserModel\.findOne\(userQuery\)\.session\(session\)/);
  assert.match(route, /UserModel\.findOneAndUpdate\([\s\S]*status:\s*'pending'[\s\S]*\{ new: true, session \}\)/);
  assert.match(route, /teacherDoc\.save\(\{ session \}\)/);
  assert.match(route, /recordMongoAudit\([\s\S]*'Rejected Teacher Application'[\s\S]*session\s*\)/);
  assert.match(route, /TEACHER_REQUEST_NOT_PENDING/);
  assert.match(route, /finally\s*\{\s*await session\.endSession\(\)/);
});
