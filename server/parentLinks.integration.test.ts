import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import { router } from './routes.ts';
import { generateToken } from './auth.ts';
import { UserModel } from './models/User.ts';
import { StudentModel } from './models/Student.ts';
import { ParentModel } from './models/Parent.ts';
import { AuditLogModel } from './models/AuditLog.ts';

const BASE_TEST_DATABASE_NAME = 'school_management_integration_test';
const TEST_DATABASE_NAME = `school_mgmt_it_parent_links_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: any;
let baseUrl = '';

async function request(path: string, token: string, body: unknown) {
  const response = await fetch(baseUrl + path, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const raw = await response.text();
  let parsed: any = null;
  try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = raw; }
  return { status: response.status, body: parsed };
}

before(async () => {
  if (!mongoUri) throw new Error('MONGODB_TEST_URI is required for parent-link integration tests.');
  const parsed = new URL(mongoUri);
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || parsed.pathname.replace(/^\\//, '') !== BASE_TEST_DATABASE_NAME) {
    throw new Error('Parent-link tests may only use localhost and the isolated integration-test database.');
  }
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    throw new Error('A dedicated 32+ character test JWT_SECRET is required.');
  }

  parsed.pathname = '/' + TEST_DATABASE_NAME;
  await mongoose.connect(parsed.toString());
  await mongoose.connection.db!.dropDatabase();
  for (const model of [UserModel, StudentModel, ParentModel, AuditLogModel]) {
    await model.createCollection();
    await model.createIndexes();
  }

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
  if (server) {
    await new Promise<void>((resolve, reject) => server.close((error: Error | undefined) => error ? reject(error) : resolve()));
  }
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.db!.dropDatabase();
    await mongoose.disconnect();
  }
});

test('real MongoDB: admin parent linking is atomic, rejects a competing parent, and unlink clears only its own relationship', async () => {
  const suffix = String(process.pid);
  const adminId = 'PARENT-LINK-ADMIN-' + suffix;
  const parentAId = 'PARENT-LINK-A-' + suffix;
  const parentBId = 'PARENT-LINK-B-' + suffix;
  const parentCId = 'PARENT-LINK-C-' + suffix;
  const studentId = 'PARENT-LINK-STUDENT-' + suffix;
  const rollbackStudentId = 'PARENT-LINK-ROLLBACK-STUDENT-' + suffix;
  const emailA = 'parent-link-a-' + suffix + '@example.test';
  const emailB = 'parent-link-b-' + suffix + '@example.test';
  const emailC = 'parent-link-c-' + suffix + '@example.test';

  const [admin, parentA, parentB, parentC] = await UserModel.create([
    { record_id: adminId, email: 'parent-link-admin-' + suffix + '@example.test', password_hash: 'integration-only', name: 'Link Admin', role: 'super_admin', status: 'active' },
    { record_id: parentAId, email: emailA, password_hash: 'integration-only', name: 'Parent A', role: 'parent', status: 'active', linked_student_ids: [], linked_id: '' },
    { record_id: parentBId, email: emailB, password_hash: 'integration-only', name: 'Parent B', role: 'parent', status: 'active', linked_student_ids: [], linked_id: '' },
    { record_id: parentCId, email: emailC, password_hash: 'integration-only', name: 'Parent C', role: 'parent', status: 'active', linked_student_ids: [], linked_id: '' },
  ]);
  await StudentModel.create([
    {
    record_id: studentId,
    admission_no: 'ADM-' + suffix,
    roll_no: '01-' + suffix,
    full_name: 'Integration Child',
    father_name: 'Parent A',
    dob: '2012-04-05',
    gender: 'Male',
    class_name: 'Class 5',
    section: 'A',
    academic_status: 'Active',
    },
    {
      record_id: rollbackStudentId,
      admission_no: 'ADM-ROLLBACK-' + suffix,
      roll_no: '02-' + suffix,
      full_name: 'Rollback Integration Child',
      father_name: 'Parent C',
      dob: '2013-06-07',
      gender: 'Female',
      class_name: 'Class 6',
      section: 'B',
      academic_status: 'Active',
    },
  ]);

  // Force a deterministic downstream unique-index failure after the student claim
  // and parent account update have been attempted inside the transaction.
  await ParentModel.create({
    record_id: 'prt_' + parentCId,
    user_id: 'UNRELATED-PARENT-' + suffix,
    name: 'Unrelated Legacy Parent',
    phone: '',
    email: 'unrelated-legacy-' + suffix + '@example.test',
    linked_students: [],
  });

  const auth = generateToken({
    id: admin.record_id!,
    email: admin.email,
    role: 'super_admin',
    name: admin.name,
    linked_student_ids: [],
  });

  const linked = await request('/admin/parent-links/link', auth, { parent_id: parentA.record_id, student_id: studentId });
  assert.equal(linked.status, 200, JSON.stringify(linked.body));

  const [claimed, updatedParentA, legacyA, linkAudit] = await Promise.all([
    StudentModel.findOne({ record_id: studentId }).lean(),
    UserModel.findOne({ record_id: parentAId }).lean(),
    ParentModel.findOne({ user_id: parentAId }).lean(),
    AuditLogModel.find({ action: 'Admin Linked Student to Parent', target_id: studentId }).lean(),
  ]);
  assert.equal(claimed?.parent_user_id, parentAId);
  assert.deepEqual(updatedParentA?.linked_student_ids, [studentId]);
  assert.equal(updatedParentA?.linked_id, studentId);
  assert.deepEqual(legacyA?.linked_students, [studentId]);
  assert.equal(linkAudit.length, 1);

  const rollbackAttempt = await request('/admin/parent-links/link', auth, { parent_id: parentC.record_id, student_id: rollbackStudentId });
  assert.equal(rollbackAttempt.status, 500, JSON.stringify(rollbackAttempt.body));
  const [rolledBackStudent, rolledBackParent, rollbackAudit] = await Promise.all([
    StudentModel.findOne({ record_id: rollbackStudentId }).lean(),
    UserModel.findOne({ record_id: parentCId }).lean(),
    AuditLogModel.find({ action: 'Admin Linked Student to Parent', target_id: rollbackStudentId }).lean(),
  ]);
  assert.ok(!rolledBackStudent?.parent_user_id);
  assert.deepEqual(rolledBackParent?.linked_student_ids, []);
  assert.equal(rolledBackParent?.linked_id, '');
  assert.equal(rollbackAudit.length, 0);

  const competingLink = await request('/admin/parent-links/link', auth, { parent_id: parentB.record_id, student_id: studentId });
  assert.equal(competingLink.status, 409, JSON.stringify(competingLink.body));
  const [stillClaimed, unchangedParentB, parentBProfile] = await Promise.all([
    StudentModel.findOne({ record_id: studentId }).lean(),
    UserModel.findOne({ record_id: parentBId }).lean(),
    ParentModel.findOne({ user_id: parentBId }).lean(),
  ]);
  assert.equal(stillClaimed?.parent_user_id, parentAId);
  assert.deepEqual(unchangedParentB?.linked_student_ids, []);
  assert.equal(parentBProfile, null);

  const unlinked = await request('/admin/parent-links/unlink', auth, { parent_id: parentA.record_id, student_id: studentId });
  assert.equal(unlinked.status, 200, JSON.stringify(unlinked.body));
  const [released, afterUnlinkParent, afterUnlinkLegacy, unlinkAudit] = await Promise.all([
    StudentModel.findOne({ record_id: studentId }).lean(),
    UserModel.findOne({ record_id: parentAId }).lean(),
    ParentModel.findOne({ user_id: parentAId }).lean(),
    AuditLogModel.find({ action: 'Admin Unlinked Student from Parent', target_id: studentId }).lean(),
  ]);
  assert.ok(!released?.parent_user_id);
  assert.deepEqual(afterUnlinkParent?.linked_student_ids, []);
  assert.equal(afterUnlinkParent?.linked_id, '');
  assert.deepEqual(afterUnlinkLegacy?.linked_students, []);
  assert.equal(unlinkAudit.length, 1);
});


test('real MongoDB: both parent self-service linking endpoints atomically claim students and update parent records', async () => {
  const suffix = String(process.pid);
  const parentAId = 'SELF-LINK-PARENT-A-' + suffix;
  const parentBId = 'SELF-LINK-PARENT-B-' + suffix;
  const studentAId = 'SELF-LINK-STUDENT-A-' + suffix;
  const studentBId = 'SELF-LINK-STUDENT-B-' + suffix;

  const [parentA, parentB] = await UserModel.create([
    { record_id: parentAId, email: 'self-link-a-' + suffix + '@example.test', password_hash: 'integration-only', name: 'Guardian Alpha', role: 'parent', status: 'active', linked_student_ids: [], linked_id: '' },
    { record_id: parentBId, email: 'self-link-b-' + suffix + '@example.test', password_hash: 'integration-only', name: 'Guardian Beta', role: 'parent', status: 'active', linked_student_ids: [], linked_id: '' },
  ]);
  await StudentModel.create([
    { record_id: studentAId, admission_no: 'SELF-ADM-A-' + suffix, roll_no: '11-' + suffix, full_name: 'Self Service Child A', father_name: 'Guardian Alpha', dob: '2014-01-02', gender: 'Female', class_name: 'Class 4', section: 'A', academic_status: 'Active' },
    { record_id: studentBId, admission_no: 'SELF-ADM-B-' + suffix, roll_no: '12-' + suffix, full_name: 'Self Service Child B', father_name: 'Guardian Beta', dob: '2015-03-04', gender: 'Male', class_name: 'Class 3', section: 'B', academic_status: 'Active' },
  ]);

  const tokenA = generateToken({ id: parentAId, email: parentA.email, role: 'parent', name: parentA.name, linked_student_ids: [] });
  const tokenB = generateToken({ id: parentBId, email: parentB.email, role: 'parent', name: parentB.name, linked_student_ids: [] });

  const byAdmission = await request('/parents/link-student', tokenA, {
    admission_no: 'SELF-ADM-A-' + suffix,
    dob: '2014-01-02',
  });
  assert.equal(byAdmission.status, 200, JSON.stringify(byAdmission.body));

  const byConfirmation = await request('/parents/confirm-link-child', tokenB, {
    student_id: studentBId,
    father_name: 'Guardian Beta',
  });
  assert.equal(byConfirmation.status, 200, JSON.stringify(byConfirmation.body));

  const [studentA, studentB, accountA, accountB, legacyA, legacyB, auditA, auditB] = await Promise.all([
    StudentModel.findOne({ record_id: studentAId }).lean(),
    StudentModel.findOne({ record_id: studentBId }).lean(),
    UserModel.findOne({ record_id: parentAId }).lean(),
    UserModel.findOne({ record_id: parentBId }).lean(),
    ParentModel.findOne({ user_id: parentAId }).lean(),
    ParentModel.findOne({ user_id: parentBId }).lean(),
    AuditLogModel.find({ action: 'Linked Student to Parent', target_id: studentAId }).lean(),
    AuditLogModel.find({ action: 'Linked Student to Guardian Account', target_id: studentBId }).lean(),
  ]);

  assert.equal(studentA?.parent_user_id, parentAId);
  assert.equal(studentB?.parent_user_id, parentBId);
  assert.deepEqual(accountA?.linked_student_ids, [studentAId]);
  assert.deepEqual(accountB?.linked_student_ids, [studentBId]);
  assert.deepEqual(legacyA?.linked_students, [studentAId]);
  assert.deepEqual(legacyB?.linked_students, [studentBId]);
  assert.equal(auditA.length, 1);
  assert.equal(auditB.length, 1);
});
