import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const routes = readFileSync(new URL('./routes.ts', import.meta.url), 'utf8');

test('student leave request submission checks transaction capability before opening a session', () => {
  const start = routes.indexOf("router.post('/student/leave-requests'");
  const end = routes.indexOf("router.get('/student/leave-requests/mine'", start);
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  const capability = route.indexOf('doesMongoSupportTransactions()');
  const session = route.indexOf('mongoose.startSession()');
  assert.ok(capability >= 0 && capability < session);
  assert.match(route, /status\(503\)[\s\S]*Leave request submission requires MongoDB transaction support/);
  assert.match(route, /recordMongoAudit\([\s\S]*'Submitted Leave Request'[\s\S]*session\s*\)/);
});

test('teacher leave review checks transaction capability before opening a session', () => {
  const start = routes.indexOf("router.patch('/teacher/leave-requests/:id/review'");
  const end = routes.indexOf('// 20.8 Teacher AI Assistant Query', start);
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  const capability = route.indexOf('doesMongoSupportTransactions()');
  const session = route.indexOf('mongoose.startSession()');
  assert.ok(capability >= 0 && capability < session);
  assert.match(route, /status\(503\)[\s\S]*Leave request review requires MongoDB transaction support/);
  assert.match(route, /recordMongoAudit\([\s\S]*Leave Request[\s\S]*session\s*\)/);
});
