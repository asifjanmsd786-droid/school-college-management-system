import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const routes = readFileSync(new URL('./routes.ts', import.meta.url), 'utf8');
const portal = readFileSync(new URL('../src/components/TeacherPortal.tsx', import.meta.url), 'utf8');
const api = readFileSync(new URL('../src/services/api.ts', import.meta.url), 'utf8');

const scopeStart = routes.indexOf("router.get('/teacher/homework/assignment-scopes'");
const scopeEnd = routes.indexOf("router.get('/teacher/homework'", scopeStart);
assert.ok(scopeStart >= 0 && scopeEnd > scopeStart);
const scopeRoute = routes.slice(scopeStart, scopeEnd);

const createStart = routes.indexOf("router.post('/teacher/homework'");
const createEnd = routes.indexOf("router.delete('/teacher/homework/:id'", createStart);
assert.ok(createStart >= 0 && createEnd > createStart);
const createRoute = routes.slice(createStart, createEnd);

test('teacher homework scope endpoint returns only the authenticated teacher assignment records', () => {
  assert.match(scopeRoute, /authenticateToken, requireExactRole\(\['teacher'\]\)/);
  assert.match(scopeRoute, /getLiveHomeworkTeacherContext\(req\)/);
  assert.match(scopeRoute, /getTeacherAssignmentScopes\(context\.teacherIds\)/);
  assert.match(scopeRoute, /Cache-Control', 'private, no-store'/);
  assert.match(scopeRoute, /class_name: scope\.class_name\.trim\(\)/);
  assert.match(scopeRoute, /section: scope\.section\.trim\(\)/);
  assert.match(scopeRoute, /subject: scope\.subject\.trim\(\)/);
});

test('homework creation still enforces server-side class, section and subject authorization', () => {
  assert.match(createRoute, /getLiveHomeworkTeacherContext\(req\)/);
  assert.match(createRoute, /canAssignTeacherHomework\(/);
  assert.match(createRoute, /Access denied: Homework must match your assigned class, section, and subject/);
});

test('teacher homework form uses only the returned assigned class, section and subject options', () => {
  assert.match(api, /getTeacherHomeworkAssignmentScopes:\s*\(\)\s*=>\s*request<\{ scopes:/);
  assert.match(portal, /api\.getTeacherHomeworkAssignmentScopes\(\)/);
  assert.match(portal, /setHomeworkScopes\(Array\.isArray\(homeworkScopesRes\?\.scopes\)/);
  assert.match(portal, /homeworkClassOptions\.map\(className/);
  assert.match(portal, /homeworkSectionOptions\.map\(section/);
  assert.match(portal, /homeworkSubjectOptions\.map\(subject/);
  assert.doesNotMatch(portal, /<option value="A">Section A<\/option>/);
  assert.doesNotMatch(portal, /<option value="B">Section B<\/option>/);
  assert.doesNotMatch(portal, /<option value="C">Section C<\/option>/);
});
