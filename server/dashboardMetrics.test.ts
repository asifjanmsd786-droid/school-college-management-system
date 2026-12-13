import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateAttendanceRate, getPakistanSchoolDateKey } from './dashboardMetrics.ts';

test('attendance rate is unavailable when no attendance has been marked', () => {
  assert.equal(calculateAttendanceRate(0, 0), null);
});

test('attendance rate is calculated from marked records only', () => {
  assert.equal(calculateAttendanceRate(3, 4), 75);
});

test('attendance rate is bounded by the marked record count', () => {
  assert.equal(calculateAttendanceRate(8, 4), 100);
});

test('school date uses Asia/Karachi rather than UTC near midnight', () => {
  assert.equal(getPakistanSchoolDateKey(new Date('2026-12-13T20:00:00.000Z')), '2026-12-14');
});
