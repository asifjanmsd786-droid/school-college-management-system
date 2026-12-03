import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL('./routes.ts', import.meta.url), 'utf8');

test('absent SMS notifications are never exposed through the global notification broadcast', () => {
  const filterStart = source.indexOf('function buildNotificationVisibilityFilter(');
  const filterEnd = source.indexOf('\n}\n', filterStart);
  assert.notEqual(filterStart, -1, 'notification visibility filter exists');
  assert.notEqual(filterEnd, -1, 'notification visibility filter closes');
  const filter = source.slice(filterStart, filterEnd);
  assert.match(filter, /\{ user_id: \{ \$in: allowedUserIds \} \}/);
  assert.match(filter, /\{ role: 'all', title: \{ \$not: \/SEND_SMS_ABSENT\/i \} \}/);
  assert.doesNotMatch(filter, /\{ role: 'all' \}/);
});

test('notification list, unread count and read mutations share the same recipient filter', () => {
  const endpoints = source.slice(source.indexOf('// 14b. NOTIFICATIONS SYSTEM'));
  for (const route of [
    "router.get('/notifications'",
    "router.get('/notifications/unread-count'",
    "router.put('/notifications/:id/read'",
    "router.put('/notifications/mark-all-read'",
  ]) {
    const start = endpoints.indexOf(route);
    assert.notEqual(start, -1, route + ' route exists');
    const nextRoute = endpoints.indexOf('\nrouter.', start + route.length);
    const body = endpoints.slice(start, nextRoute === -1 ? undefined : nextRoute);
    assert.match(body, /buildNotificationVisibilityFilter\(/, route + ' uses scoped recipients');
  }
});

test('responsibility notifications target only the active account of the assigned teacher', () => {
  const routeStart = source.indexOf("router.post('/admin/teacher-tasks'");
  const routeEnd = source.indexOf("\nrouter.patch('/admin/teacher-tasks/", routeStart);
  assert.notEqual(routeStart, -1, 'teacher task assignment route exists');
  assert.notEqual(routeEnd, -1, 'teacher task update route follows assignment route');
  const route = source.slice(routeStart, routeEnd);
  assert.match(route, /linkedUser\?\.role === 'teacher' && linkedUser\.status === 'active'/);
  assert.match(route, /role: 'teacher',\s*status: 'active'/);
  assert.match(route, /role: 'teacher'/);
  assert.match(route, /user_id: targetUserId/);
  assert.match(route, /targetTeacherUser\?\.record_id \|\| targetTeacherUser\?\._id/);
  assert.doesNotMatch(route, /role: 'all'/);
  assert.doesNotMatch(route, /NotificationModel\.create\(\[\s*\{/);
});


test('all notifications receive a MongoDB TTL index for automatic deletion after 48 hours', () => {
  const modelSource = readFileSync(new URL('./models/Notification.ts', import.meta.url), 'utf8');
  assert.match(modelSource, /NotificationSchema\.index\(/);
  assert.match(modelSource, /\{ created_at: 1 \}/);
  assert.match(modelSource, /expireAfterSeconds: 48 \* 60 \* 60/);
  assert.match(modelSource, /notification_auto_delete_after_48_hours/);
});
