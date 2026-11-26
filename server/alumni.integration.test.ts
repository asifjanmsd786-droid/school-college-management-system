import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import { router } from './routes.ts';
import { generateToken } from './auth.ts';
import { UserModel } from './models/User.ts';
import { AlumniRecordModel } from './models/AlumniRecord.ts';
import { AuditLogModel } from './models/AuditLog.ts';

const BASE_TEST_DATABASE_NAME = 'school_management_integration_test';
const TEST_DATABASE_NAME = `school_mgmt_it_alumni_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: any;
let baseUrl = '';
function token(user: { id: string; email: string; role: 'super_admin'|'teacher'; name: string }) {
  return generateToken({ ...user, linked_student_ids: [] });
}
async function request(path: string, auth: string, init: { method?: string; body?: unknown } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: init.method || 'GET',
    headers: { Authorization: `Bearer ${auth}`, ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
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
  if (!['127.0.0.1','localhost'].includes(parsed.hostname) || parsed.pathname.substring(1) !== BASE_TEST_DATABASE_NAME) throw new Error('Integration tests may only use the dedicated localhost test database.');
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error('A dedicated test JWT_SECRET must be provided by CI.');
  parsed.pathname = '/' + TEST_DATABASE_NAME;
  await mongoose.connect(parsed.toString());
  await mongoose.connection.db!.dropDatabase();
  const app = express(); app.use(express.json()); app.use(router);
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  if (server) await new Promise<void>((resolve,reject)=>server.close((err: Error|undefined)=>err?reject(err):resolve()));
  if (mongoose.connection.readyState===1) {
    await mongoose.connection.db!.dropDatabase();
    await mongoose.disconnect();
  }
});
test('real MongoDB: alumni records are admin-only, validated, consent-aware and audited', async () => {
  const admin = await UserModel.create({ record_id:'ALUMNI-ADMIN', email:'alumni.admin@example.test', password_hash:'test-only', name:'Alumni Admin', role:'super_admin', status:'active' });
  const teacher = await UserModel.create({ record_id:'ALUMNI-TEACHER', email:'alumni.teacher@example.test', password_hash:'test-only', name:'Alumni Teacher', role:'teacher', status:'active' });
  const adminToken = token({id:admin.record_id!,email:admin.email,role:'super_admin',name:admin.name});
  const teacherToken = token({id:teacher.record_id!,email:teacher.email,role:'teacher',name:teacher.name});
  const denied = await request('/admin/alumni',teacherToken);
  assert.equal(denied.status,403);
  const invalid = await request('/admin/alumni',adminToken,{method:'POST',body:{full_name:'A',graduation_year:1800,last_class:''}});
  assert.equal(invalid.status,400);
  const originalAuditCreate=(AuditLogModel as any).create;
  (AuditLogModel as any).create=async()=>{throw new Error('simulated alumni creation audit failure');};
  try{
    const failedCreate=await request('/admin/alumni',adminToken,{method:'POST',body:{full_name:'Audit Alumni',graduation_year:2021,last_class:'Class 12'}});
    assert.equal(failedCreate.status,500);
  }finally{(AuditLogModel as any).create=originalAuditCreate;}
  assert.equal(await AlumniRecordModel.countDocuments({full_name:'Audit Alumni'}),0,'Failed audit must roll back alumni creation.');
  const created = await request('/admin/alumni',adminToken,{method:'POST',body:{full_name:'Test Alumni',graduation_year:2020,last_class:'Class 12',contact_email:'alumni@example.test',contact_consent:false}});
  assert.equal(created.status,201,JSON.stringify(created.body));
  assert.match(created.cacheControl,/no-store/i);
  const id = created.body.alumni.alumni_id;
  assert.ok(id);
  const listed = await request('/admin/alumni?search=Test',adminToken);
  assert.equal(listed.status,200);
  assert.match(listed.cacheControl,/no-store/i);
  assert.equal(listed.body.alumni.length,1);
  assert.equal(listed.body.alumni[0].contact_consent,false);
  assert.equal((await request('/admin/alumni?status=Unknown',adminToken)).status,400,'Unknown status filters must be rejected.');
  assert.equal((await request('/admin/alumni?search=%5B.*%5D',adminToken)).status,200,'Search metacharacters must be treated as literal text.');
  assert.equal((await request('/admin/alumni/'+id,adminToken,{method:'PATCH',body:{contact_phone:'abc'}})).status,400,'Invalid phone values must be rejected.');
  assert.equal((await request('/admin/alumni/'+id,adminToken,{method:'PATCH',body:{}})).status,400,'Empty updates must be rejected.');
  const originalAuditForUpdate=(AuditLogModel as any).create;
  (AuditLogModel as any).create=async()=>{throw new Error('simulated alumni update audit failure');};
  try{
    const failedUpdate=await request('/admin/alumni/'+id,adminToken,{method:'PATCH',body:{status:'Inactive'}});
    assert.equal(failedUpdate.status,500);
  }finally{(AuditLogModel as any).create=originalAuditForUpdate;}
  assert.equal((await AlumniRecordModel.findOne({alumni_id:id}).lean())?.status,'Active','Failed audit must roll back alumni updates.');
  const updated = await request('/admin/alumni/'+id,adminToken,{method:'PATCH',body:{status:'Inactive',contact_consent:true,achievements:'University distinction'}});
  assert.equal(updated.status,200,JSON.stringify(updated.body));
  assert.match(updated.cacheControl,/no-store/i);
  assert.equal(updated.body.alumni.status,'Inactive');
  const stored = await AlumniRecordModel.findOne({alumni_id:id}).lean();
  assert.equal(stored?.contact_consent,true);
  assert.equal(stored?.updated_by_user_id,admin.record_id);
  const audit = await mongoose.connection.collection('auditlogs').find({target_type:'AlumniRecord',target_id:id}).toArray();
  assert.equal(audit.length,2,'Only committed create and update operations should be audited.');
});
