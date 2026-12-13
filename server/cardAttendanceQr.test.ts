import test from 'node:test';
import assert from 'node:assert/strict';
import { createCardAttendanceQr, verifyCardAttendanceQr } from './cardAttendanceQr.ts';

const secret = 'unit-test-signing-secret-with-at-least-32-characters';

test('student card QR is signed and can be verified for the expected student and revision', () => {
  const value = createCardAttendanceQr('std_12345', 4, secret);
  assert.deepEqual(verifyCardAttendanceQr(value, secret), {
    studentId: 'std_12345',
    revision: 4,
  });
});

test('student card QR rejects tampering, malformed IDs, and a different signing secret', () => {
  const value = createCardAttendanceQr('std_12345', 4, secret);
  assert.equal(verifyCardAttendanceQr(value.replace('std_12345', 'std_54321'), secret), null);
  assert.equal(verifyCardAttendanceQr(value, 'another-test-signing-secret-with-32-characters'), null);
  assert.equal(verifyCardAttendanceQr('SHW-IDCARD:v1:std_12345:4:invalid', secret), null);
});

test('student card QR revisions can revoke previously printed cards', () => {
  const oldValue = createCardAttendanceQr('std_12345', 4, secret);
  const newValue = createCardAttendanceQr('std_12345', 5, secret);
  assert.notEqual(oldValue, newValue);
  assert.deepEqual(verifyCardAttendanceQr(newValue, secret), {
    studentId: 'std_12345',
    revision: 5,
  });
  assert.deepEqual(verifyCardAttendanceQr(oldValue, secret), {
    studentId: 'std_12345',
    revision: 4,
  });
});
