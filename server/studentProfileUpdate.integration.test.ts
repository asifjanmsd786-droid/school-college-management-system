import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import { router } from './routes.ts';
import { generateToken } from './auth.ts';
import { UserModel } from './models/User.ts';
import { StudentModel } from './models/Student.ts';
import { StudentProfileUpdateRequestModel } from './models/StudentProfileUpdateRequest.ts';
import { AuditLogModel } from './models/AuditLog.ts';

const TEST_DATABASE_NAME = 'school_management_integration_test';
const ISOLATED_DATABASE_NAME = `school_management_profile_update_integration_test_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: any;
let baseUrl = '';

function token(user: { id: string; email: string; role: 'parent' | 'super_admin' | 'student'; name: string; linked_id?: string; linked_student_ids?: string[] }) {
  return generateToken({ ...user, linked_student_ids: user.linked_student_ids || [] });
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
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || parsed.pathname.substring(1) !== TEST_DATABASE_NAME) {
    throw new Error(`Integration tests may only use localhost database "${TEST_DATABASE_NAME}". Refusing to connect elsewhere.`);
  }
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error('A dedicated 32+ character test JWT_SECRET must be provided by CI.');
  // Give this suite its own database: other integration suites clean up their
  // databases in after-hooks, and must never race this suite's collection setup.
  parsed.pathname = `/${ISOLATED_DATABASE_NAME}`;
  await mongoose.connect(parsed.toString());
  // CI provisions a fresh MongoDB container per workflow run. Use a per-process
  // database and avoid dropDatabase(): concurrent test workers can otherwise
  // race MongoDB's database-drop lifecycle while indexes are being created.
  await StudentProfileUpdateRequestModel.createIndexes();
  // MongoDB cannot implicitly create a collection on its first write inside a transaction.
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
  await mongoose.disconnect();
});

test('real MongoDB: profile update requests enforce ownership, uniqueness, preserve blank fields, and roll back audit failures', async () => {
  const parent = await UserModel.create({ record_id: 'PROFILE-PARENT', email: 'profile.parent@example.test', password_hash: 'test-only', name: 'Profile Parent', role: 'parent', status: 'active', linked_student_ids: ['PROFILE-STUDENT-A'] });
  const studentUser = await UserModel.create({ record_id: 'PROFILE-STUDENT-USER', email: 'profile.student@example.test', password_hash: 'test-only', name: 'Profile Student', role: 'student', status: 'active', linked_id: 'PROFILE-STUDENT-A' });
  const admin = await UserModel.create({ record_id: 'PROFILE-ADMIN', email: 'profile.admin@example.test', password_hash: 'test-only', name: 'Profile Admin', role: 'super_admin', status: 'active' });
  const outsider = await UserModel.create({ record_id: 'PROFILE-OUTSIDER', email: 'profile.outsider@example.test', password_hash: 'test-only', name: 'Other Parent', role: 'parent', status: 'active' });
  await StudentModel.create([
    { record_id: 'PROFILE-STUDENT-A', admission_no: 'ADM-PROFILE-A', roll_no: '01', full_name: 'Profile Student A', father_name: 'Profile Parent', gender: 'Male', class_name: 'Class 5', section: 'A', user_id: studentUser.record_id, parent_user_id: parent.record_id, academic_status: 'Active', contact_no: 'OLD-CONTACT', address: 'Old Address', emergency_contact: 'OLD-EMERGENCY' },
    { record_id: 'PROFILE-STUDENT-B', admission_no: 'ADM-PROFILE-B', roll_no: '02', full_name: 'Unlinked Student B', father_name: 'Other Parent', gender: 'Female', class_name: 'Class 6', section: 'B', academic_status: 'Active' },
  ]);
  const parentToken = token({ id: parent.record_id!, email: parent.email, role: 'parent', name: parent.name, linked_student_ids: ['PROFILE-STUDENT-A'] });
  const studentToken = token({ id: studentUser.record_id!, email: studentUser.email, role: 'student', name: studentUser.name, linked_id: 'PROFILE-STUDENT-A' });
  const staleStudentToken = token({ id: studentUser.record_id!, email: studentUser.email, role: 'student', name: studentUser.name, linked_id: 'PROFILE-STUDENT-B' });
  const adminToken = token({ id: admin.record_id!, email: admin.email, role: 'super_admin', name: admin.name });
  const outsiderToken = token({ id: outsider.record_id!, email: outsider.email, role: 'parent', name: outsider.name });

  const denied = await request('/student/profile-update-requests', outsiderToken, { method: 'POST', body: { student_id: 'PROFILE-STUDENT-A', changes: { address: 'Other Address' }, reason: 'Correct my record please.' } });
  assert.equal(denied.status, 403, JSON.stringify(denied.body));
  const staleLinkDenied = await request('/student/profile-update-requests', staleStudentToken, { method: 'POST', body: { student_id: 'PROFILE-STUDENT-B', changes: { address: 'Stale token must not access this profile' }, reason: 'Attempt with an outdated student link.' } });
  assert.equal(staleLinkDenied.status, 403, JSON.stringify(staleLinkDenied.body));
  const malformedObjectId=await request('/student/profile-update-requests',studentToken,{method:'POST',body:{student_id:'abcdefghijkl',changes:{address:'Malformed ID must be denied'},reason:'Malformed ObjectId-shaped student identifier.'}});
  assert.equal(malformedObjectId.status,403,'Non-hex ObjectId-like student identifiers must be denied without a cast exception.');
  const submitted = await request('/student/profile-update-requests', parentToken, { method: 'POST', body: { student_id: 'PROFILE-STUDENT-A', changes: { address: 'New Address' }, reason: 'Address changed recently.' } });
  assert.match(submitted.cacheControl,/no-store/i);
  assert.equal(submitted.status, 201, JSON.stringify(submitted.body));
  const requestId = submitted.body.request.request_id;
  const approved = await request('/admin/profile-update-requests/' + requestId + '/review', adminToken, { method: 'PATCH', body: { status: 'Approved', review_note: '' } });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  let student = await StudentModel.findOne({ record_id: 'PROFILE-STUDENT-A' }).lean();
  assert.equal(student?.address, 'New Address');
  assert.equal(student?.contact_no, 'OLD-CONTACT', 'Blank fields must never clear existing student data.');
  assert.equal(student?.emergency_contact, 'OLD-EMERGENCY');

  const parentHistory=await request('/student/profile-update-requests',parentToken);
  assert.equal(parentHistory.status,200);
  assert.match(parentHistory.cacheControl,/no-store/i);
  assert.ok(parentHistory.body.requests.some((row:any)=>row.request_id===requestId));
  const studentHistory=await request('/student/profile-update-requests',studentToken);
  assert.equal(studentHistory.status,200);
  assert.match(studentHistory.cacheControl,/no-store/i);
  assert.ok(studentHistory.body.requests.some((row:any)=>row.request_id===requestId),'Student can see parent-submitted requests for their own profile.');
  const originalAuditForSubmit=(AuditLogModel as any).create;
  (AuditLogModel as any).create=async()=>{throw new Error('simulated profile submission audit failure');};
  try{
    const failedSubmit=await request('/student/profile-update-requests',studentToken,{method:'POST',body:{student_id:'PROFILE-STUDENT-A',changes:{emergency_contact:'FAILED-CONTACT'},reason:'Audit rollback submission.'}});
    assert.equal(failedSubmit.status,500);
  }finally{(AuditLogModel as any).create=originalAuditForSubmit;}
  assert.equal(await StudentProfileUpdateRequestModel.countDocuments({student_id:'PROFILE-STUDENT-A',status:'Pending'}),0,'Failed audit must roll back request creation.');
  const duplicateAttempts = await Promise.all([
    request('/student/profile-update-requests', studentToken, { method: 'POST', body: { student_id: 'PROFILE-STUDENT-A', changes: { contact_no: 'NEW-CONTACT' }, reason: 'Update contact number.' } }),
    request('/student/profile-update-requests', studentToken, { method: 'POST', body: { student_id: 'PROFILE-STUDENT-A', changes: { emergency_contact: 'NEW-EMERGENCY' }, reason: 'Update emergency contact.' } }),
  ]);
  assert.deepEqual(duplicateAttempts.map(result => result.status).sort(), [201, 409], JSON.stringify(duplicateAttempts));
  const pending = await StudentProfileUpdateRequestModel.findOne({ student_id: 'PROFILE-STUDENT-A', status: 'Pending' }).lean();
  const adminQueueResponse=await request('/admin/profile-update-requests',adminToken);
  assert.equal(adminQueueResponse.status,200);
  assert.match(adminQueueResponse.cacheControl,/no-store/i);
  assert.ok(pending);

  const originalAuditCreate = AuditLogModel.create;
  (AuditLogModel as any).create = async () => { throw new Error('simulated profile audit failure'); };
  try {
    const failedReview = await request('/admin/profile-update-requests/' + pending!.request_id + '/review', adminToken, { method: 'PATCH', body: { status: 'Approved', review_note: '' } });
    assert.equal(failedReview.status, 500);
  } finally {
    (AuditLogModel as any).create = originalAuditCreate;
  }
  student = await StudentModel.findOne({ record_id: 'PROFILE-STUDENT-A' }).lean();
  assert.equal(student?.contact_no, 'OLD-CONTACT');
  const staleField=pending!.changes.contact_no?'contact_no':'emergency_contact';
  const previousValue=String((await StudentModel.findOne({record_id:'PROFILE-STUDENT-A'}).lean())?.[staleField]||'');
  await StudentModel.updateOne({record_id:'PROFILE-STUDENT-A'},{$set:{[staleField]:'CHANGED-ELSEWHERE'}});
  const staleApproval=await request('/admin/profile-update-requests/'+pending!.request_id+'/review',adminToken,{method:'PATCH',body:{status:'Approved',review_note:'Stale proposal'}});
  assert.equal(staleApproval.status,409,'An outdated profile proposal must not overwrite newer student data.');
  await StudentModel.updateOne({record_id:'PROFILE-STUDENT-A'},{$set:{[staleField]:previousValue}});
  assert.equal(student?.emergency_contact, 'OLD-EMERGENCY');
  await StudentModel.create({record_id:'PROFILE-STUDENT-INACTIVE',admission_no:'ADM-PROFILE-INACTIVE',roll_no:'03',full_name:'Inactive Profile Student',father_name:'Profile Parent',gender:'Male',class_name:'Class 7',section:'A',user_id:'PROFILE-INACTIVE-USER',parent_user_id:parent.record_id,academic_status:'Inactive',contact_no:'INACTIVE-OLD',address:'Inactive Address',emergency_contact:'INACTIVE-EMERGENCY'});
  const inactiveRequest=await StudentProfileUpdateRequestModel.create({request_id:'profile_inactive_review',student_id:'PROFILE-STUDENT-INACTIVE',student_name:'Inactive Profile Student',class_name:'Class 7',section:'A',requested_by_user_id:parent.record_id,requested_by_name:parent.name,requested_by_role:'parent',changes:{address:'Must not apply'},original_values:{contact_no:'INACTIVE-OLD',address:'Inactive Address',emergency_contact:'INACTIVE-EMERGENCY'},reason:'Test inactive approval guard.',status:'Pending'});
  const inactiveApproval=await request('/admin/profile-update-requests/'+inactiveRequest.request_id+'/review',adminToken,{method:'PATCH',body:{status:'Approved',review_note:'Attempt inactive approval'}});
  assert.equal(inactiveApproval.status,409,'Inactive student profile changes must not be approved.');
  assert.equal((await StudentModel.findOne({record_id:'PROFILE-STUDENT-INACTIVE'}).lean())?.address,'Inactive Address');
  assert.equal((await StudentProfileUpdateRequestModel.findOne({request_id:inactiveRequest.request_id}).lean())?.status,'Pending');
  const stillPending = await StudentProfileUpdateRequestModel.findOne({ request_id: pending!.request_id }).lean();
  assert.equal(stillPending?.status, 'Pending', 'Audit failure must roll back the review decision.');
  await UserModel.updateOne({record_id:'PROFILE-PARENT'},{$set:{linked_student_ids:[],linked_id:''}});
  await StudentModel.updateOne({record_id:'PROFILE-STUDENT-A'},{$set:{parent_user_id:''}});
  const historyAfterUnlink=await request('/student/profile-update-requests',parentToken);
  assert.equal(historyAfterUnlink.status,200);
  assert.equal(historyAfterUnlink.body.requests.length,0);
  const deniedAfterUnlink=await request('/student/profile-update-requests',parentToken,{method:'POST',body:{student_id:'PROFILE-STUDENT-A',changes:{address:'No access'},reason:'Should be denied.'}});
  assert.equal(deniedAfterUnlink.status,403);
});
