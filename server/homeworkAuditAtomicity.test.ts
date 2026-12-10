import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const routes = readFileSync(new URL('./routes.ts', import.meta.url), 'utf8');

test('teacher homework creation commits the assignment and audit event together', () => {
  const start = routes.indexOf("router.post('/teacher/homework'");
  const end = routes.indexOf("router.delete('/teacher/homework/:id'", start);
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /doesMongoSupportTransactions\(\)/);
  assert.match(route, /session\.withTransaction\(async \(\) =>/);
  assert.match(route, /getLiveHomeworkTeacherContext\(req, session\)/);
  assert.match(route, /canAssignTeacherHomework\([\s\S]*session\s*\)/);
  assert.match(route, /HomeworkModel\.create\(\[[\s\S]*\], \{ session \}\)/);
  assert.match(route, /recordMongoAudit\([\s\S]*'Created Homework Assignment'[\s\S]*session\s*\)/);
  assert.match(route, /dueDateIsValid/);
  assert.match(route, /Total marks must be a positive number/);
  assert.match(route, /instructions: sanitizePlainText\(instructions, 2000\)/);
});

test('teacher homework deletion commits the delete and audit event together', () => {
  const start = routes.indexOf("router.delete('/teacher/homework/:id'");
  const end = routes.indexOf('// Private student/parent homework feed', start);
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /doesMongoSupportTransactions\(\)/);
  assert.match(route, /session\.withTransaction\(async \(\) =>/);
  assert.match(route, /getLiveHomeworkTeacherContext\(req, session\)/);
  assert.match(route, /canAssignTeacherHomework\([\s\S]*session\s*\)/);
  assert.match(route, /HomeworkModel\.findOneAndDelete\([\s\S]*\{ session \}\)/);
  assert.match(route, /recordMongoAudit\([\s\S]*'Deleted Homework Assignment'[\s\S]*session\s*\)/);
  assert.match(route, /HomeworkSubmissionModel\.exists\([\s\S]*homework_id:[\s\S]*\)\.session\(session\)/);
  assert.match(route, /cannot be deleted\. Keep the record to preserve student work/);
});
