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
