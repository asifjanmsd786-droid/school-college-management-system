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
