import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const routes = readFileSync(new URL('./routes.ts', import.meta.url), 'utf8');
const portal = readFileSync(new URL('../src/components/TeacherPortal.tsx', import.meta.url), 'utf8');
const api = readFileSync(new URL('../src/services/api.ts', import.meta.url), 'utf8');

const contextStart = routes.indexOf('async function getLiveHomeworkTeacherContext(');
const contextEnd = routes.indexOf("router.get('/student/homework/submissions/mine'", contextStart);
assert.ok(contextStart >= 0 && contextEnd > contextStart);
const teacherContext = routes.slice(contextStart, contextEnd);

const scopeStart = routes.indexOf("router.get('/teacher/homework/assignment-scopes'");
const scopeEnd = routes.indexOf("router.get('/teacher/homework'", scopeStart);
assert.ok(scopeStart >= 0 && scopeEnd > scopeStart);
const scopeRoute = routes.slice(scopeStart, scopeEnd);

const createStart = routes.indexOf("router.post('/teacher/homework'");
const createEnd = routes.indexOf("router.delete('/teacher/homework/:id'", createStart);
assert.ok(createStart >= 0 && createEnd > createStart);
const createRoute = routes.slice(createStart, createEnd);

test('live teacher context merges classes from canonical assignment records before scope checks', () => {
  assert.match(teacherContext, /TeacherAssignmentModel\.find\(\{\s*teacher_id: \{ \$in: teacherIds \}/);
  assert.match(teacherContext, /assignmentQuery\.session\(session\)/);
  assert.match(teacherContext, /const mergedClasses = \[\.\.\.\(teacher\.classes \|\| \[\]\)\]/);
  assert.match(teacherContext, /teacher\.classes = mergedClasses/);
});

test('teacher homework scope endpoint returns only the authenticated teacher assignment records', () => {
  assert.match(scopeRoute, /authenticateToken, requireExactRole\(\['teacher'\]\)/);
  assert.match(scopeRoute, /getLiveHomeworkTeacherContext\(req\)/);
  assert.match(scopeRoute, /getTeacherPanelAssignmentScopes\(context\.teacherIds, context\.teacher\)/);
  assert.doesNotMatch(scopeRoute, /getTeacherAssignmentScopes\(context\.teacherIds\)/);
  assert.match(scopeRoute, /Cache-Control', 'private, no-store'/);
  assert.match(scopeRoute, /class_name: scope\.class_name\.trim\(\)/);
  assert.match(scopeRoute, /section: scope\.section\.trim\(\)/);
  assert.match(scopeRoute, /subject: scope\.subject\.trim\(\)/);
});

test('homework creation still enforces server-side class, section and subject authorization', () => {
  assert.match(createRoute, /getLiveHomeworkTeacherContext\(req\)/);
  assert.match(createRoute, /getTeacherPanelAssignmentScopes\(teacherIds, teacher\)/);
  assert.match(createRoute, /canAssignTeacherHomework\([\s\S]*assignmentScopes\s*\)/);
  assert.match(createRoute, /Access denied: Homework must match your assigned class, section, and subject/);
});

test('homework list, delete, submission review and creation share the merged teacher assignment scopes', () => {
  const homeworkRoutesStart = routes.indexOf("router.get('/teacher/homework'");
  const homeworkRoutesEnd = routes.indexOf("// 20.8 Teacher AI Assistant Query", homeworkRoutesStart);
  const homeworkRoutes = routes.slice(homeworkRoutesStart, homeworkRoutesEnd);
  assert.ok(homeworkRoutesStart >= 0 && homeworkRoutesEnd > homeworkRoutesStart);
  assert.match(homeworkRoutes, /getTeacherPanelAssignmentScopes\(teacherIds, teacher\)/);
  assert.match(homeworkRoutes, /getTeacherPanelAssignmentScopes\(teacherIds, teacher, session\)/);
  assert.match(routes, /Section authorization also checks the teacher profile's class list/);
  assert.match(routes, /teacher\.classes = mergedClasses/);
  assert.doesNotMatch(homeworkRoutes, /getTeacherAssignmentScopes\(teacherIds(?:, session)?\)/);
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

test('teacher panel refreshes canonical class and homework assignment scopes while open', () => {
  const pollingStart = portal.indexOf('useVisiblePolling(async () =>');
  const pollingEnd = portal.indexOf('}, 10000, Boolean(user && user.role === \'teacher\'));', pollingStart);
  assert.ok(pollingStart >= 0 && pollingEnd > pollingStart);
  const polling = portal.slice(pollingStart, pollingEnd);
  assert.match(polling, /api\.getTeacherClasses\(\)/);
  assert.match(polling, /api\.getTeacherHomeworkAssignmentScopes\(\)/);
  assert.match(polling, /setAssignedClasses\(nextClasses\)/);
  assert.match(polling, /setHomeworkScopes\(nextScopes\)/);
  assert.match(polling, /currentScopeStillAssigned/);
});
