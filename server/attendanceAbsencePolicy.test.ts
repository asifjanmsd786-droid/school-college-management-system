import test from 'node:test';
import assert from 'node:assert/strict';
import { getSchoolClock, getArrivalAttendanceStatus, isAbsenceSweepDue } from './attendanceAbsencePolicy.ts';

test('attendance cutoff uses Asia/Karachi local date and time', () => {
  const beforeCutoff = new Date('2026-12-14T03:59:00.000Z');
  const cutoff = new Date('2026-12-14T04:00:00.000Z');
  assert.equal(getSchoolClock(beforeCutoff).date, '2026-12-14');
  assert.equal(getSchoolClock(beforeCutoff).minutes, 539);
  assert.equal(getSchoolClock(cutoff).minutes, 540);
  assert.equal(isAbsenceSweepDue(beforeCutoff), false);
  assert.equal(isAbsenceSweepDue(cutoff), true);
});

test('Sunday is excluded from automatic absence processing', () => {
  const sundayAtNine = new Date('2026-12-13T04:00:00.000Z');
  assert.equal(getSchoolClock(sundayAtNine).weekday, 'Sun');
  assert.equal(isAbsenceSweepDue(sundayAtNine), false);
});

test('students arriving at or after the cutoff are marked Late', () => {
  assert.equal(getArrivalAttendanceStatus(new Date('2026-12-14T03:59:00.000Z')), 'Present');
  assert.equal(getArrivalAttendanceStatus(new Date('2026-12-14T04:00:00.000Z')), 'Late');
});
