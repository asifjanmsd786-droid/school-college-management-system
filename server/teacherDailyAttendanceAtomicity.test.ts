import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('./teacherDailyAttendanceRoutes.ts', import.meta.url), 'utf8');

const routes = [
  {
    name: 'teacher check-in',
    start: "teacherDailyAttendanceRouter.post('/teacher/daily-attendance/check-in'",
    end: "teacherDailyAttendanceRouter.post('/teacher/daily-attendance/check-out'",
    message: 'Teacher check-in requires MongoDB transaction support',
  },
  {
    name: 'teacher check-out',
    start: "teacherDailyAttendanceRouter.post('/teacher/daily-attendance/check-out'",
    end: "teacherDailyAttendanceRouter.post('/admin/teacher-daily-attendance/absence'",
    message: 'Teacher check-out requires MongoDB transaction support',
  },
  {
    name: 'admin absence',
    start: "teacherDailyAttendanceRouter.post('/admin/teacher-daily-attendance/absence'",
    end: "teacherDailyAttendanceRouter.get('/admin/teacher-daily-attendance'",
    message: 'Recording teacher absence requires MongoDB transaction support',
  },
];

test('teacher daily attendance writes verify MongoDB transaction capability before opening sessions', () => {
  assert.match(source, /async function transactionsAvailable\(\): Promise<boolean>/);
  assert.match(source, /admin\(\)\.command\(\{ hello: 1 \}\)/);
  for (const item of routes) {
    const start = source.indexOf(item.start);
    const end = source.indexOf(item.end, start);
    assert.ok(start >= 0 && end > start, item.name + ' route should exist');
    const route = source.slice(start, end);
    const capability = route.indexOf('transactionsAvailable()');
    const session = route.indexOf('mongoose.startSession()');
    assert.ok(capability >= 0 && capability < session, item.name + ' must check transaction support first');
    assert.ok(route.includes(item.message), item.name + ' should return a clear 503 response');
    assert.match(route, /session\.withTransaction/);
  }
});
