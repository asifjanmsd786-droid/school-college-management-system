import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const portal = readFileSync(new URL('../src/components/TeacherPortal.tsx', import.meta.url), 'utf8');

test('teacher task status failures are visible instead of silently ignored', () => {
  const start = portal.indexOf('const handleUpdateTaskStatus =');
  const end = portal.indexOf('const handleCreateHomework =', start);
  assert.ok(start >= 0 && end > start);
  const handler = portal.slice(start, end);
  assert.match(handler, /catch \(error: unknown\)/);
  assert.match(handler, /setPortalError\(error instanceof Error \? error\.message/);
  assert.doesNotMatch(handler, /catch \{\s*\/\/ safe fallback/);
});

test('homework delete reports both successful deletion and failed requests', () => {
  const start = portal.indexOf('const handleDeleteHomework =');
  const end = portal.indexOf('const handleLoadHomeworkSubmissions =', start);
  assert.ok(start >= 0 && end > start);
  const handler = portal.slice(start, end);
  assert.match(handler, /setHomeworkMsg\(\{ type: 'success', text: 'Homework deleted successfully\.' \}\)/);
  assert.match(handler, /catch \(error: unknown\)/);
  assert.match(handler, /type: 'error'/);
  assert.doesNotMatch(handler, /catch \{\s*\/\/ safe fallback/);
});

test('student loading and notification failures are surfaced to the teacher', () => {
  const loadStart = portal.indexOf('const loadStudents =');
  const loadEnd = portal.indexOf('const loadAttendance =', loadStart);
  assert.ok(loadStart >= 0 && loadEnd > loadStart);
  assert.match(portal.slice(loadStart, loadEnd), /setPortalError\(error instanceof Error/);
  const notificationStart = portal.indexOf('const handleMarkNotifRead =');
  const notificationEnd = portal.indexOf('// Send Query to Teacher AI Assistant', notificationStart);
  assert.ok(notificationStart >= 0 && notificationEnd > notificationStart);
  const notificationHandlers = portal.slice(notificationStart, notificationEnd);
  assert.equal((notificationHandlers.match(/setPortalError\(/g) || []).length, 2);
  assert.doesNotMatch(notificationHandlers, /console\.warn\('Mark/);
});
