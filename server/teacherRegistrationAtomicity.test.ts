import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const routes = readFileSync(new URL('./routes.ts', import.meta.url), 'utf8');

test('public teacher signup creates teacher profile, pending user, and audit atomically', () => {
  const start = routes.indexOf("router.post('/auth/register-teacher'");
  const end = routes.indexOf('// Helper matching functions for parent-child verification', start);
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /doesMongoSupportTransactions\(\)/);
  assert.match(route, /mongoose\.startSession\(\)/);
  assert.match(route, /session\.withTransaction\(async \(\) =>/);
  assert.match(route, /const chosenSubject = sanitizePlainText\(subject \|\| specialization \|\| 'General', 120\)/);
  assert.match(route, /const chosenSpec = sanitizePlainText\(specialization \|\| subject \|\| '', 120\)/);
  assert.match(route, /TeacherModel\.create\(\[[\s\S]*status: 'Pending'[\s\S]*\]\s*,\s*\{ session \}\)/);
  assert.match(route, /UserModel\.create\(\[[\s\S]*role: 'teacher'[\s\S]*status: 'pending'[\s\S]*\]\s*,\s*\{ session \}\)/);
  assert.match(route, /recordMongoAudit\([\s\S]*'Teacher Signup Requested'[\s\S]*session\s*\)/);
  assert.match(route, /finally \{[\s\S]*await session\.endSession\(\)/);
  assert.match(route, /status\(503\)[\s\S]*transaction support/);
  assert.doesNotMatch(route, /AuditLogModel\.create\(/);
  const transactionEnd = route.indexOf('await session.endSession()');
  const notification = route.indexOf('await NotificationModel.create(');
  assert.ok(notification > transactionEnd, 'admin notification must happen after the account transaction');
});
