import test, { before, after } from 'node:test';
import type { Server } from 'node:http';

function arrayValue(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error('Expected an array response.');
  return value;
}
function booleanProperty(value: unknown, key: string): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('Expected object response.');
  const result = Reflect.get(value, key);
  if (typeof result !== 'boolean') throw new Error(`Expected boolean field ${key}.`);
  return result;
}
function stringProperty(value: unknown, key: string): string {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('Expected object response.');
  const result = Reflect.get(value, key);
  if (typeof result !== 'string') throw new Error(`Expected string field ${key}.`);
  return result;
}

import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import { router } from './routes.ts';
import { generateToken } from './auth.ts';
import { UserModel } from './models/User.ts';
import { AnnouncementModel } from './models/Announcement.ts';
import { AnnouncementAcknowledgementModel } from './models/AnnouncementAcknowledgement.ts';
import { AuditLogModel } from './models/AuditLog.ts';

const BASE_TEST_DATABASE_NAME = 'school_management_integration_test';
const TEST_DATABASE_NAME = `school_mgmt_it_ack_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: Server | null = null;
let baseUrl = '';

function token(user: { id: string; email: string; role: 'student' | 'parent' | 'teacher'; name: string }) {
  return generateToken({ ...user, linked_student_ids: [] });
}

async function request(path: string, auth: string, init: { method?: string; body?: unknown } = {}) {
  const response = await fetch(baseUrl + path, {
    method: init.method || 'GET',
    headers: { Authorization: 'Bearer ' + auth, ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const raw = await response.text();
  let body: unknown = null;
  try { body = raw ? JSON.parse(raw) as unknown : null; } catch { body = raw; }
  return { status: response.status, body, cacheControl: response.headers.get('cache-control') || '' };
}

before(async () => {
  if (!mongoUri) throw new Error('MONGODB_TEST_URI is required for the real MongoDB integration suite.');
  const parsed = new URL(mongoUri);
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || parsed.pathname.replace(/^\//, '') !== BASE_TEST_DATABASE_NAME) {
    throw new Error('Announcement acknowledgement tests may only use localhost and the isolated integration-test database.');
  }
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error('A dedicated test JWT_SECRET is required.');
  parsed.pathname = '/' + TEST_DATABASE_NAME;
  await mongoose.connect(parsed.toString());
  await Promise.all([
    UserModel.init(), AnnouncementModel.init(), AnnouncementAcknowledgementModel.init(), AuditLogModel.init(),
  ]);
  const app = express();
  app.use(express.json());
  app.use(router);
  const listeningServer = app.listen(0, '127.0.0.1');
  server = listeningServer;
  await new Promise<void>((resolve, reject) => {
    listeningServer.once('listening', resolve);
    listeningServer.once('error', reject);
  });
  const address = listeningServer.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not expose a TCP address.');
  baseUrl = 'http://127.0.0.1:' + address.port;
});

after(async () => {
  const activeServer = server;
  if (activeServer) await new Promise<void>((resolve, reject) => activeServer.close((error: Error | undefined) => error ? reject(error) : resolve()));
  if (mongoose.connection.readyState === 1) {
      await mongoose.disconnect();
  }
});

test('real MongoDB: notice audience and publication checks, idempotent receipts, user scoping and audit trail', async () => {
  const student = await UserModel.create({
    record_id: 'ACK-STUDENT', email: 'ack-student@example.test', password_hash: 'integration-only',
    name: 'Acknowledgement Student', role: 'student', status: 'active',
  });
  const parent = await UserModel.create({
    record_id: 'ACK-PARENT', email: 'ack-parent@example.test', password_hash: 'integration-only',
    name: 'Acknowledgement Parent', role: 'parent', status: 'active',
  });
  const teacher = await UserModel.create({
    record_id: 'ACK-TEACHER', email: 'ack-teacher@example.test', password_hash: 'integration-only',
    name: 'Acknowledgement Teacher', role: 'teacher', status: 'active',
  });
  await AnnouncementModel.create([
    { record_id: 'ACK-STUDENT-NOTICE', title: 'Student notice', content: 'Please read this notice.', category: 'General', audience: 'Students', published: true },
    { record_id: 'ACK-ALL-NOTICE', title: 'All notice', content: 'For everyone.', category: 'General', audience: 'All', published: true },
    { record_id: 'ACK-PARENT-NOTICE', title: 'Parent notice', content: 'For parents.', category: 'General', audience: 'Parents', published: true },
    { record_id: 'ACK-TEACHER-NOTICE', title: 'Staff notice', content: 'For staff only.', category: 'General', audience: 'Teachers', published: true },
    { record_id: 'ACK-UNPUBLISHED-NOTICE', title: 'Draft notice', content: 'Not published.', category: 'General', audience: 'Students', published: false },
  ]);

  const studentToken = token({ id: student.record_id!, email: student.email, role: 'student', name: student.name });
  const parentToken = token({ id: parent.record_id!, email: parent.email, role: 'parent', name: parent.name });
  const teacherToken = token({ id: teacher.record_id!, email: teacher.email, role: 'teacher', name: teacher.name });

  const teacherBlocked = await request('/announcements/ACK-STUDENT-NOTICE/acknowledge', teacherToken, { method: 'POST' });
  assert.equal(teacherBlocked.status, 403);
  const studentAnnouncements=await request('/announcements',studentToken);
  assert.equal(studentAnnouncements.status,200);
  assert.equal(arrayValue(studentAnnouncements.body).some(notice => stringProperty(notice, 'id') === 'ACK-PARENT-NOTICE'),false);
  const parentAnnouncements=await request('/announcements',parentToken);
  assert.equal(parentAnnouncements.status,200);
  assert.equal(arrayValue(parentAnnouncements.body).some(notice => stringProperty(notice, 'id') === 'ACK-PARENT-NOTICE'),true);
  const teacherAnnouncements=await request('/announcements',teacherToken);
  assert.equal(teacherAnnouncements.status,200);
  assert.equal(arrayValue(teacherAnnouncements.body).some(notice => stringProperty(notice, 'id') === 'ACK-PARENT-NOTICE'),false);

  const staffOnly = await request('/announcements/ACK-TEACHER-NOTICE/acknowledge', studentToken, { method: 'POST' });
  assert.equal(staffOnly.status, 404);
  const parentOnlyForStudent=await request('/announcements/ACK-PARENT-NOTICE/acknowledge',studentToken,{method:'POST'});
  assert.equal(parentOnlyForStudent.status,404);
  const unpublished = await request('/announcements/ACK-UNPUBLISHED-NOTICE/acknowledge', studentToken, { method: 'POST' });
  assert.equal(unpublished.status, 404);
  const missing = await request('/announcements/DOES-NOT-EXIST/acknowledge', studentToken, { method: 'POST' });
  assert.equal(missing.status, 404);

  const first = await request('/announcements/ACK-STUDENT-NOTICE/acknowledge', studentToken, { method: 'POST' });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(booleanProperty(first.body, 'success'), true);

  const repeated = await request('/announcements/ACK-STUDENT-NOTICE/acknowledge', studentToken, { method: 'POST' });
  assert.equal(repeated.status, 200, JSON.stringify(repeated.body));

  const originalAuditCreate = AuditLogModel.create;
  Object.defineProperty(AuditLogModel, 'create', { configurable: true, value: async () => { throw new Error('simulated notice acknowledgement audit failure'); } });
  try{
    const failedParentAck=await request('/announcements/ACK-PARENT-NOTICE/acknowledge',parentToken,{method:'POST'});
    assert.equal(failedParentAck.status,500);
  } finally { Object.defineProperty(AuditLogModel, 'create', { configurable: true, value: originalAuditCreate }); }
  assert.equal(await AnnouncementAcknowledgementModel.countDocuments({announcement_id:'ACK-PARENT-NOTICE',user_id:parent.record_id}),0,'Failed audit must roll back acknowledgement receipt.');
  const parentOnlyAck=await request('/announcements/ACK-PARENT-NOTICE/acknowledge',parentToken,{method:'POST'});
  assert.equal(parentOnlyAck.status,200,JSON.stringify(parentOnlyAck.body));
  const parentAck = await request('/announcements/ACK-ALL-NOTICE/acknowledge', parentToken, { method: 'POST' });
  assert.equal(parentAck.status, 200, JSON.stringify(parentAck.body));

  const concurrent = await Promise.all([
    request('/announcements/ACK-STUDENT-NOTICE/acknowledge', studentToken, { method: 'POST' }),
    request('/announcements/ACK-STUDENT-NOTICE/acknowledge', studentToken, { method: 'POST' }),
  ]);
  assert.ok(concurrent.every(result => result.status === 200), JSON.stringify(concurrent));
  assert.equal(await AnnouncementAcknowledgementModel.countDocuments({ announcement_id: 'ACK-STUDENT-NOTICE', user_id: student.record_id }), 1);

  const studentHistory = await request('/announcements/acknowledgements/mine', studentToken);
  assert.equal(studentHistory.status, 200);
  assert.match(studentHistory.cacheControl,/no-store/i);
  assert.match(studentHistory.cacheControl,/no-store/i);
  assert.deepEqual(arrayValue(studentHistory.body).map(row => stringProperty(row, 'announcement_id')), ['ACK-STUDENT-NOTICE']);
  const parentHistory = await request('/announcements/acknowledgements/mine', parentToken);
  assert.equal(parentHistory.status, 200);
  assert.match(parentHistory.cacheControl,/no-store/i);
  assert.match(parentHistory.cacheControl,/no-store/i);
  assert.deepEqual(arrayValue(parentHistory.body).map(row => stringProperty(row, 'announcement_id')).sort(), ['ACK-ALL-NOTICE','ACK-PARENT-NOTICE'].sort());

  const audits = await AuditLogModel.find({ action: 'Acknowledged School Notice', target_type: 'Announcement' }).lean();
  assert.ok(audits.some(row => row.user_id === student.record_id && row.target_id === 'ACK-STUDENT-NOTICE'));
  assert.ok(audits.some(row => row.user_id === parent.record_id && row.target_id === 'ACK-ALL-NOTICE'));

  const uniqueIndex = AnnouncementAcknowledgementModel.schema.indexes().find(([keys, options]) =>
    keys.announcement_id === 1 && keys.user_id === 1 && options.unique === true
  );
  assert.ok(uniqueIndex, 'A unique user/announcement index must prevent duplicate receipts.');
});
