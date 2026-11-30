import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const routes = readFileSync(new URL('./routes.ts', import.meta.url), 'utf8');

test('public student signup atomically creates user, student, enrollment, and audit', () => {
  const start = routes.indexOf("router.post('/auth/register-student'");
  const end = routes.indexOf('// Parent self-signup', start);
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /doesMongoSupportTransactions\(\)/);
  assert.match(route, /mongoose\.startSession\(\)/);
  assert.match(route, /session\.withTransaction\(async \(\) =>/);
  assert.match(route, /UserModel\.create\(\[[\s\S]*role: 'student'[\s\S]*\]\s*,\s*\{ session \}\)/);
  assert.match(route, /StudentModel\.create\(\[[\s\S]*admission_no,[\s\S]*roll_no,[\s\S]*\]\s*,\s*\{ session \}\)/);
  assert.match(route, /EnrollmentModel\.create\(\[[\s\S]*active_enrollment_key:[\s\S]*\]\s*,\s*\{ session \}\)/);
  assert.match(route, /enrollment_date: admissionDate/);
  assert.match(route, /recordMongoAudit\([\s\S]*'Student Account Registered'[\s\S]*session\s*\)/);
  assert.match(route, /finally \{[\s\S]*await session\.endSession\(\)/);
  assert.match(route, /status\(503\)[\s\S]*transaction support/);
  assert.doesNotMatch(route, /UserModel\.deleteOne\(/);
  assert.doesNotMatch(route, /EnrollmentModel\.create\([\s\S]*\.catch\(\(\) => \{\}\)/);
});


test('student signup retries admission and roll-number unique-index races without partial records', () => {
  const start = routes.indexOf("router.post('/auth/register-student'");
  const end = routes.indexOf('// Parent self-signup', start);
  const route = routes.slice(start, end);
  assert.match(route, /let duplicateNumberRetries = 0/);
  assert.match(route, /while \(true\) \{[\s\S]*session\.withTransaction/);
  assert.match(route, /createdUser = null;[\s\S]*createdStudent = null;/);
  assert.match(route, /err\?\.keyPattern\?\.admission_no/);
  assert.match(route, /err\?\.keyPattern\?\.roll_no/);
  assert.match(route, /duplicateNumberRetries < 3/);
  assert.match(route, /continue;/);
});


test('student signup requires a valid non-future date of birth instead of storing a placeholder', () => {
  const start = routes.indexOf("router.post('/auth/register-student'");
  const end = routes.indexOf('// Parent self-signup', start);
  const route = routes.slice(start, end);
  assert.match(route, /!dob/);
  assert.match(route, /const cleanDob = sanitizePlainText\(dob, 20\)/);
  assert.match(route, /\^\\d\{4\}-\\d\{2\}-\\d\{2\}\$/);
  assert.match(route, /parsedDob\.getTime\(\) > Date\.now\(\)/);
  assert.doesNotMatch(route, /'2010-01-01'/);
});
