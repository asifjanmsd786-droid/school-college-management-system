import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getRealtimeNotificationSubscriberCount,
  publishNotificationEvent,
  subscribeToNotifications,
} from './realtimeNotificationService.ts';

test('delivers a private notification only to its target user', () => {
  const received: string[] = [];
  const unsubscribeTeacher = subscribeToNotifications(['teacher-user-1'], 'teacher', event => {
    received.push(event.id);
  });
  const unsubscribeOther = subscribeToNotifications(['teacher-user-2'], 'teacher', event => {
    received.push(`other:${event.id}`);
  });

  publishNotificationEvent({
    _id: 'notification-1',
    user_id: 'teacher-user-1',
    role: 'teacher',
  });

  assert.deepEqual(received, ['notification-1']);
  unsubscribeTeacher();
  unsubscribeOther();
});

test('delivers admin-role notifications only to administrators', () => {
  const received: string[] = [];
  const unsubscribeAdmin = subscribeToNotifications(['admin-1'], 'admin', event => {
    received.push(`admin:${event.id}`);
  });
  const unsubscribeTeacher = subscribeToNotifications(['teacher-1'], 'teacher', event => {
    received.push(`teacher:${event.id}`);
  });

  publishNotificationEvent({ _id: 'notification-2', role: 'admin' });

  assert.deepEqual(received, ['admin:notification-2']);
  unsubscribeAdmin();
  unsubscribeTeacher();
});

test('unsubscribe removes the live subscriber', () => {
  const before = getRealtimeNotificationSubscriberCount();
  const unsubscribe = subscribeToNotifications(['user-1'], 'teacher', () => {});
  assert.equal(getRealtimeNotificationSubscriberCount(), before + 1);
  unsubscribe();
  assert.equal(getRealtimeNotificationSubscriberCount(), before);
});
