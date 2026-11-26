import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import { router } from './routes.ts';
import { generateToken } from './auth.ts';
import { UserModel } from './models/User.ts';
import { SchoolVisitorModel } from './models/SchoolVisitor.ts';
import { StudentModel } from './models/Student.ts';
import { AuditLogModel } from './models/AuditLog.ts';

const BASE_TEST_DATABASE_NAME = 'school_management_integration_test';
const TEST_DATABASE_NAME = `school_mgmt_it_visitors_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: any;
let baseUrl = '';
function token(user: { id: string; email: string; role: 'admin' | 'super_admin' | 'teacher'; name: string }) { return generateToken(user); }
async function request(path: string, auth: string, init: { method?: string; body?: unknown } = {}) {
  const response = await fetch(baseUrl + path, { method: init.method || 'GET', headers: { Authorization: 'Bearer ' + auth, ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }) });
  const raw = await response.text(); let body: any = null; try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
  return { status: response.status, body, cacheControl: response.headers.get('cache-control') || '' };
}
before(async () => {
  if (!mongoUri) throw new Error('MONGODB_TEST_URI is required for the real MongoDB integration suite.');
  const parsed = new URL(mongoUri);
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || parsed.pathname.substring(1) !== BASE_TEST_DATABASE_NAME) throw new Error('Visitor integration tests may only use the dedicated localhost test database.');
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error('A dedicated test JWT_SECRET is required.');
  parsed.pathname = '/' + TEST_DATABASE_NAME;
  await mongoose.connect(parsed.toString());
  await mongoose.connection.db!.dropDatabase();
  const app = express(); app.use(express.json()); app.use(router);
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  baseUrl = 'http://127.0.0.1:' + server.address().port;
});
after(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close((err: Error | undefined) => err ? reject(err) : resolve()));
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.db!.dropDatabase();
    await mongoose.disconnect();
  }
});
test('visitor management restricts roles and records check-in, check-out and audit events', async () => {
  const admin = await UserModel.create({ record_id: 'VISITOR-ADMIN', email: 'visitor.admin@example.test', password_hash: 'test-only', name: 'Visitor Admin', role: 'admin', status: 'active' });
  const teacher = await UserModel.create({ record_id: 'VISITOR-TEACHER', email: 'visitor.teacher@example.test', password_hash: 'test-only', name: 'Visitor Teacher', role: 'teacher', status: 'active' });
  await StudentModel.create({record_id:'VISITOR-STUDENT',admission_no:'VISITOR-ADM',roll_no:'01',full_name:'Visitor Student',father_name:'Visitor Parent',gender:'Male',class_name:'Class 5',section:'A',academic_status:'Active'});
  const adminToken = token({ id: admin.record_id!, email: admin.email, role: 'admin', name: admin.name });
  const teacherToken = token({ id: teacher.record_id!, email: teacher.email, role: 'teacher', name: teacher.name });
  assert.equal((await request('/admin/visitors', teacherToken)).status, 403);
  assert.equal((await request('/admin/visitors?status=Unknown', adminToken)).status, 400, 'Invalid visitor status filters must be rejected.');
  assert.equal((await request('/admin/visitors', adminToken, { method: 'POST', body: { visitor_name: 'A', phone: '123', purpose: 'Meeting', person_to_visit: 'Principal' } })).status, 400);
  assert.equal((await request('/admin/visitors',adminToken,{method:'POST',body:{visitor_name:'Bad phone',phone:'abcdefghijk',purpose:'Meeting',person_to_visit:'Principal'}})).status,400);
  const originalAuditCreate=(AuditLogModel as any).create;
  (AuditLogModel as any).create=async()=>{throw new Error('simulated visitor check-in audit failure');};
  try{
    const failedCheckin=await request('/admin/visitors',adminToken,{method:'POST',body:{visitor_name:'Audit Visitor',phone:'+923001234568',purpose:'Meeting',person_to_visit:'Principal'}});
    assert.equal(failedCheckin.status,500);
  }finally{(AuditLogModel as any).create=originalAuditCreate;}
  assert.equal(await SchoolVisitorModel.countDocuments({visitor_name:'Audit Visitor'}),0,'Failed audit must roll back visitor check-in.');
  const created = await request('/admin/visitors', adminToken, { method: 'POST', body: { visitor_name: 'Test Visitor', phone: '+923001234567', purpose: 'Parent meeting', person_to_visit: 'Principal', student_id:'VISITOR-STUDENT', student_name: 'Demo Student', vehicle_number: 'ABC-123' } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.match(created.cacheControl,/no-store/i);
  const id = created.body.visitor.visitor_id;
  assert.equal(created.body.visitor.status, 'CheckedIn');
  const queue = await request('/admin/visitors?status=CheckedIn', adminToken);
  assert.equal(queue.status, 200);
  assert.match(queue.cacheControl,/no-store/i); assert.equal(queue.body.visitors.length, 1);
  const originalAuditForCheckout=(AuditLogModel as any).create;
  (AuditLogModel as any).create=async()=>{throw new Error('simulated visitor checkout audit failure');};
  try{
    const failedCheckout=await request('/admin/visitors/'+id+'/checkout',adminToken,{method:'PATCH'});
    assert.equal(failedCheckout.status,500);
  }finally{(AuditLogModel as any).create=originalAuditForCheckout;}
  assert.equal((await SchoolVisitorModel.findOne({visitor_id:id}).lean())?.status,'CheckedIn','Failed audit must roll back checkout.');
  const checkoutAttempts=await Promise.all([
    request('/admin/visitors/'+id+'/checkout',adminToken,{method:'PATCH'}),
    request('/admin/visitors/'+id+'/checkout',adminToken,{method:'PATCH'}),
  ]);
  assert.deepEqual(checkoutAttempts.map(result=>result.status).sort((a,b)=>a-b),[200,409],JSON.stringify(checkoutAttempts));
  const checkedOut=checkoutAttempts.find(result=>result.status===200)!;
  assert.equal(checkedOut.body.visitor.status,'CheckedOut');
  assert.match(checkedOut.cacheControl,/no-store/i);
  assert.ok(checkedOut.body.visitor.check_out_at);
  assert.equal((await request('/admin/visitors/' + id + '/checkout', adminToken, { method: 'PATCH' })).status, 409);
  const stored = await SchoolVisitorModel.findOne({ visitor_id: id }).lean();
  assert.equal(stored?.status, 'CheckedOut');
  assert.equal(stored?.checked_in_by_user_id, admin.record_id);
});
