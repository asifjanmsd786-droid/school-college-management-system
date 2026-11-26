import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import { router } from './routes.ts';
import { generateToken } from './auth.ts';
import { UserModel } from './models/User.ts';
import { AnnouncementModel } from './models/Announcement.ts';
import { AuditLogModel } from './models/AuditLog.ts';

const BASE_TEST_DATABASE_NAME = 'school_management_integration_test';
const TEST_DATABASE_NAME = `school_mgmt_it_announcement_scheduling_${process.pid}`;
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
  return { status: response.status, body, cacheControl: response.headers.get('cache-control') || '' };
}

before(async () => {
  if (!mongoUri) throw new Error('MONGODB_TEST_URI is required for the real MongoDB integration suite.');
  const parsed = new URL(mongoUri);
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || parsed.pathname.substring(1) !== BASE_TEST_DATABASE_NAME) {
    throw new Error(`Integration tests may only use localhost database "${BASE_TEST_DATABASE_NAME}". Refusing to connect elsewhere.`);
  }
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error('A dedicated 32+ character test JWT_SECRET must be provided by CI.');
  parsed.pathname = '/' + TEST_DATABASE_NAME;
  await mongoose.connect(parsed.toString());
  await mongoose.connection.db!.dropDatabase();
  await AnnouncementModel.createCollection();
  await AnnouncementModel.init();
  await AuditLogModel.createCollection();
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
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.db!.dropDatabase();
    await mongoose.disconnect();
  }
});

test('real MongoDB: scheduled announcements stay hidden until due, then publish automatically', async () => {
  const admin = await UserModel.create({ record_id: 'ANNOUNCEMENT-ADMIN', email: 'announcement.admin@example.test', password_hash: 'test-only', name: 'Announcement Admin', role: 'super_admin', status: 'active' });
  const student = await UserModel.create({ record_id: 'ANNOUNCEMENT-STUDENT', email: 'announcement.student@example.test', password_hash: 'test-only', name: 'Announcement Student', role: 'student', status: 'active' });
  const adminToken = token({ id: admin.record_id!, email: admin.email, role: 'super_admin', name: admin.name });
  const studentToken = token({ id: student.record_id!, email: student.email, role: 'student', name: student.name });

  const invalid = await request('/announcements', adminToken, { method: 'POST', body: { title: 'Scheduled notice', content: 'A valid notice body for testing.', scheduled_at: 'not-a-date' } });
  assert.equal(invalid.status, 400);
  assert.equal((await request('/announcements',adminToken,{method:'POST',body:{title:'Bad calendar date',content:'This date is invalid.',date:'2026-02-31'}})).status,400);
  assert.equal((await request('/announcements',adminToken,{method:'POST',body:{title:'Bad month',content:'Invalid month.',date:'2026-13-01'}})).status,400);
  assert.equal((await request('/announcements',adminToken,{method:'POST',body:{title:'Ambiguous schedule',content:'No timezone offset.',scheduled_at:'2026-11-24T09:00'}})).status,400);
  assert.equal((await request('/announcements',adminToken,{method:'POST',body:{title:'Bad publish flag',content:'Boolean validation test.',published:'false'}})).status,400);
  const originalAuditCreate=(AuditLogModel as any).create;
  (AuditLogModel as any).create=async()=>{throw new Error('simulated announcement create audit failure');};
  try{
    const failedCreate=await request('/announcements',adminToken,{method:'POST',body:{title:'Audit rollback announcement',content:'This must roll back.',audience:'Students'}});
    assert.equal(failedCreate.status,500);
  }finally{(AuditLogModel as any).create=originalAuditCreate;}
  assert.equal(await AnnouncementModel.countDocuments({title:'Audit rollback announcement'}),0,'Failed audit must roll back announcement creation.');

  const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const created = await request('/announcements', adminToken, { method: 'POST', body: { title: 'Scheduled notice', content: 'A valid notice body for testing.', category: 'General', audience: 'Students', priority: 'High', scheduled_at: future } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.published, false);
  assert.match(created.cacheControl,/no-store/i);
  assert.equal(new Date(created.body.scheduled_at).toISOString(), future);

  const studentBefore = await request('/announcements', studentToken);
  assert.equal(studentBefore.status, 200);
  assert.match(studentBefore.cacheControl,/no-store/i);
  assert.equal(studentBefore.body.some((item: any) => item.id === created.body.id), false, 'future scheduled notices must remain hidden from students');
  const adminBefore = await request('/announcements', adminToken);
  assert.equal(adminBefore.status, 200);
  assert.match(adminBefore.cacheControl,/no-store/i);
  assert.equal(adminBefore.body.some((item: any) => item.id === created.body.id), true, 'admins can review scheduled notices');

  await AnnouncementModel.updateOne({ record_id: created.body.id }, { $set: { scheduled_at: new Date(Date.now() - 1000) } });
  const studentAfter = await request('/announcements', studentToken);
  assert.equal(studentAfter.status, 200);
  const published = studentAfter.body.find((item: any) => item.id === created.body.id);
  assert.ok(published, 'due announcements should become visible automatically on the next announcements read');
  assert.equal(published.published, true);
  assert.equal(published.scheduled_at, undefined);
  const editable=await request('/announcements',adminToken,{method:'POST',body:{title:'Editable notice',content:'Initial content.',audience:'Students'}});
  assert.equal(editable.status,201);
  const updateFuture=new Date(Date.now()+2*60*60*1000).toISOString();
  const scheduledUpdate=await request('/announcements/'+encodeURIComponent(editable.body.id),adminToken,{method:'PUT',body:{scheduled_at:updateFuture}});
  assert.equal(scheduledUpdate.status,200,JSON.stringify(scheduledUpdate.body));
  assert.equal(scheduledUpdate.body.published,false);
  assert.equal(new Date(scheduledUpdate.body.scheduled_at).toISOString(),updateFuture);
  const originalAuditForUpdate=(AuditLogModel as any).create;
  (AuditLogModel as any).create=async()=>{throw new Error('simulated announcement update audit failure');};
  try{
    const failedUpdate=await request('/announcements/'+encodeURIComponent(editable.body.id),adminToken,{method:'PUT',body:{title:'Must not persist'}});
    assert.equal(failedUpdate.status,500);
  }finally{(AuditLogModel as any).create=originalAuditForUpdate;}
  assert.equal((await AnnouncementModel.findOne({record_id:editable.body.id}).lean())?.title,'Editable notice','Failed audit must roll back announcement updates.');
  const publishNow=await request('/announcements/'+encodeURIComponent(editable.body.id),adminToken,{method:'PUT',body:{scheduled_at:new Date(Date.now()-1000).toISOString()}});
  assert.equal(publishNow.status,200);
  assert.equal(publishNow.body.published,true);
  assert.equal(publishNow.body.scheduled_at,undefined);
  const originalAuditForDelete=(AuditLogModel as any).create;
  (AuditLogModel as any).create=async()=>{throw new Error('simulated announcement delete audit failure');};
  try{
    const failedDelete=await request('/announcements/'+encodeURIComponent(editable.body.id),adminToken,{method:'DELETE'});
    assert.equal(failedDelete.status,500);
  }finally{(AuditLogModel as any).create=originalAuditForDelete;}
  assert.ok(await AnnouncementModel.findOne({record_id:editable.body.id}).lean(),'Failed audit must roll back announcement deletion.');
  const deleted=await request('/announcements/'+encodeURIComponent(editable.body.id),adminToken,{method:'DELETE'});
  assert.equal(deleted.status,200);
  assert.match(deleted.cacheControl,/no-store/i);
});
