import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const routes = readFileSync(new URL('./routes.ts', import.meta.url), 'utf8');
const portal = readFileSync(new URL('../src/components/TeacherPortal.tsx', import.meta.url), 'utf8');
const saveStart = portal.indexOf('const handleSaveProfile');
const saveEnd = portal.indexOf('// Notifications', saveStart);
const profileSaveHandler = portal.slice(saveStart, saveEnd);
const start = routes.indexOf("router.put('/teacher/profile'");
const end = routes.indexOf("router.get('/teacher/classes'", start);
assert.ok(start >= 0 && end > start);
const profileRoute = routes.slice(start, end);

test('teacher self-service profile remains restricted to the authenticated teacher', () => {
  assert.match(profileRoute, /authenticateToken, requireExactRole\(\['teacher'\]\)/);
  assert.match(profileRoute, /getAuthenticatedTeacherMongo\(req\)/);
  assert.match(profileRoute, /findTeacherByAnyId\(teacher\.id\)/);
  assert.match(profileRoute, /teacherDoc\.save\(\)/);
  assert.match(profileRoute, /recordMongoAudit\(req\.user!/);
});

test('teacher self-service profile sanitizes contact and biography and only changes approved fields', () => {
  assert.match(profileRoute, /sanitizePlainText\(bio, 1500\)/);
  assert.match(profileRoute, /sanitizePlainText\(contact_no, 40\)/);
  assert.match(profileRoute, /qualification:/);
  assert.match(profileRoute, /email:/);
  assert.doesNotMatch(profileRoute, /teacherDoc\.(?:name|email|qualification|subject|classes|status)\s*=/);
});

test('teacher can clear their own photo and unsafe non-empty URLs are rejected', () => {
  assert.match(profileRoute, /normalizedPhoto === null \|\| \(normalizedPhoto !== ''/);
  assert.match(profileRoute, /normalizedPhoto !== '' && !isSafeMediaOrWebUrl\(normalizedPhoto, true\)/);
  assert.match(profileRoute, /teacherDoc\.profile_photo = normalizedPhoto/);
});

test('teacher profile editor uses authenticated image rendering, validates inputs and submits saved values', () => {
  assert.match(portal, /<AuthenticatedImage src=\{editProfilePhoto\}/);
  assert.match(portal, /contact\.length > 40/);
  assert.match(portal, /bio\.length > 1500/);
  assert.match(portal, /profile_photo: editProfilePhoto\.trim\(\)/);
  assert.match(profileSaveHandler, /const response = await api\.updateTeacherProfile\(/);
  assert.match(profileSaveHandler, /setTeacher\(response\.teacher\)/);
  assert.doesNotMatch(profileSaveHandler, /api\.getTeacherProfile\(|refreshUser\(/);
  assert.match(portal, /Save Profile/);
});
