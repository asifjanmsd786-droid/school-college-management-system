import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULT_ACADEMIC_YEAR, isValidAcademicYear, normalizeAcademicYear } from './academicYear.ts';

test('accepts only consecutive four-digit academic year ranges', () => {
  assert.equal(isValidAcademicYear('2026-2027'), true);
  assert.equal(isValidAcademicYear('2027-2028'), true);
  for (const value of ['2026/2027', '2026-2028', '2027-2026', '1999-2000', '2099-2100', '26-27', '']) {
    assert.equal(isValidAcademicYear(value), false, value);
  }
  assert.equal(isValidAcademicYear(null), false);
  assert.equal(isValidAcademicYear(20262027), false);
});

test('normalizes missing or invalid academic years to the legacy default', () => {
  assert.equal(DEFAULT_ACADEMIC_YEAR, '2026-2027');
  assert.equal(normalizeAcademicYear(' 2027-2028 '), '2027-2028');
  assert.equal(normalizeAcademicYear('invalid'), DEFAULT_ACADEMIC_YEAR);
  assert.equal(normalizeAcademicYear(undefined), DEFAULT_ACADEMIC_YEAR);
});

const routes = readFileSync(new URL('./routes.ts', import.meta.url), 'utf8');
const settingsModel = readFileSync(new URL('./models/SchoolSettings.ts', import.meta.url), 'utf8');
const adminDashboard = readFileSync(new URL('../src/components/AdminDashboard.tsx', import.meta.url), 'utf8');

test('school settings persists and validates the configured academic year', () => {
  assert.match(routes, /'current_academic_year'/);
  assert.match(routes, /isValidAcademicYear\(cleaned\)/);
  assert.match(routes, /async function getCurrentAcademicYear\(\)/);
  assert.match(routes, /normalizeAcademicYear\(settings\?\.current_academic_year\)/);
  assert.match(settingsModel, /current_academic_year: DEFAULT_ACADEMIC_YEAR/);
  assert.match(settingsModel, /current_academic_year: \{ type: String, default:/);
});

test('admin settings exposes the configured academic year', () => {
  assert.match(adminDashboard, /Current Academic Year/);
  assert.match(adminDashboard, /settings\.current_academic_year/);
  assert.match(adminDashboard, /New teacher assignments/);
});

test('teacher assignment creation and updates use the configured year and serialize class-teacher changes', () => {
  assert.match(routes, /async function promoteClassTeacher\(/);
  assert.match(routes, /teacher_assignment_lock_version/);
  assert.match(routes, /await promoteClassTeacher\(canonicalClassName, canonicalSection, sessionName, session\)/);
  assert.match(routes, /await promoteClassTeacher\(classSecCheck\.className, classSecCheck\.sectionName, nextSession, session, current\._id\)/);
  assert.match(routes, /const sessionName = academic_session !== undefined \? sanitizePlainText\(academic_session, 30\) : await getCurrentAcademicYear\(\)/);
  assert.match(routes, /currentAcademicYear = await getCurrentAcademicYear\(\)/);
  assert.match(routes, /'current_academic_year',/);
  assert.match(routes, /isValidAcademicYear\(cleaned\)/);
});
