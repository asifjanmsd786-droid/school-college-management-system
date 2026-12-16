import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const routes = readFileSync(new URL('./routes.ts', import.meta.url), 'utf8');
const updateStart = routes.indexOf("router.put('/teachers/:id'");
const deleteStart = routes.indexOf("router.delete('/teachers/:id'", updateStart);
const nextRoute = routes.indexOf("// 5.1 TEACHER APPROVAL", deleteStart);
assert.ok(updateStart >= 0 && deleteStart > updateStart && nextRoute > deleteStart);
const updateRoute = routes.slice(updateStart, deleteStart);
const deactivateRoute = routes.slice(deleteStart, nextRoute);
const teacherAdminUi = readFileSync(new URL('../src/components/admin/TeacherManagementPanel.tsx', import.meta.url), 'utf8');

test('teacher profile and linked account changes are committed in one transaction', () => {
  assert.match(updateRoute, /session\.withTransaction/);
  assert.match(updateRoute, /teacherDoc\.save\(\{ session \}\)/);
  assert.match(updateRoute, /linkedUser\.save\(\{ session \}\)/);
  assert.match(updateRoute, /assignment\.save\(\{ session \}\)/);
  assert.match(updateRoute, /recordMongoAudit\([\s\S]*?session\s*\)/);
});

test('teacher update only syncs explicitly linked teacher users and checks email conflicts', () => {
  assert.match(updateRoute, /const linkedUserClauses = \[[\s\S]*?linked_id: \{ \$in: teacherIds \}/);
  assert.match(updateRoute, /role: 'teacher',[\s\S]*?\$or: linkedUserClauses/);
  assert.match(updateRoute, /record_id: teacherDoc\.user_id/);
  assert.match(updateRoute, /duplicateUser/);
  assert.match(updateRoute, /linkedUsers\.length > 0/);
  assert.doesNotMatch(updateRoute, /email: dto\.email|email: teacherDoc\.email/);
});

test('teacher update does not use non-transactional bulk writes', () => {
  assert.doesNotMatch(updateRoute, /updateMany|deleteMany|deleteOne/);
});

test('teacher deactivation is transactional, disables linked logins, and retains assignments', () => {
  assert.match(deactivateRoute, /session\.withTransaction/);
  assert.match(deactivateRoute, /teacherDoc\.status = 'Resigned'/);
  assert.match(deactivateRoute, /linkedUser\.status = 'inactive'/);
  assert.match(deactivateRoute, /linkedUser\.save\(\{ session \}\)/);
  assert.match(deactivateRoute, /academic assignments retained/);
  assert.doesNotMatch(deactivateRoute, /TeacherAssignmentModel\.(delete|update)|deleteMany|deleteOne|UserModel\.delete/);
});

test('permanent teacher deletion is rejected without touching production records', () => {
  assert.match(deactivateRoute, /req\.query\.permanent === 'true'/);
  assert.match(deactivateRoute, /Permanent teacher deletion is disabled/);
  assert.doesNotMatch(deactivateRoute, /TeacherModel\.deleteOne|TeacherModel\.deleteMany|UserModel\.deleteMany|TeacherAssignmentModel\.deleteMany/);
});

test('admin can upload, preview, save, and remove an existing teacher profile photo', () => {
  assert.match(updateRoute, /requireRole\(\['super_admin', 'admin'\]\)/);
  assert.match(updateRoute, /body\.profile_photo !== undefined/);
  assert.match(updateRoute, /isSafeMediaOrWebUrl\(body\.profile_photo, true\)/);
  assert.match(updateRoute, /teacherDoc\.profile_photo = String\(body\.profile_photo\)\.trim\(\)/);
  assert.match(teacherAdminUi, /api\.uploadFile\(dataUrl, file\.name\)/);
  assert.match(teacherAdminUi, /image\/jpeg,image\/png,image\/webp/);
  assert.match(teacherAdminUi, /file\.size > 5 \* 1024 \* 1024/);
  assert.match(teacherAdminUi, /profile_photo: form\.profile_photo\.trim\(\)/);
  assert.match(teacherAdminUi, /updateField\('profile_photo', ''\)/);
  assert.match(teacherAdminUi, /Teacher profile preview/);
  assert.match(teacherAdminUi, /teacher\.name\.split\(\/\\s\+\//);
});
