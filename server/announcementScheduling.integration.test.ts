import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import { router } from './routes.ts';
import { generateToken } from './auth.ts';
import { UserModel } from './models/User.ts';
import { AnnouncementModel } from './models/Announcement.ts';

const TEST_DATABASE_NAME = 'school_management_integration_test';
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: any;
let baseUrl = '';

function token(user: { id: string; email: string; role: 'super_admin' | 'student'; name: string }) {
  return generateToken({ ...user, linked_student_ids: [] });
}
async function request(path: string, auth?: string, init: { method?: string; body?: unknown } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: init.method || 'GET',
    headers: { ...(auth ? { Authorization: `Bearer ${auth}` } : {}), ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const raw = await response.text();
  let body: any = null;
  try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
  return { status: response.status, body };
}

before(async () => {
  if (!mongoUri) throw new Error('MONGODB_TEST_URI is required for the real MongoDB integration suite.');
  const parsed = new URL(mongoUri);
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || parsed.pathname.substring(1) !== TEST_DATABASE_NAME) {
    throw new Error(`Integration tests may only use localhost database "${TEST_DATABASE_NAME}". Refusing to connect elsewhere.`);
  }
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error('A dedicated 32+ character test JWT_SECRET must be provided by CI.');
  await mongoose.connect(mongoUri);
  await mongoose.connection.db!.dropDatabase();
  const app = express();
  app.use(express.json());
  app.use(router);
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  const address = server.address();
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close((err: Error | undefined) => err ? reject(err) : resolve()));
  if (mongoose.connection.readyState === 1) await mongoose.connection.db!.dropDatabase();
  await mongoose.disconnect();
});

test('real MongoDB: scheduled announcements stay hidden until due, then publish automatically', async () => {
  const admin = await UserModel.create({ record_id: 'ANNOUNCEMENT-ADMIN', email: 'announcement.admin@example.test', password_hash: 'test-only', name: 'Announcement Admin', role: 'super_admin', status: 'active' });
  const student = await UserModel.create({ record_id: 'ANNOUNCEMENT-STUDENT', email: 'announcement.student@example.test', password_hash: 'test-only', name: 'Announcement Student', role: 'student', status: 'active' });
  const adminToken = token({ id: admin.record_id!, email: admin.email, role: 'super_admin', name: admin.name });
  const studentToken = token({ id: student.record_id!, email: student.email, role: 'student', name: student.name });

  const invalid = await request('/announcements', adminToken, { method: 'POST', body: { title: 'Scheduled notice', content: 'A valid notice body for testing.', scheduled_at: 'not-a-date' } });
  assert.equal(invalid.status, 400);

  const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const created = await request('/announcements', adminToken, { method: 'POST', body: { title: 'Scheduled notice', content: 'A valid notice body for testing.', category: 'General', audience: 'Students', priority: 'High', scheduled_at: future } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.published, false);
  assert.equal(new Date(created.body.scheduled_at).toISOString(), future);

  const studentBefore = await request('/announcements', studentToken);
  assert.equal(studentBefore.status, 200);
  assert.equal(studentBefore.body.some((item: any) => item.id === created.body.id), false, 'future scheduled notices must remain hidden from students');
  const adminBefore = await request('/announcements', adminToken);
  assert.equal(adminBefore.status, 200);
  assert.equal(adminBefore.body.some((item: any) => item.id === created.body.id), true, 'admins can review scheduled notices');

  await AnnouncementModel.updateOne({ record_id: created.body.id }, { $set: { scheduled_at: new Date(Date.now() - 1000) } });
  const studentAfter = await request('/announcements', studentToken);
  assert.equal(studentAfter.status, 200);
  const published = studentAfter.body.find((item: any) => item.id === created.body.id);
  assert.ok(published, 'due announcements should become visible automatically on the next announcements read');
  assert.equal(published.published, true);
  assert.equal(published.scheduled_at, undefined);
});
