import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateAttendanceRate } from './dashboardMetrics.ts';

test('returns null when no attendance has been marked', () => {
  assert.equal(calculateAttendanceRate(0, 0), null);
});

test('calculates the percentage from marked attendance records', () => {
  assert.equal(calculateAttendanceRate(8, 10), 80);
  assert.equal(calculateAttendanceRate(1, 3), 33);
  assert.equal(calculateAttendanceRate(10, 10), 100);
});

test('rejects inconsistent or invalid attendance counts', () => {
  assert.equal(calculateAttendanceRate(-1, 10), null);
  assert.equal(calculateAttendanceRate(11, 10), null);
  assert.equal(calculateAttendanceRate(1.5, 3), null);
  assert.equal(calculateAttendanceRate(1, 0), null);
});
