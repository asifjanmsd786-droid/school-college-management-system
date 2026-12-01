import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import { router } from './routes.ts';
import { generateToken } from './auth.ts';
import { UserModel } from './models/User.ts';
import { StudentModel } from './models/Student.ts';
import { StudentFeedbackModel } from './models/StudentFeedback.ts';
import { StudentPickupContactModel } from './models/StudentPickupContact.ts';
import { AuditLogModel } from './models/AuditLog.ts';

const BASE_TEST_DATABASE_NAME = 'school_management_integration_test';
const TEST_DATABASE_NAME = `school_mgmt_it_feedback_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: any;
let baseUrl = '';

function token(user: { id: string; email: string; role: 'parent' | 'super_admin' | 'teacher' | 'student'; name: string; linked_id?: string; linked_student_ids?: string[] }) {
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
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || parsed.pathname.substring(1) !== BASE_TEST_DATABASE_NAME) {
    throw new Error(`Integration tests may only use localhost database "${BASE_TEST_DATABASE_NAME}". Refusing to connect elsewhere.`);
  }
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error('A dedicated 32+ character test JWT_SECRET must be provided by CI.');
  parsed.pathname = '/' + TEST_DATABASE_NAME;
  await mongoose.connect(parsed.toString());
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
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.db!.dropDatabase();
    await mongoose.disconnect();
  }
});

test('real MongoDB: feedback submission enforces linked-student ownership and admin-only review with audit trail', async () => {
  const parent = await UserModel.create({ record_id: 'FEEDBACK-PARENT', email: 'feedback.parent@example.test', password_hash: 'test-only', name: 'Feedback Parent', role: 'parent', status: 'active', linked_student_ids: ['FEEDBACK-STUDENT-A'] });
  const studentUser = await UserModel.create({ record_id: 'FEEDBACK-STUDENT-USER', email: 'feedback.student@example.test', password_hash: 'test-only', name: 'Feedback Student', role: 'student', status: 'active', linked_id: 'FEEDBACK-STUDENT-A' });
  const admin = await UserModel.create({ record_id: 'FEEDBACK-ADMIN', email: 'feedback.admin@example.test', password_hash: 'test-only', name: 'Feedback Admin', role: 'super_admin', status: 'active' });
  const outsider = await UserModel.create({ record_id: 'FEEDBACK-OUTSIDER', email: 'feedback.outsider@example.test', password_hash: 'test-only', name: 'Unrelated Parent', role: 'parent', status: 'active' });
  const teacher = await UserModel.create({ record_id: 'FEEDBACK-TEACHER', email: 'feedback.teacher@example.test', password_hash: 'test-only', name: 'Feedback Teacher', role: 'teacher', status: 'active' });

  await StudentModel.create([
    { record_id: 'FEEDBACK-STUDENT-A', admission_no: 'ADM-FEEDBACK-A', roll_no: '01', full_name: 'Feedback Student A', father_name: 'Feedback Parent', gender: 'Male', class_name: 'Class 5', section: 'A', user_id: studentUser.record_id, parent_user_id: parent.record_id, academic_status: 'Active' },
    { record_id: 'FEEDBACK-STUDENT-B', admission_no: 'ADM-FEEDBACK-B', roll_no: '02', full_name: 'Unlinked Student B', father_name: 'Other Parent', gender: 'Female', class_name: 'Class 6', section: 'B', academic_status: 'Active' },
  ]);

  const parentToken = token({ id: parent.record_id!, email: parent.email, role: 'parent', name: parent.name, linked_student_ids: ['FEEDBACK-STUDENT-A'] });
  const studentToken = token({ id: studentUser.record_id!, email: studentUser.email, role: 'student', name: studentUser.name });
  const staleStudentToken = token({ id: studentUser.record_id!, email: studentUser.email, role: 'student', name: studentUser.name, linked_id: 'FEEDBACK-STUDENT-B' });
  const adminToken = token({ id: admin.record_id!, email: admin.email, role: 'super_admin', name: admin.name });
  const outsiderToken = token({ id: outsider.record_id!, email: outsider.email, role: 'parent', name: outsider.name });
  const teacherToken = token({ id: teacher.record_id!, email: teacher.email, role: 'teacher', name: teacher.name });

  const invalid = await request('/student/feedback', studentToken, { method: 'POST', body: { student_id: 'FEEDBACK-STUDENT-A', category: 'Invalid', subject: 'Concern', message: 'This is a sufficiently long message.' } });
  assert.equal(invalid.status, 400);

  const denied = await request('/student/feedback', outsiderToken, { method: 'POST', body: { student_id: 'FEEDBACK-STUDENT-A', category: 'Safety', subject: 'Safety concern', message: 'This is a sufficiently long message.' } });
  assert.equal(denied.status, 403);
  const staleLinkDenied = await request('/student/feedback', staleStudentToken, { method: 'POST', body: { student_id: 'FEEDBACK-STUDENT-B', category: 'Safety', subject: 'Stale link attempt', message: 'A stale token must not authorize another student.' } });
  assert.equal(staleLinkDenied.status, 403, JSON.stringify(staleLinkDenied.body));

  const originalAuditCreate=(AuditLogModel as any).create;
  (AuditLogModel as any).create=async()=>{throw new Error('simulated feedback submission audit failure');};
  try{
    const failedSubmit=await request('/student/feedback',parentToken,{method:'POST',body:{student_id:'FEEDBACK-STUDENT-A',category:'Academic',subject:'Audit rollback',message:'This message must not persist when audit fails.'}});
    assert.equal(failedSubmit.status,500);
  }finally{(AuditLogModel as any).create=originalAuditCreate;}
  assert.equal(await StudentFeedbackModel.countDocuments({subject:'Audit rollback'}),0,'Failed audit must roll back feedback submission.');
  const submitted = await request('/student/feedback', parentToken, { method: 'POST', body: { student_id: 'FEEDBACK-STUDENT-A', category: 'Safety', subject: 'Gate safety concern', message: 'Please review the school gate safety arrangements.' } });
  assert.equal(submitted.status, 201, JSON.stringify(submitted.body));
  assert.match(submitted.cacheControl,/no-store/i);
  const feedbackId = submitted.body.feedback.feedback_id;
  assert.ok(feedbackId);

  const studentHistory = await request('/student/feedback', studentToken);
  assert.equal(studentHistory.status, 200);
  assert.match(studentHistory.cacheControl,/no-store/i);
  assert.equal(studentHistory.body.feedback.length, 1, 'students can see feedback attached to their own record even when a parent submitted it.');
  const parentHistory = await request('/student/feedback', parentToken);
  assert.equal(parentHistory.status, 200);
  assert.match(parentHistory.cacheControl,/no-store/i);
  assert.equal(parentHistory.body.feedback.length, 1);

  const teacherQueue = await request('/admin/feedback', teacherToken);
  assert.equal(teacherQueue.status, 403);
  const outsiderReview = await request(`/admin/feedback/${feedbackId}/review`, outsiderToken, { method: 'PATCH', body: { status: 'Resolved', admin_response: 'Reviewed.' } });
  assert.equal(outsiderReview.status, 403);

  const resolveWithoutResponse = await request(`/admin/feedback/${feedbackId}/review`, adminToken, { method: 'PATCH', body: { status: 'Resolved', admin_response: '' } });
  assert.equal(resolveWithoutResponse.status, 400);

  const originalAuditForReview=(AuditLogModel as any).create;
  (AuditLogModel as any).create=async()=>{throw new Error('simulated feedback review audit failure');};
  try{
    const failedReview=await request('/admin/feedback/'+feedbackId+'/review',adminToken,{method:'PATCH',body:{status:'UnderReview',admin_response:'Should roll back.'}});
    assert.equal(failedReview.status,500);
  }finally{(AuditLogModel as any).create=originalAuditForReview;}
  assert.equal((await StudentFeedbackModel.findOne({feedback_id:feedbackId}).lean())?.status,'Submitted','Failed audit must roll back feedback review.');
  const underReview = await request(`/admin/feedback/${feedbackId}/review`, adminToken, { method: 'PATCH', body: { status: 'UnderReview', admin_response: 'The school is reviewing this report.' } });
  assert.equal(underReview.status, 200, JSON.stringify(underReview.body));
  assert.equal(underReview.body.feedback.status, 'UnderReview');

  const adminQueueBeforeResolution=await request('/admin/feedback',adminToken);
  assert.match(adminQueueBeforeResolution.cacheControl,/no-store/i);
  const resolved = await request(`/admin/feedback/${feedbackId}/review`, adminToken, { method: 'PATCH', body: { status: 'Resolved', admin_response: 'The gate duty schedule has been reviewed.' } });
  assert.equal(resolved.status, 200, JSON.stringify(resolved.body));
  assert.equal(resolved.body.feedback.status, 'Resolved');

  const closedMutation = await request(`/admin/feedback/${feedbackId}/review`, adminToken, { method: 'PATCH', body: { status: 'Dismissed', admin_response: '' } });
  assert.equal(closedMutation.status, 409);
  const stored = await StudentFeedbackModel.findOne({ feedback_id: feedbackId }).lean();
  assert.equal(stored?.status, 'Resolved');
  assert.equal(stored?.admin_response, 'The gate duty schedule has been reviewed.');
  assert.equal(stored?.reviewed_by_user_id, admin.record_id);
  const auditRows = await AuditLogModel.find({ target_type: 'StudentFeedback', target_id: feedbackId }).lean();
  assert.equal(auditRows.length, 3, 'submission, under-review and resolution must be audited');

  // Preserve pickup-contact audit atomicity coverage in a correctly-created pickup fixture.
  const pickupCreated = await request('/parent/pickup-contacts', parentToken, { method: 'POST', body: {
    student_id: 'FEEDBACK-STUDENT-A', contact_name: 'Trusted Pickup Person',
    relationship: 'Uncle', phone: '03012345678', note: 'Integration test contact',
  } });
  assert.equal(pickupCreated.status, 201, JSON.stringify(pickupCreated.body));
  const pickupId = pickupCreated.body.contact.contact_id as string;
  const originalPickupAuditCreate = (AuditLogModel as any).create;
  (AuditLogModel as any).create = async () => { throw new Error('simulated pickup review audit failure'); };
  try {
    const failedPickupReview = await request('/admin/pickup-contacts/' + encodeURIComponent(pickupId) + '/review', adminToken, {
      method: 'PATCH', body: { status: 'Approved', review_note: 'Must roll back.' },
    });
    assert.equal(failedPickupReview.status, 500);
  } finally {
    (AuditLogModel as any).create = originalPickupAuditCreate;
  }
  assert.equal(
    (await StudentPickupContactModel.findOne({ contact_id: pickupId }).lean())?.status,
    'Pending',
    'Failed pickup review audit must roll back approval.',
  );
  const adminQueue = await request('/admin/feedback', adminToken);
  assert.equal(adminQueue.status, 200);
  assert.equal(adminQueue.body.feedback.length, 1);
  await UserModel.updateOne({record_id:'FEEDBACK-PARENT'},{$set:{linked_student_ids:[],linked_id:''}});
  await StudentModel.updateOne({record_id:'FEEDBACK-STUDENT-A'},{$set:{parent_user_id:''}});
  const parentHistoryAfterUnlink=await request('/student/feedback',parentToken);
  assert.equal(parentHistoryAfterUnlink.status,200);
  assert.equal(parentHistoryAfterUnlink.body.feedback.length,0);
  const submitAfterUnlink=await request('/student/feedback',parentToken,{method:'POST',body:{student_id:'FEEDBACK-STUDENT-A',category:'Safety',subject:'After unlink',message:'This must be denied after unlinking.'}});
  assert.equal(submitAfterUnlink.status,403);
});
