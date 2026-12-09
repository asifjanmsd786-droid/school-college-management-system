import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const routes = readFileSync(new URL('./routes.ts', import.meta.url), 'utf8');

test('teacher class attendance requires transaction support before writing attendance', () => {
  const start = routes.indexOf("router.post('/teacher/attendance'");
  const end = routes.indexOf('// 20.6 Exam Results', start);
  assert.ok(start >= 0 && end > start, 'teacher attendance route must exist');
  const route = routes.slice(start, end);
  const capabilityCheck = route.indexOf('doesMongoSupportTransactions()');
  const sessionStart = route.indexOf('mongoose.startSession()');
  assert.ok(capabilityCheck >= 0, 'route must check MongoDB transaction support');
  assert.ok(sessionStart > capabilityCheck, 'transaction support must be checked before starting the session');
  assert.match(route, /status\(503\)[\s\S]*replica-set or sharded-cluster transaction support/);
});

test('teacher class attendance writes records and audit within the same transaction', () => {
  const start = routes.indexOf("router.post('/teacher/attendance'");
  const end = routes.indexOf('// 20.6 Exam Results', start);
  const route = routes.slice(start, end);
  assert.match(route, /session\.withTransaction\(async \(\) =>/);
  assert.match(route, /existingAtt\.save\(\{ session \}\)/);
  assert.match(route, /AttendanceModel\.create\(\[[\s\S]*\]\s*,\s*\{ session \}\)/);
  assert.match(route, /recordMongoAudit\([\s\S]*'Marked Class Attendance'[\s\S]*session\s*\)/);
  assert.match(route, /finally \{[\s\S]*await session\.endSession\(\)/);
});

test('teacher class attendance rejects duplicate student aliases before opening a transaction', () => {
  const start = routes.indexOf("router.post('/teacher/attendance'");
  const end = routes.indexOf('// 20.6 Exam Results', start);
  const route = routes.slice(start, end);
  assert.match(route, /const seenStudentIds = new Set<string>\(\)/);
  assert.match(route, /seenStudentIds\.has\(canonicalStudentId\)/);
  assert.ok(route.indexOf('seenStudentIds.has(canonicalStudentId)') < route.indexOf('mongoose.startSession()'));
});


test('teacher authorization never uses a stale JWT linked_id to widen assignment scope', () => {
  assert.doesNotMatch(routes, /teacher\.id,\s*req\.user\?\.linked_id/);
});

test('teacher full-profile access resolves self identity from the live active account', () => {
  const start = routes.indexOf("router.get('/teachers/:id'");
  const end = routes.indexOf("router.post('/teachers'", start);
  assert.ok(start >= 0 && end > start, 'teacher profile route must exist');
  const route = routes.slice(start, end);
  assert.match(route, /getAuthenticatedTeacherMongo\(req\)/);
  assert.doesNotMatch(route, /req\.user\.linked_id|req\.user\.email/);
});


test('notification scopes ignore stale JWT link claims and use live account ownership', () => {
  const start = routes.indexOf('async function resolveNotificationAllowedUserIds(');
  const end = routes.indexOf('function buildNotificationVisibilityFilter(', start);
  assert.ok(start >= 0 && end > start, 'notification scope resolver must exist');
  const resolver = routes.slice(start, end);
  assert.doesNotMatch(resolver, /user\.linked_id|user\.linked_student_ids/);
  assert.match(resolver, /findUserByAnyId\(user\.id\)/);
  assert.match(resolver, /getAuthenticatedStudentMongo\(user\)/);
  assert.match(resolver, /liveUser\.linked_id/);
  assert.match(resolver, /TeacherModel\.findOne/);
  assert.match(resolver, /getLinkedStudentIdsForParent\(user\)/);
});

test('notification list, unread count, mark-read and mark-all-read share the live scope resolver', () => {
  for (const route of [
    "router.get('/notifications'",
    "router.get('/notifications/unread-count'",
    "router.put('/notifications/:id/read'",
    "router.put('/notifications/mark-all-read'",
  ]) {
    const start = routes.indexOf(route);
    assert.ok(start >= 0, route + ' must exist');
    const body = routes.slice(start, routes.indexOf('\n});', start) + 4);
    assert.match(body, /resolveNotificationAllowedUserIds\(req\.user!\)/);
  }
});

test('teacher attendance revalidates active students and live teacher assignments inside the transaction', () => {
  const start = routes.indexOf("router.post('/teacher/attendance'");
  const end = routes.indexOf('// 20.6 Exam Results', start);
  const route = routes.slice(start, end);
  assert.match(route, /studentDoc\.academic_status !== 'Active'/);
  assert.match(route, /getAuthenticatedTeacherMongo\(req, session\)/);
  assert.match(route, /StudentModel\.findOne\([\s\S]*academic_status: 'Active'[\s\S]*\)\.session\(session\)\.lean\(\)/);
  assert.match(route, /isTeacherAssignedToClassSection\(liveTeacher\.classes/);
});

test('teacher attendance list filters records by authoritative assignment scopes without stale class-list precheck', () => {
  const start = routes.indexOf("router.get('/teacher/attendance'");
  const end = routes.indexOf("router.post('/teacher/attendance/qr-checkin'", start);
  assert.ok(start >= 0 && end > start, 'teacher attendance list route must exist');
  const route = routes.slice(start, end);
  assert.match(route, /getTeacherAssignmentScopes\(teacherIds\)/);
  assert.match(route, /isTeacherAssignedToClassSection\(assignedClasses, assignmentScopes/);
  assert.doesNotMatch(route, /isClassAssignedToTeacher\(assignedClasses, String\(class_name\)\)/);
});

test('teacher attendance batch class gate respects assignment rows even when profile class list is stale', () => {
  const start = routes.indexOf("router.post('/teacher/attendance'");
  const end = routes.indexOf('// 20.6 Exam Results', start);
  assert.ok(start >= 0 && end > start, 'teacher attendance batch route must exist');
  const route = routes.slice(start, end);
  assert.match(route, /assignmentScopes\.length === 0/);
  assert.match(route, /assignmentScopes\.some\(scope =>[\s\S]*isTeacherAssignedToClassSection/);
});

test('shared attendance endpoint applies teacher assignment filtering without legacy class-list gate', () => {
  const start = routes.indexOf("router.get('/attendance'");
  const end = routes.indexOf("router.get('/attendance/student/:studentId'", start);
  assert.ok(start >= 0 && end > start, 'shared attendance route must exist');
  const route = routes.slice(start, end);
  assert.match(route, /getTeacherAssignmentScopes\(teacherIds\)/);
  assert.match(route, /isTeacherAssignedToClassSection\([\s\S]*assignmentScopes/);
  assert.doesNotMatch(route, /isClassAssignedToTeacher\(assignedClasses, String\(class_name\)\)/);
});


test('teacher exam visibility uses current assignment scopes instead of stale profile classes', () => {
  const start = routes.indexOf("router.get('/teacher/exams'");
  const end = routes.indexOf("router.get('/teacher/results'", start);
  assert.ok(start >= 0 && end > start, 'teacher exams route must exist');
  const route = routes.slice(start, end);
  assert.match(route, /getTeacherAssignmentScopes\(teacherIds\)/);
  assert.match(route, /canAccessExamClass/);
  assert.match(route, /isTeacherAssignedToClassSection\(assignedClasses, assignmentScopes/);
  assert.match(route, /hasAnyCurrentAssignment/);
  assert.doesNotMatch(route, /ex\.classes\.some\(\(c: string\) => isClassAssignedToTeacher\(assignedClasses, c\)\)/);
});


test('teacher timetable visibility requires a matching live class, section and subject assignment', () => {
  const start = routes.indexOf("router.get('/teacher/timetable'");
  const end = routes.indexOf('// 20.71 Teacher Tasks & Responsibilities', start);
  assert.ok(start >= 0 && end > start, 'teacher timetable route must exist');
  const route = routes.slice(start, end);
  assert.match(route, /getTeacherAssignmentScopes\(teacherIds\)/);
  assert.match(route, /getTimetableForTeacher\(ttDocs, teacher, assignmentScopes\)/);
  assert.match(routes, /async function getTimetableForTeacher/);
  assert.match(routes, /owner === teacher\.id/);
});


test('teacher task progress updates enforce ownership and validate submitted fields', () => {
  const start = routes.indexOf("router.patch('/teacher/tasks/:id'");
  const end = routes.indexOf('// 20.72 Teacher Homework Management', start);
  assert.ok(start >= 0 && end > start, 'teacher task update route must exist');
  const route = routes.slice(start, end);
  assert.match(route, /teacher_id:\s*\{\s*\$in:\s*teacherIds\s*\}/);
  assert.match(route, /Invalid task status/);
  assert.match(route, /Completion notes must be text/);
  assert.match(route, /completion_notes\.trim\(\)\.slice\(0, 2000\)/);
  assert.match(route, /recordMongoAudit/);
});


test('teacher dashboard timetable is restricted to current class, section and subject assignments', () => {
  const start = routes.indexOf("router.get('/teacher/dashboard'");
  const end = routes.indexOf('// 20.2', start);
  assert.ok(start >= 0 && end > start, 'teacher dashboard route must exist');
  const route = routes.slice(start, end);
  assert.match(route, /getTimetableForTeacher\(allTtDocs, teacher, assignments\)/);
});

test('both teacher AI query handlers restrict timetable responses to current assignments', () => {
  const starts: number[] = [];
  let cursor = 0;
  while ((cursor = routes.indexOf("router.post('/teacher/ai/query'", cursor)) >= 0) {
    starts.push(cursor + 1);
    cursor += 1;
  }
  assert.equal(starts.length, 2, 'both registered teacher AI query handlers must be reviewed');
  for (const start of starts) {
    const end = routes.indexOf("if (lower.includes('how many student')", start);
    assert.ok(end > start, 'AI timetable response branch must exist');
    const branch = routes.slice(start, end);
    assert.match(branch, /getTimetableForTeacher\(ttDocs, teacher, assignmentScopes\)/);
  }
});


test('timetable records use stable teacher IDs and reject ambiguous legacy name assignment', () => {
  const model = readFileSync(new URL('./models/Timetable.ts', import.meta.url), 'utf8');
  assert.match(model, /teacher_id\?: string/);
  assert.match(model, /teacher_id: \{ type: String, trim: true, index: true \}/);
  assert.match(model, /teacher_id: String\(doc\.teacher_id\)/);
  assert.match(routes, /resolveTimetableTeacherSelection\(teacher_id, teacher_name\)/);
  assert.match(routes, /Multiple active teachers have this name/);
  assert.match(routes, /existing\.teacher_id = selectedTeacher\?\.id/);
});

test('legacy timetable rows are shown only when their teacher name maps to one unique teacher identity', () => {
  assert.match(routes, /const legacyOwners = new Map/);
  assert.match(routes, /legacy\?\.count === 1/);
  assert.match(routes, /const owner = doc\.teacher_id \? String\(doc\.teacher_id\)/);
  assert.match(routes, /owner === teacher\.id/);
});

test('teacher AI endpoints have one registration each and retain ID-based timetable scoping', () => {
  assert.equal((routes.match(/router\\.post\\('\\/teacher\\/ai\\/query'/g) || []).length, 1);
  assert.equal((routes.match(/router\\.post\\('\\/teacher\\/ai\\/execute-action'/g) || []).length, 1);
  const queryStart = routes.indexOf("router.post('/teacher/ai/query'");
  const queryEnd = routes.indexOf("router.post('/teacher/ai/execute-action'", queryStart);
  assert.ok(queryStart >= 0 && queryEnd > queryStart);
  assert.match(routes.slice(queryStart, queryEnd), /getTimetableForTeacher\\(ttDocs, teacher, assignmentScopes\\)/);
  assert.match(routes, /async function getTimetableForTeacher/);
});
