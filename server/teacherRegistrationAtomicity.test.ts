import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const routes = readFileSync(new URL('./routes.ts', import.meta.url), 'utf8');
const userModel = readFileSync(new URL('./models/User.ts', import.meta.url), 'utf8');
const phoneIndexMigration = readFileSync(new URL('../scripts/ensure-user-phone-unique-index.ts', import.meta.url), 'utf8');

test('public teacher signup creates teacher profile, pending user, and audit atomically', () => {
  const start = routes.indexOf("router.post('/auth/register-teacher'");
  const end = routes.indexOf('// Helper matching functions for parent-child verification', start);
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /doesMongoSupportTransactions\(\)/);
  assert.match(route, /mongoose\.startSession\(\)/);
  assert.match(route, /session\.withTransaction\(async \(\) =>/);
  assert.match(route, /TeacherModel\.create\(\[[\s\S]*status: 'Pending'[\s\S]*\]\s*,\s*\{ session \}\)/);
  assert.match(route, /const chosenSubject = sanitizePlainText\(subject \|\| specialization \|\| 'General', 120\)/);
  assert.match(route, /const chosenSpec = sanitizePlainText\(specialization \|\| subject \|\| '', 120\)/);
  assert.match(route, /UserModel\.create\(\[[\s\S]*role: 'teacher'[\s\S]*status: 'pending'[\s\S]*\]\s*,\s*\{ session \}\)/);
  assert.match(route, /recordMongoAudit\([\s\S]*'Teacher Signup Requested'[\s\S]*session\s*\)/);
  assert.match(route, /finally \{[\s\S]*await session\.endSession\(\)/);
  assert.match(route, /status\(503\)[\s\S]*transaction support/);
  assert.doesNotMatch(route, /AuditLogModel\.create\(/);
  const transactionEnd = route.indexOf('await session.endSession()');
  const notification = route.indexOf('await NotificationModel.create(');
  assert.ok(notification > transactionEnd, 'admin notification must happen after the account transaction');
});


test('teacher signup handles database-level duplicate phone conflicts as HTTP 409', () => {
  const start = routes.indexOf("router.post('/auth/register-teacher'");
  const end = routes.indexOf('// Helper matching functions for parent-child verification', start);
  const route = routes.slice(start, end);
  assert.match(route, /if \(err\?\.code === 11000\)/);
  assert.match(route, /status\(409\)/);
  assert.match(route, /existingPhone = await UserModel\.findOne\(\{ phone: cleanPhone \}\)/);
  assert.match(userModel, /phone:\s*\{[\s\S]*default: ''/);
});

test('phone uniqueness rollout is an explicit dry-run-first migration and refuses existing duplicates', () => {
  assert.match(phoneIndexMigration, /UserModel\.aggregate/);
  assert.match(phoneIndexMigration, /\$trim/);
  assert.match(phoneIndexMigration, /nonCanonicalPhones/);
  assert.match(phoneIndexMigration, /leading\/trailing whitespace/);
  assert.match(phoneIndexMigration, /never edits or deletes account records/);
  assert.match(phoneIndexMigration, /count: \{ \$gt: 1 \}/);
  assert.match(phoneIndexMigration, /if \(duplicateGroups\.length\)/);
  assert.match(phoneIndexMigration, /else if \(!apply\)/);
  assert.match(phoneIndexMigration, /process\.argv\.includes\('--apply'\)/);
  assert.match(phoneIndexMigration, /unique: true/);
  assert.match(phoneIndexMigration, /partialFilterExpression/);
});
