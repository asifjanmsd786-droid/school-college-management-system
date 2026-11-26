import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildNotificationVisibilityFilter,
  notificationContextChanged,
  getRealtimeNotificationSubscriberCount,
  publishNotificationEvent,
  subscribeToNotifications,
} from './realtimeNotificationService.ts';

test('notification API visibility keeps role-wide defaults separate from direct recipients', () => {
  const studentFilter = buildNotificationVisibilityFilter('student', ['student-1']) as any;
  assert.deepEqual(studentFilter.$or[0], { user_id: { $in: ['student-1'] } });
  assert.deepEqual(studentFilter.$or[1], {
    role: 'all',
    $or: [{ user_id: '' }, { user_id: null }, { user_id: { $exists: false } }],
  });
  assert.equal(studentFilter.$or.length, 2);

  const adminFilter = buildNotificationVisibilityFilter('admin', ['admin-1']) as any;
  assert.deepEqual(adminFilter.$or[2], {
    role: 'admin',
    $or: [{ user_id: '' }, { user_id: null }, { user_id: { $exists: false } }],
  });
});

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

test('a direct recipient remains private when role has the default all value', () => {
  const received: string[] = [];
  const unsubscribeTarget = subscribeToNotifications(['student-1'], 'student', () => received.push('target'));
  const unsubscribeOther = subscribeToNotifications(['student-2'], 'student', () => received.push('other'));
  const unsubscribeParent = subscribeToNotifications(['parent-1'], 'parent', () => received.push('parent'));

  publishNotificationEvent({ _id: 'direct-default-role', user_id: 'student-1', role: 'all' });

  assert.deepEqual(received, ['target']);
  unsubscribeTarget();
  unsubscribeOther();
  unsubscribeParent();
});

test('a direct admin notification is not broadcast to every administrator', () => {
  const received: string[] = [];
  const unsubscribeTarget = subscribeToNotifications(['admin-1'], 'admin', () => received.push('target'));
  const unsubscribeOther = subscribeToNotifications(['admin-2'], 'admin', () => received.push('other'));

  publishNotificationEvent({ _id: 'direct-admin', user_id: 'admin-1', role: 'admin' });

  assert.deepEqual(received, ['target']);
  unsubscribeTarget();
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

test('delivers role-wide notifications to every subscribed role', () => {
  const received: string[] = [];
  const unsubscribers = [
    subscribeToNotifications(['student-1'], 'student', () => received.push('student')),
    subscribeToNotifications(['parent-1'], 'parent', () => received.push('parent')),
    subscribeToNotifications(['teacher-1'], 'teacher', () => received.push('teacher')),
    subscribeToNotifications(['admin-1'], 'admin', () => received.push('admin')),
  ];

  publishNotificationEvent({ _id: 'notification-all', role: 'all' });

  assert.deepEqual(received.sort(), ['admin', 'parent', 'student', 'teacher']);
  unsubscribers.forEach(unsubscribe => unsubscribe());
});

test('delivers administrator notices to super administrators but not teachers', () => {
  const received: string[] = [];
  const unsubscribeSuperAdmin = subscribeToNotifications(['super-1'], 'super_admin', () => {
    received.push('super_admin');
  });
  const unsubscribeTeacher = subscribeToNotifications(['teacher-1'], 'teacher', () => {
    received.push('teacher');
  });

  publishNotificationEvent({ _id: 'notification-admin', role: 'admin' });

  assert.deepEqual(received, ['super_admin']);
  unsubscribeSuperAdmin();
  unsubscribeTeacher();
});

test('removes a subscriber whose event writer throws', () => {
  const before = getRealtimeNotificationSubscriberCount();
  subscribeToNotifications(['user-throwing'], 'teacher', () => {
    throw new Error('closed response');
  });

  publishNotificationEvent({
    _id: 'notification-cleanup',
    user_id: 'user-throwing',
    role: 'teacher',
  });

  assert.equal(getRealtimeNotificationSubscriberCount(), before);
});

test('notification streams detect role revocation and parent-link changes', () => {
  const previous = { role: 'parent', userIds: ['parent-1', 'student-1', 'student-2'] };
  assert.equal(notificationContextChanged(previous, { role: 'parent', userIds: ['student-2', 'parent-1', 'student-1'] }), false);
  assert.equal(notificationContextChanged(previous, { role: 'parent', userIds: ['parent-1', 'student-1'] }), true);
  assert.equal(notificationContextChanged(previous, { role: 'student', userIds: ['parent-1', 'student-1', 'student-2'] }), true);
  assert.equal(notificationContextChanged(previous, null), true);
});
