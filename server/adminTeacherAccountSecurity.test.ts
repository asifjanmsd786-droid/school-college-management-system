import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateAdminTeacherInitialPassword } from './adminTeacherAccountPolicy.ts';

const routes = readFileSync(new URL('./routes.ts', import.meta.url), 'utf8');
const api = readFileSync(new URL('../src/services/api.ts', import.meta.url), 'utf8');
const adminUi = readFileSync(new URL('../src/components/AdminDashboard.tsx', import.meta.url), 'utf8');

test('admin teacher initial password requires at least 12 characters', () => {
  assert.equal(validateAdminTeacherInitialPassword('').valid, false);
  assert.equal(validateAdminTeacherInitialPassword('short-pass').valid, false);
  assert.equal(validateAdminTeacherInitialPassword('long-enough-pass').valid, true);
});

test('admin teacher initial password rejects bcrypt input beyond 72 UTF-8 bytes', () => {
  assert.equal(validateAdminTeacherInitialPassword('a'.repeat(72)).valid, true);
  assert.equal(validateAdminTeacherInitialPassword('a'.repeat(73)).valid, false);
  assert.equal(validateAdminTeacherInitialPassword('é'.repeat(37)).valid, false);
});

test('admin teacher creation never generates or returns a temporary password', () => {
  const start = routes.indexOf("router.post('/teachers'");
  const end = routes.indexOf("router.put('/teachers/:id'", start);
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /validateAdminTeacherInitialPassword/);
  assert.match(route, /session\.withTransaction/);
  assert.match(route, /teacherDoc\.save\(\{ session \}\)/);
  assert.match(route, /userDoc\.save\(\{ session \}\)/);
  assert.doesNotMatch(route, /generatedPassword|temporary_password|Teacher\\\$\{/);
  assert.doesNotMatch(route, /UserModel\.create\(/);
  assert.doesNotMatch(route, /UserModel\.deleteOne\(/);
  assert.match(route, /account_created: Boolean\(cleanEmail\)/);
});

test('admin teacher UI and API contract require a strong password without exposing it in the response type', () => {
  assert.match(adminUi, /name="password"[\s\S]*minLength=\{12\}/);
  assert.match(adminUi, /Minimum 12 characters/);
  const createTeacherApi = api.slice(api.indexOf('createTeacher:'), api.indexOf('updateTeacher:', api.indexOf('createTeacher:')));
  assert.match(createTeacherApi, /account_created\?: boolean/);
  assert.doesNotMatch(createTeacherApi, /temporary_password/);
});
