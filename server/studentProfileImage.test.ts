import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MAX_STUDENT_PROFILE_IMAGE_BYTES, StudentProfileImageError, validateStudentProfileImage } from './studentProfileImage.ts';

const dataUrl = (mime: string, bytes: Buffer) => `data:image/${mime};base64,${bytes.toString('base64')}`;

test('student profile photo accepts JPEG, PNG and WebP signatures', () => {
  assert.match(validateStudentProfileImage(dataUrl('jpeg', Buffer.from([0xff, 0xd8, 0xff, 0x00]))), /^data:image\/jpeg;base64,/);
  assert.match(validateStudentProfileImage(dataUrl('png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))), /^data:image\/png;base64,/);
  assert.match(validateStudentProfileImage(dataUrl('webp', Buffer.from('RIFF0000WEBP'))), /^data:image\/webp;base64,/);
});

test('student profile photo rejects SVG, unsupported MIME and mismatched file signatures', () => {
  assert.throws(() => validateStudentProfileImage('data:image/svg+xml;base64,PHN2Zz4='), StudentProfileImageError);
  assert.throws(() => validateStudentProfileImage(dataUrl('png', Buffer.from([0xff, 0xd8, 0xff]))), StudentProfileImageError);
  assert.throws(() => validateStudentProfileImage('https://example.test/photo.jpg'), StudentProfileImageError);
});

test('student profile photo enforces the 2 MB decoded-image limit and allows removal', () => {
  assert.equal(validateStudentProfileImage(''), '');
  assert.equal(validateStudentProfileImage('   '), '');
  assert.throws(
    () => validateStudentProfileImage(dataUrl('jpeg', Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(MAX_STUDENT_PROFILE_IMAGE_BYTES)]))),
    StudentProfileImageError,
  );
});

test('student profile update route persists only validated image data', () => {
  const routes = readFileSync(new URL('./routes.ts', import.meta.url), 'utf8');
  const start = routes.indexOf("router.put('/students/:id'");
  const end = routes.indexOf("router.delete('/students/:id'", start);
  assert.ok(start >= 0 && end > start, 'student update route must exist');
  const updateRoute = routes.slice(start, end);
  assert.match(updateRoute, /validateStudentProfileImage\(body\.profile_image\)/);
  assert.match(updateRoute, /existing\.profile_image\s*=\s*validateStudentProfileImage/);
  const listStart = routes.indexOf("router.get('/students'");
  const detailStart = routes.indexOf("router.get('/students/:id'", listStart);
  assert.ok(listStart >= 0 && detailStart > listStart);
  const listRoute = routes.slice(listStart, detailStart);
  assert.match(listRoute, /delete dto\.profile_image/);
  const detailRoute = routes.slice(detailStart, routes.indexOf("router.put('/students/:id'", detailStart));
  assert.match(detailRoute, /const student = toStudentDto\(studentDoc\)/);
});

test('admin and student/parent ID cards render the saved photo with initials fallback', () => {
  const admin = readFileSync(new URL('../src/components/AdminDashboard.tsx', import.meta.url), 'utf8');
  const portal = readFileSync(new URL('../src/components/StudentPortal.tsx', import.meta.url), 'utf8');
  assert.match(admin, /accept="image\/jpeg,image\/png,image\/webp"/);
  assert.match(admin, /selectedStudentForModal\.profile_image\s*\?/);
  assert.match(portal, /student\.profile_image\s*\?/);
});

test('DMC print stylesheet isolates the certificate and requests one A4 portrait page', () => {
  const admin = readFileSync(new URL('../src/components/AdminDashboard.tsx', import.meta.url), 'utf8');
  assert.match(admin, /@page\s*\{\s*size:\s*A4 portrait;/);
  assert.match(admin, /#dmc-certificate-print, #dmc-certificate-print \*\s*\{\s*visibility:\s*visible/);
  assert.match(admin, /dmc-print-overlay/);
});
