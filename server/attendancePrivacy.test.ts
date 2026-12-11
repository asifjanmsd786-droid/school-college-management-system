import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const routes = readFileSync(new URL('./routes.ts', import.meta.url), 'utf8');

test('attendance list responses are private and never shared-cached', () => {
  const start = routes.indexOf("router.get('/attendance'");
  const end = routes.indexOf("router.post('/attendance/batch'", start);
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /Cache-Control', 'private, no-store, max-age=0'/);
  assert.match(route, /Vary', 'Cookie, Authorization'/);
});

test('students can use their own admission number when reading attendance', () => {
  const start = routes.indexOf("router.get('/attendance'");
  const end = routes.indexOf("router.post('/attendance/batch'", start);
  const route = routes.slice(start, end);
  assert.match(route, /ownDoc\?\.admission_no/);
  const detailStart = routes.indexOf("router.get('/attendance/student/:studentId'");
  const detailEnd = routes.indexOf('// 9. FEE MANAGEMENT', detailStart);
  const detail = routes.slice(detailStart, detailEnd);
  assert.match(detail, /targetStudent\?\.admission_no/);
  assert.match(detail, /ownDoc\?\.admission_no/);
  assert.match(detail, /Cache-Control', 'private, no-store, max-age=0'/);
});

test('parent attendance lookup resolves and verifies linked-child aliases before querying all aliases', () => {
  const start = routes.indexOf("router.get('/attendance'");
  const end = routes.indexOf("router.post('/attendance/batch'", start);
  const route = routes.slice(start, end);
  assert.match(route, /targetChild\?\.admission_no/);
  assert.match(route, /const isLinked = Boolean\(targetChild\)/);
  assert.match(route, /Array\.from\(childIds\)/);
});

test('teacher attendance list requires a live teacher profile and uses current assignment scope', () => {
  const start = routes.indexOf("router.get('/attendance'");
  const end = routes.indexOf("router.post('/attendance/batch'", start);
  const route = routes.slice(start, end);
  assert.match(route, /if \(!teacher\)\s*\{\s*return res\.status\(404\)/);
  assert.match(route, /getTeacherAssignmentScopes\(teacherIds\)/);
});

test('attendance writers match legacy admission-number records as well as canonical student IDs', () => {
  const batchStart = routes.indexOf("router.post('/attendance/batch'");
  const batchEnd = routes.indexOf("router.get('/attendance/student/:studentId'", batchStart);
  const batch = routes.slice(batchStart, batchEnd);
  assert.match(batch, /studentDoc\.admission_no/);
  const teacherStart = routes.indexOf("router.post('/teacher/attendance'");
  const teacherEnd = routes.indexOf('// 20.6 Exam Results', teacherStart);
  const teacher = routes.slice(teacherStart, teacherEnd);
  assert.match(teacher, /studentDoc\.admission_no/);
});
test('teacher attendance list rejects missing or inactive teacher profiles', () => {
  const start = routes.indexOf("router.get('/attendance'");
  const end = routes.indexOf("router.post('/attendance/batch'", start);
  const route = routes.slice(start, end);
  assert.match(route, /const teacher = await getAuthenticatedTeacherMongo\(req\);\s*if \(!teacher\)\s*\{\s*return res\.status\(404\)/);
});

test('teacher batch attendance revalidates live teacher assignment and active student inside the transaction', () => {
  const start = routes.indexOf("router.post('/attendance/batch'");
  const end = routes.indexOf("router.get('/attendance/student/:studentId'", start);
  const route = routes.slice(start, end);
  assert.match(route, /session\.withTransaction/);
  assert.match(route, /getAuthenticatedTeacherMongo\(req, session\)/);
  assert.match(route, /academic_status: 'Active'/);
  assert.match(route, /getTeacherAssignmentScopes\(liveTeacherIds, session\)/);
});

test('QR attendance revalidates active student and live teacher assignment before token consumption', () => {
  const start = routes.indexOf("router.post('/teacher/attendance/qr-checkin'");
  const end = routes.indexOf("router.post('/teacher/attendance'", start);
  const route = routes.slice(start, end);
  assert.match(route, /activeSession\.withTransaction/);
  assert.match(route, /getAuthenticatedTeacherMongo\(req, activeSession\)/);
  assert.match(route, /academic_status: 'Active'/);
  assert.match(route, /QrAttendanceTokenModel\.findOneAndUpdate/);
  assert.ok(route.indexOf('currentStudent') < route.indexOf('QrAttendanceTokenModel.findOneAndUpdate'));
});

test('teacher manual attendance revalidates live assignment and active student inside the transaction', () => {
  const start = routes.indexOf("router.post('/teacher/attendance'");
  const end = routes.indexOf('// 20.6 Exam Results', start);
  const route = routes.slice(start, end);
  assert.match(route, /getAuthenticatedTeacherMongo\(req, session\)/);
  assert.match(route, /academic_status: 'Active'/);
});

test('student portal AI does not report 100 percent attendance when no records exist', () => {
  const start = routes.indexOf("router.post('/portal/ai/query'");
  const end = routes.indexOf('// 20.8 Teacher AI Assistant Query', start);
  assert.ok(start >= 0 && end > start, 'student and parent portal AI route should exist');
  const route = routes.slice(start, end);
  assert.match(route, /const rate = total > 0 \? Math\.round\(\(presents \/ total\) \* 100\) : null/);
  assert.match(route, /rate === null \? 'No records yet'/);
  assert.match(route, /rate === null \? 'No attendance data has been recorded yet\.'/);
});

test('parent and teacher portal AI distinguish missing attendance from satisfactory attendance', () => {
  const portalStart = routes.indexOf("router.post('/portal/ai/query'");
  const teacherStart = routes.indexOf("router.post('/teacher/ai/query'");
  assert.ok(portalStart >= 0 && teacherStart > portalStart);
  const parentRoute = routes.slice(portalStart, teacherStart);
  assert.match(parentRoute, /const rate = total > 0 \? Math\.round\(\(presents \/ total\) \* 100\) : null/);
  assert.match(parentRoute, /No attendance records yet/);
  assert.match(parentRoute, /Attendance compliance cannot be assessed/);

  const teacherRoute = routes.slice(teacherStart);
  assert.match(teacherRoute, /if \(total === 0\) \{\s*noRecordsCount\+\+/);
  assert.match(teacherRoute, /Attendance could not be assessed/);
  assert.match(teacherRoute, /const rate = total > 0 \? Math\.round\(\(presents\.length \/ total\) \* 100\) : null/);
});
