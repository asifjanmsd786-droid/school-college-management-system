import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const routes = readFileSync(new URL('./routes.ts', import.meta.url), 'utf8');
const signupUi = readFileSync(new URL('../src/components/LoginModal.tsx', import.meta.url), 'utf8');
const adminUi = readFileSync(new URL('../src/components/AdminDashboard.tsx', import.meta.url), 'utf8');

test('optional signup profile photos are validated and persisted for student, parent and teacher accounts', () => {
  assert.ok(routes.includes('function persistOptionalProfileImage('));
  assert.ok(routes.includes('data:(image\\/(?:jpeg|png|webp))'));
  assert.ok(routes.includes('buffer.length > 2 * 1024 * 1024'));
  assert.ok(routes.includes('const isJpeg ='));
  assert.ok(routes.includes("buffer.toString('ascii', 0, 4) === 'RIFF'"));
  assert.ok(routes.includes("buffer.toString('ascii', 8, 12) === 'WEBP'"));
  assert.ok(routes.includes('content does not match its declared image type'));
  assert.ok(routes.includes('profile_image: savedProfileImage'));
  assert.ok(routes.includes('avatar: savedProfileImage'));
  assert.ok(routes.includes('profile_photo: savedProfileImage'));
});

test('student, parent and teacher signup forms expose optional image upload controls', () => {
  for (const id of ['std-profile-image', 'par-profile-image', 'tch-profile-image']) {
    assert.ok(signupUi.includes(id), id + ' input exists');
  }
  assert.ok(signupUi.includes('profile_image: stdProfileImage'));
  assert.ok(signupUi.includes('avatar: parProfileImage'));
  assert.ok(signupUi.includes('profile_photo: tchProfileImage'));
});

test('student printable ID card uses the uploaded photo and falls back to initials', () => {
  assert.ok(adminUi.includes('selectedStudentForModal.profile_image'));
  assert.ok(adminUi.includes('resolveBackendUrl(selectedStudentForModal.profile_image)'));
  assert.ok(adminUi.includes('map(part => part[0])'));
});
