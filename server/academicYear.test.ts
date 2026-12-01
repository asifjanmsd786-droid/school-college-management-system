import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_ACADEMIC_YEAR, isValidAcademicYear, normalizeAcademicYear } from './academicYear.ts';

test('accepts sequential four-digit academic-year ranges', () => {
  assert.equal(isValidAcademicYear('2026-2027'), true);
  assert.equal(isValidAcademicYear('2027-2028'), true);
});

test('rejects malformed, reversed, non-sequential, and out-of-range academic years', () => {
  for (const value of ['2026/2027', '2026-2028', '2027-2026', '1999-2000', '2099-2100', '26-27', '']) {
    assert.equal(isValidAcademicYear(value), false, value);
  }
  assert.equal(isValidAcademicYear(null), false);
  assert.equal(isValidAcademicYear(20262027), false);
});

test('normalizes invalid or missing settings to the legacy-compatible default', () => {
  assert.equal(normalizeAcademicYear(' 2027-2028 '), '2027-2028');
  assert.equal(normalizeAcademicYear('invalid'), DEFAULT_ACADEMIC_YEAR);
  assert.equal(normalizeAcademicYear(undefined), DEFAULT_ACADEMIC_YEAR);
});
