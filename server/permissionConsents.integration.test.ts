import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import { router } from './routes.ts';
import { generateToken } from './auth.ts';
import { UserModel } from './models/User.ts';
import { StudentModel } from './models/Student.ts';
import { PermissionConsentModel } from './models/PermissionConsent.ts';
import { AuditLogModel } from './models/AuditLog.ts';

const BASE_TEST_DATABASE_NAME = 'school_management_integration_test';
const TEST_DATABASE_NAME = `school_mgmt_it_consent_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: any;
let baseUrl = '';

function token(id: string, email: string, role: 'parent' | 'student' | 'admin' | 'teacher', name: string, linkedStudentIds: string[] = [], linkedId?: string) {
  return generateToken({ id, email, role, name, linked_student_ids: linkedStudentIds, linked_id: linkedId });
}
async function request(path: string, auth: string, init: { method?: string; body?: unknown } = {}) {
  const response = await fetch(baseUrl + path, {
    method: init.method || 'GET',
    headers: { Authorization: 'Bearer ' + auth, ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const raw = await response.text();
  let body: any = null;
  try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
  return { status: response.status, body, cacheControl: response.headers.get('cache-control') || '' };
}

before(async () => {
  if (!mongoUri) throw new Error('MONGODB_TEST_URI is required for permission-consent integration tests.');
  const parsed = new URL(mongoUri);
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || parsed.pathname.replace(/^\//, '') !== BASE_TEST_DATABASE_NAME) {
    throw new Error('Permission-consent tests may only use localhost and the isolated integration-test database.');
  }
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error('A dedicated test JWT_SECRET is required.');
  parsed.pathname = '/' + TEST_DATABASE_NAME;
  await mongoose.connect(parsed.toString());
  // Reset only this PID-scoped disposable database before index creation.
  await mongoose.connection.db!.dropDatabase();
  await Promise.all([UserModel.init(), StudentModel.init(), PermissionConsentModel.init(), AuditLogModel.init()]);
  await PermissionConsentModel.createIndexes();
  const app = express();
  app.use(express.json());
  app.use(router);
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  baseUrl = 'http://127.0.0.1:' + server.address().port;
});

after(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close((error: Error | undefined) => error ? reject(error) : resolve()));
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.db!.dropDatabase();
    await mongoose.disconnect();
  }
});

test('real MongoDB: consent ownership, unique requests, concurrent responses, audit rollback and cancellation', async () => {
  const users = [
    { record_id: 'CONSENT-ADMIN', email: 'consent-admin@example.test', name: 'Consent Admin', role: 'admin' },
    { record_id: 'CONSENT-PARENT-A', email: 'consent-parent-a@example.test', name: 'Parent A', role: 'parent', linked_student_ids: ['CONSENT-STUDENT-A'] },
    { record_id: 'CONSENT-PARENT-B', email: 'consent-parent-b@example.test', name: 'Parent B', role: 'parent', linked_student_ids: ['CONSENT-STUDENT-B'] },
    { record_id: 'CONSENT-STUDENT-USER', email: 'consent-student@example.test', name: 'Student A', role: 'student', linked_id: 'CONSENT-STUDENT-A' },
    { record_id: 'CONSENT-TEACHER', email: 'consent-teacher@example.test', name: 'Teacher', role: 'teacher' },
  ];
  await UserModel.create(users.map(user => ({ ...user, password_hash: 'integration-only-hash', status: 'active' })));
  await StudentModel.create([
    { record_id: 'CONSENT-STUDENT-A', admission_no: 'CONSENT-ADM-A', roll_no: '01', full_name: 'Student A', father_name: 'Parent A', gender: 'Male', class_name: 'Class 5', section: 'A', user_id: 'CONSENT-STUDENT-USER', parent_user_id: 'CONSENT-PARENT-A', academic_status: 'Active' },
    { record_id: 'CONSENT-STUDENT-B', admission_no: 'CONSENT-ADM-B', roll_no: '02', full_name: 'Student B', father_name: 'Parent B', gender: 'Female', class_name: 'Class 5', section: 'A', parent_user_id: 'CONSENT-PARENT-B', academic_status: 'Active' },
  ]);

  const adminToken = token('CONSENT-ADMIN', 'consent-admin@example.test', 'admin', 'Consent Admin');
  const parentToken = token('CONSENT-PARENT-A', 'consent-parent-a@example.test', 'parent', 'Parent A', ['CONSENT-STUDENT-A']);
  const staleParentToken = token('CONSENT-PARENT-A', 'consent-parent-a@example.test', 'parent', 'Parent A', ['CONSENT-STUDENT-B'], 'CONSENT-STUDENT-B');
  const otherParentToken = token('CONSENT-PARENT-B', 'consent-parent-b@example.test', 'parent', 'Parent B', ['CONSENT-STUDENT-B']);
  const studentToken = token('CONSENT-STUDENT-USER', 'consent-student@example.test', 'student', 'Student A', [], 'CONSENT-STUDENT-A');
  const staleStudentToken = token('CONSENT-STUDENT-USER', 'consent-student@example.test', 'student', 'Student A', [], 'CONSENT-STUDENT-B');
  const teacherToken = token('CONSENT-TEACHER', 'consent-teacher@example.test', 'teacher', 'Teacher');

  const event = new Date();
  event.setUTCDate(event.getUTCDate() + 10);
  const eventDate = event.toISOString().slice(0, 10);
  const due = new Date();
  due.setUTCDate(due.getUTCDate() + 5);
  const dueDate = due.toISOString().slice(0, 10);
  const payload = (title: string, studentId = 'CONSENT-STUDENT-A') => ({
    student_id: studentId, consent_type: 'Trip', title, description: 'School trip permission',
    event_date: eventDate, due_date: dueDate,
  });

  const deniedTeacher = await request('/admin/permission-consents', teacherToken, { method: 'POST', body: payload('Role check') });
  assert.equal(deniedTeacher.status, 403);
  const invalidDate = await request('/admin/permission-consents', adminToken, { method: 'POST', body: { ...payload('Invalid date'), event_date: '2020-01-01', due_date: '2020-01-01' } });
  assert.equal(invalidDate.status, 400);

  const originalAuditCreate = (AuditLogModel as any).create;
  (AuditLogModel as any).create = async () => { throw new Error('simulated consent creation audit failure'); };
  try {
    const failedCreate = await request('/admin/permission-consents', adminToken, { method: 'POST', body: payload('Audit rollback create') });
    assert.equal(failedCreate.status, 500);
  } finally {
    (AuditLogModel as any).create = originalAuditCreate;
  }
  assert.equal(await PermissionConsentModel.countDocuments({ title: 'Audit rollback create' }), 0, 'Failed audit must roll back consent creation.');

  const created = await request('/admin/permission-consents', adminToken, { method: 'POST', body: payload('Annual science trip') });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const consentId = created.body.consent.consent_id;
  const duplicate = await request('/admin/permission-consents', adminToken, { method: 'POST', body: payload('Annual science trip') });
  assert.equal(duplicate.status, 409);
  const malformedStudentId = await request('/admin/permission-consents', adminToken, { method: 'POST', body: payload('Malformed student identifier', 'abcdefghijkl') });
  assert.equal(malformedStudentId.status, 404, 'Malformed ObjectId-like student identifiers must return a normal not-found response.');
  const paginationCreates = await Promise.all(['Pagination consent one','Pagination consent two','Pagination consent three'].map(title =>
    request('/admin/permission-consents', adminToken, { method: 'POST', body: payload(title) })
  ));
  assert.ok(paginationCreates.every(result => result.status === 201));

  const parentView = await request('/student/permission-consents', parentToken);
  assert.equal(parentView.status, 200);
  const parentPageOne = await request('/student/permission-consents?page=1&limit=2', parentToken);
  const parentPageTwo = await request('/student/permission-consents?page=2&limit=2', parentToken);
  assert.equal(parentPageOne.body.consents.length, 2);
  assert.equal(parentPageTwo.body.consents.length, 2);
  assert.ok(parentPageOne.body.has_more);
  assert.equal(new Set([...parentPageOne.body.consents, ...parentPageTwo.body.consents].map((row: any) => row.consent_id)).size, 4);
  assert.equal((await request('/student/permission-consents?page=0', parentToken)).status, 400);
  const staleParentView = await request('/student/permission-consents', staleParentToken);
  assert.equal(staleParentView.status, 200);
  assert.ok(staleParentView.body.consents.every((row: any) => row.student_id === 'CONSENT-STUDENT-A'));
  assert.match(parentView.cacheControl,/no-store/i);
  assert.ok(parentView.body.consents.some((row: any) => row.consent_id === consentId));
  const studentView = await request('/student/permission-consents', studentToken);
  assert.equal(studentView.status, 200);
  const studentPageOne = await request('/student/permission-consents?page=1&limit=2', studentToken);
  const studentPageTwo = await request('/student/permission-consents?page=2&limit=2', studentToken);
  assert.equal(studentPageOne.body.consents.length, 2);
  assert.equal(studentPageTwo.body.consents.length, 2);
  assert.ok(studentPageOne.body.has_more);
  assert.equal(new Set([...studentPageOne.body.consents, ...studentPageTwo.body.consents].map((row: any) => row.consent_id)).size, 4);
  const staleStudentView = await request('/student/permission-consents', staleStudentToken);
  assert.equal(staleStudentView.status, 200);
  assert.ok(staleStudentView.body.consents.every((row: any) => row.student_id === 'CONSENT-STUDENT-A'));
  assert.match(studentView.cacheControl,/no-store/i);
  assert.ok(studentView.body.consents.some((row: any) => row.consent_id === consentId));
  assert.equal((await request('/admin/permission-consents', parentToken)).status, 403);
  const adminView=await request('/admin/permission-consents',adminToken);
  assert.match(adminView.cacheControl,/no-store/i);
  assert.ok(adminView.body.status_counts.Pending >= 5);
  const adminPageOne = await request('/admin/permission-consents?status=All&page=1&limit=2', adminToken);
  const adminPageTwo = await request('/admin/permission-consents?status=All&page=2&limit=2', adminToken);
  assert.equal(adminPageOne.body.consents.length, 2);
  assert.equal(adminPageTwo.body.consents.length, 2);
  assert.ok(adminPageOne.body.has_more);
  assert.equal(new Set([...adminPageOne.body.consents, ...adminPageTwo.body.consents].map((row: any) => row.consent_id)).size, 4);
  assert.equal((await request('/admin/permission-consents?status=Invalid', adminToken)).status, 400);
  assert.equal((await request('/admin/permission-consents?page=0', adminToken)).status, 400);
  assert.equal(studentView.body.consents[0].parent_response_note,undefined);

  const unrelatedParent = await request('/parent/permission-consents/' + consentId + '/respond', otherParentToken, { method: 'POST', body: { response: 'Granted' } });
  assert.equal(unrelatedParent.status, 403);
  const studentResponseDenied = await request('/parent/permission-consents/' + consentId + '/respond', studentToken, { method: 'POST', body: { response: 'Granted' } });
  assert.equal(studentResponseDenied.status, 403);

  const auditRollback = await request('/admin/permission-consents', adminToken, { method: 'POST', body: payload('Audit rollback response') });
  assert.equal(auditRollback.status, 201);
  const auditRollbackId = auditRollback.body.consent.consent_id;
  (AuditLogModel as any).create = async () => { throw new Error('simulated consent response audit failure'); };
  try {
    const failedResponse = await request('/parent/permission-consents/' + auditRollbackId + '/respond', parentToken, { method: 'POST', body: { response: 'Granted' } });
    assert.equal(failedResponse.status, 500);
  } finally {
    (AuditLogModel as any).create = originalAuditCreate;
  }
  const stillPending = await PermissionConsentModel.findOne({ consent_id: auditRollbackId }).lean();
  assert.equal(stillPending?.status, 'Pending', 'Failed audit must roll back the parent response.');

  const responseRace = await Promise.all([
    request('/parent/permission-consents/' + consentId + '/respond', staleParentToken, { method: 'POST', body: { response: 'Granted', note: 'I agree' } }),
    request('/parent/permission-consents/' + consentId + '/respond', parentToken, { method: 'POST', body: { response: 'Declined', note: 'I cannot attend' } }),
  ]);
  assert.deepEqual(responseRace.map(result => result.status).sort(), [200, 409], JSON.stringify(responseRace));
  const responseRow = await PermissionConsentModel.findOne({ consent_id: consentId }).lean();
  assert.ok(['Granted', 'Declined'].includes(responseRow?.status || ''));

  const cancelRaceCreate = await request('/admin/permission-consents', adminToken, { method: 'POST', body: payload('Cancel versus parent response') });
  assert.equal(cancelRaceCreate.status, 201);
  const cancelRaceId = cancelRaceCreate.body.consent.consent_id;
  const cancelRace = await Promise.all([
    request('/admin/permission-consents/' + cancelRaceId + '/cancel', adminToken, { method: 'PATCH' }),
    request('/parent/permission-consents/' + cancelRaceId + '/respond', parentToken, { method: 'POST', body: { response: 'Granted' } }),
  ]);
  assert.equal(cancelRace.filter(result => result.status === 200).length, 1, JSON.stringify(cancelRace));
  assert.ok(cancelRace.every(result => [200, 409].includes(result.status)));
  const cancelFinal = await PermissionConsentModel.findOne({ consent_id: cancelRaceId }).lean();
  assert.ok(['Cancelled', 'Granted'].includes(cancelFinal?.status || ''));

  const explicitCancelCreate = await request('/admin/permission-consents', adminToken, { method: 'POST', body: payload('Explicit admin cancellation') });
  assert.equal(explicitCancelCreate.status, 201);
  const explicitCancelId = explicitCancelCreate.body.consent.consent_id;
  const explicitCancel = await request('/admin/permission-consents/' + explicitCancelId + '/cancel', adminToken, { method: 'PATCH' });
  assert.equal(explicitCancel.status, 200);
  assert.equal(explicitCancel.body.consent.status, 'Cancelled');
  const resubmitAfterCancel = await request('/admin/permission-consents', adminToken, { method: 'POST', body: payload('Explicit admin cancellation') });
  assert.equal(resubmitAfterCancel.status, 201, 'A cancelled consent request must not block a new active request.');

  const audits = await AuditLogModel.find({ target_type: 'PermissionConsent' }).lean();
  assert.ok(audits.some(row => row.action === 'Created student permission consent'));
  assert.ok(audits.some(row => row.action === 'Parent responded to permission consent'));
  assert.ok(audits.some(row => row.action === 'Cancelled student permission consent'));

  const uniqueIndex = PermissionConsentModel.schema.indexes().find(([keys, options]: any) =>
    keys.student_id === 1 && keys.title === 1 && keys.event_date === 1 && options.unique === true
  );
  assert.ok(uniqueIndex, 'A partial unique index must prevent duplicate active consent requests.');

  await UserModel.updateOne({record_id:'CONSENT-PARENT-A'},{$set:{linked_student_ids:[],linked_id:''}});
  await StudentModel.updateOne({record_id:'CONSENT-STUDENT-A'},{$set:{parent_user_id:''}});
  const parentAfterUnlink=await request('/student/permission-consents',parentToken);
  assert.equal(parentAfterUnlink.status,200);
  assert.equal(parentAfterUnlink.body.consents.length,0);
  const respondAfterUnlink=await request('/parent/permission-consents/'+auditRollbackId+'/respond',parentToken,{method:'POST',body:{response:'Granted'}});
  assert.equal(respondAfterUnlink.status,403);
  await UserModel.updateOne({ record_id: 'CONSENT-ADMIN' }, { $set: { role: 'teacher' } });
  const revokedAdminView = await request('/admin/permission-consents', adminToken);
  assert.equal(revokedAdminView.status, 403);
  const revokedAdminCancel = await request('/admin/permission-consents/' + auditRollbackId + '/cancel', adminToken, { method: 'PATCH' });
  assert.equal(revokedAdminCancel.status, 403);
});
