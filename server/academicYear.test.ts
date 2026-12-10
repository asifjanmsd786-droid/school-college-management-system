import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

const routes = readFileSync(new URL('./routes.ts', import.meta.url), 'utf8');
const settingsModel = readFileSync(new URL('./models/SchoolSettings.ts', import.meta.url), 'utf8');
const adminDashboard = readFileSync(new URL('../src/components/AdminDashboard.tsx', import.meta.url), 'utf8');
const teacherAssignmentModel = readFileSync(new URL('./models/TeacherAssignment.ts', import.meta.url), 'utf8');
const enrollmentModel = readFileSync(new URL('./models/Enrollment.ts', import.meta.url), 'utf8');
const examModel = readFileSync(new URL('./models/Exam.ts', import.meta.url), 'utf8');

test('school settings validates and persists the configured academic year', () => {
  assert.match(routes, /'current_academic_year'/);
  assert.match(routes, /isValidAcademicYear\(cleaned\)/);
  assert.match(routes, /async function getCurrentAcademicYear\(\)/);
  assert.match(routes, /normalizeAcademicYear\(settings\?\.current_academic_year\)/);
  assert.match(settingsModel, /current_academic_year: DEFAULT_ACADEMIC_YEAR/);
  assert.match(settingsModel, /current_academic_year: \{ type: String, default:/);
});

test('admin settings exposes the current academic year and exam defaults use it', () => {
  assert.match(adminDashboard, /Current Academic Year/);
  assert.match(adminDashboard, /settings\?\.current_academic_year/);
  assert.match(adminDashboard, /academic_year: settings\?\.current_academic_year/);
});

test('academic year model defaults and DTO fallbacks use the shared year policy', () => {
  for (const model of [teacherAssignmentModel, enrollmentModel, examModel]) {
    assert.match(model, /DEFAULT_ACADEMIC_YEAR/);
    assert.match(model, /normalizeAcademicYear/);
    assert.doesNotMatch(model, /2026-2027/);
  }
});
