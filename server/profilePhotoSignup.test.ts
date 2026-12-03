import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const routes = readFileSync(new URL('./routes.ts', import.meta.url), 'utf8');
const signupUi = readFileSync(new URL('../src/components/LoginModal.tsx', import.meta.url), 'utf8');
const adminUi = readFileSync(new URL('../src/components/AdminDashboard.tsx', import.meta.url), 'utf8');

test('optional signup profile photos are validated and persisted for student, parent and teacher accounts', () => {
  assert.match(routes, /function persistOptionalProfileImage\(/);
  assert.match(routes, /image\\\/(?:jpeg\|png\|webp)/);
  assert.match(routes, /buffer\.length > 2 \* 1024 \* 1024/);
  assert.match(routes, /profile_image: savedProfileImage/);
  assert.match(routes, /avatar: savedProfileImage/);
  assert.match(routes, /profile_photo: savedProfileImage/);
});

test('student, parent and teacher signup forms expose optional image upload controls', () => {
  for (const id of ['std-profile-image', 'par-profile-image', 'tch-profile-image']) {
    assert.ok(signupUi.includes(id), id + ' input exists');
  }
  assert.match(signupUi, /profile_image: stdProfileImage/);
  assert.match(signupUi, /avatar: parProfileImage/);
  assert.match(signupUi, /profile_photo: tchProfileImage/);
});

test('student printable ID card uses the uploaded photo and falls back to initials', () => {
  assert.match(adminUi, /selectedStudentForModal\.profile_image/);
  assert.match(adminUi, /resolveBackendUrl\(selectedStudentForModal\.profile_image\)/);
  assert.match(adminUi, /split\(\/\\\\s\+\//);
});
