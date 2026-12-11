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
import { RateLimitBucketModel } from './models/RateLimitBucket.ts';
import { NotificationModel } from './models/index.ts';
import { FeeRefundModel } from './models/FeeRefund.ts';
import { FeeModel } from './models/Fee.ts';
import { FeePaymentModel } from './models/FeePayment.ts';

const BASE_TEST_DATABASE_NAME = 'school_management_integration_test';
const TEST_DATABASE_NAME = `school_mgmt_it_parent_link_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: any;
let baseUrl = '';

function token(id: string, email: string, role: 'super_admin' | 'parent', name: string, linkedStudentIds: string[] = []) {
  return generateToken({ id, email, role, name, linked_student_ids: linkedStudentIds });
}

async function request(path: string, auth: string, body: unknown) {
  const response = await fetch(baseUrl + path, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + auth, 'Content-Type': 'application/json' },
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
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || parsed.pathname.replace(/^\//, '') !== BASE_TEST_DATABASE_NAME) {
    throw new Error('Parent-link tests may only use localhost and the isolated integration-test database. Refusing any other database.');
  }
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    throw new Error('A dedicated 32+ character test JWT_SECRET is required.');
  }

  parsed.pathname = '/' + TEST_DATABASE_NAME;
  await mongoose.connect(parsed.toString());
  const hello = await mongoose.connection.db!.admin().command({ hello: 1 });
  if (!hello?.setName && hello?.msg !== 'isdbgrid') {
    throw new Error('Parent-link integration tests require a transaction-capable MongoDB replica set or sharded cluster.');
  }

  await Promise.all([UserModel.init(), StudentModel.init(), ParentModel.init(), AuditLogModel.init(), RateLimitBucketModel.init(), FeeRefundModel.init(), FeeModel.init(), FeePaymentModel.init()]);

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

test('real MongoDB: admin parent linking enforces ownership, updates all records, and unlinks cleanly', async () => {
  const admin = await UserModel.create({
    record_id: 'PARENT-LINK-ADMIN',
    email: 'parent-link-admin@example.test',
    password_hash: 'integration-only',
    name: 'Parent Link Admin',
    role: 'super_admin',
    status: 'active',
  });
  const parent = await UserModel.create({
    record_id: 'PARENT-LINK-PARENT',
    email: 'parent-link-parent@example.test',
    password_hash: 'integration-only',
    name: 'Parent Link Guardian',
    role: 'parent',
    status: 'active',
    linked_id: '',
    linked_student_ids: [],
  });
  const otherParent = await UserModel.create({
    record_id: 'PARENT-LINK-OTHER',
    email: 'parent-link-other@example.test',
    password_hash: 'integration-only',
    name: 'Other Guardian',
    role: 'parent',
    status: 'active',
    linked_student_ids: [],
  });
  await StudentModel.create([
    {
      record_id: 'PARENT-LINK-STUDENT-A',
      admission_no: 'PL-ADM-A',
      roll_no: 'PL-01',
      full_name: 'Parent Link Student A',
      father_name: 'Parent Link Guardian',
      gender: 'Male',
      class_name: 'Class 5',
      section: 'A',
      academic_status: 'Active',
      parent_user_id: '',
    },
    {
      record_id: 'PARENT-LINK-STUDENT-B',
      admission_no: 'PL-ADM-B',
      roll_no: 'PL-02',
      full_name: 'Parent Link Student B',
      father_name: 'Other Guardian',
      gender: 'Female',
      class_name: 'Class 6',
      section: 'B',
      academic_status: 'Active',
      parent_user_id: otherParent.record_id,
    },
  ]);

  const adminToken = token(admin.record_id!, admin.email, 'super_admin', admin.name);
  const linked = await request('/admin/parent-links/link', adminToken, {
    parent_id: parent.record_id,
    student_id: 'PARENT-LINK-STUDENT-A',
  });
  assert.equal(linked.status, 200, JSON.stringify(linked.body));

  const linkedParent = await UserModel.findById(parent._id).lean();
  const linkedStudent = await StudentModel.findOne({ record_id: 'PARENT-LINK-STUDENT-A' }).lean();
  const legacyParent = await ParentModel.findOne({ user_id: parent.record_id }).lean();
  assert.deepEqual(linkedParent?.linked_student_ids, ['PARENT-LINK-STUDENT-A']);
  assert.equal(linkedParent?.linked_id, 'PARENT-LINK-STUDENT-A');
  assert.equal(linkedStudent?.parent_user_id, parent.record_id);
  assert.deepEqual(legacyParent?.linked_students, ['PARENT-LINK-STUDENT-A']);
  assert.equal(await AuditLogModel.countDocuments({ action: 'Admin Linked Student to Parent', target_id: 'PARENT-LINK-STUDENT-A' }), 1);

  const conflict = await request('/admin/parent-links/link', adminToken, {
    parent_id: parent.record_id,
    student_id: 'PARENT-LINK-STUDENT-B',
  });
  assert.equal(conflict.status, 409);
  const stillOwned = await StudentModel.findOne({ record_id: 'PARENT-LINK-STUDENT-B' }).lean();
  assert.equal(stillOwned?.parent_user_id, otherParent.record_id);

  const unlinked = await request('/admin/parent-links/unlink', adminToken, {
    parent_id: parent.record_id,
    student_id: 'PARENT-LINK-STUDENT-A',
  });
  assert.equal(unlinked.status, 200, JSON.stringify(unlinked.body));
  const finalParent = await UserModel.findById(parent._id).lean();
  const finalStudent = await StudentModel.findOne({ record_id: 'PARENT-LINK-STUDENT-A' }).lean();
  const finalLegacyParent = await ParentModel.findOne({ user_id: parent.record_id }).lean();
  assert.deepEqual(finalParent?.linked_student_ids, []);
  assert.equal(finalParent?.linked_id, '');
  assert.equal(finalStudent?.parent_user_id, '');
  assert.deepEqual(finalLegacyParent?.linked_students, []);
  assert.equal(await AuditLogModel.countDocuments({ action: 'Admin Unlinked Student from Parent', target_id: 'PARENT-LINK-STUDENT-A' }), 1);
});

test('real MongoDB: audit failure rolls back admin parent linking across student and parent records', async () => {
  const admin = await UserModel.findOne({ record_id: 'PARENT-LINK-ADMIN' });
  const parent = await UserModel.create({
    record_id: 'PARENT-LINK-ROLLBACK-PARENT',
    email: 'parent-link-rollback@example.test',
    password_hash: 'integration-only',
    name: 'Rollback Guardian',
    role: 'parent',
    status: 'active',
    linked_student_ids: [],
  });
  await StudentModel.create({
    record_id: 'PARENT-LINK-ROLLBACK-STUDENT',
    admission_no: 'PL-ADM-ROLLBACK',
    roll_no: 'PL-03',
    full_name: 'Rollback Student',
    father_name: 'Rollback Guardian',
    gender: 'Male',
    class_name: 'Class 4',
    section: 'A',
    academic_status: 'Active',
    parent_user_id: '',
  });

  const originalCreate = (AuditLogModel as any).create;
  (AuditLogModel as any).create = async () => { throw new Error('simulated parent-link audit failure'); };
  let response: { status: number; body: any };
  try {
    response = await request('/admin/parent-links/link', token(admin!.record_id!, admin!.email, 'super_admin', admin!.name), {
      parent_id: parent.record_id,
      student_id: 'PARENT-LINK-ROLLBACK-STUDENT',
    });
  } finally {
    (AuditLogModel as any).create = originalCreate;
  }

  assert.equal(response!.status, 500);
  const persistedStudent = await StudentModel.findOne({ record_id: 'PARENT-LINK-ROLLBACK-STUDENT' }).lean();
  const persistedParent = await UserModel.findById(parent._id).lean();
  const legacyParent = await ParentModel.findOne({ user_id: parent.record_id }).lean();
  assert.equal(persistedStudent?.parent_user_id, '');
  assert.deepEqual(persistedParent?.linked_student_ids, []);
  assert.equal(persistedParent?.linked_id || '', '');
  assert.equal(legacyParent, null);
});


test('real MongoDB: concurrent admin claims for one student produce exactly one owner', async () => {
  const admin = await UserModel.findOne({ record_id: 'PARENT-LINK-ADMIN' });
  const [parentA, parentB] = await UserModel.create([
    {
      record_id: 'PARENT-LINK-RACE-A',
      email: 'parent-link-race-a@example.test',
      password_hash: 'integration-only',
      name: 'Race Guardian A',
      role: 'parent',
      status: 'active',
      linked_student_ids: [],
    },
    {
      record_id: 'PARENT-LINK-RACE-B',
      email: 'parent-link-race-b@example.test',
      password_hash: 'integration-only',
      name: 'Race Guardian B',
      role: 'parent',
      status: 'active',
      linked_student_ids: [],
    },
  ]);
  await StudentModel.create({
    record_id: 'PARENT-LINK-RACE-STUDENT',
    admission_no: 'PL-ADM-RACE',
    roll_no: 'PL-04',
    full_name: 'Concurrent Claim Student',
    father_name: 'Race Guardian',
    gender: 'Female',
    class_name: 'Class 7',
    section: 'C',
    academic_status: 'Active',
    parent_user_id: '',
  });

  const adminToken = token(admin!.record_id!, admin!.email, 'super_admin', admin!.name);
  const results = await Promise.all([
    request('/admin/parent-links/link', adminToken, { parent_id: parentA.record_id, student_id: 'PARENT-LINK-RACE-STUDENT' }),
    request('/admin/parent-links/link', adminToken, { parent_id: parentB.record_id, student_id: 'PARENT-LINK-RACE-STUDENT' }),
  ]);

  assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
  const student = await StudentModel.findOne({ record_id: 'PARENT-LINK-RACE-STUDENT' }).lean();
  assert.ok([parentA.record_id, parentB.record_id].includes(student?.parent_user_id || ''));
  const persistedA = await UserModel.findById(parentA._id).lean();
  const persistedB = await UserModel.findById(parentB._id).lean();
  const owners = [persistedA, persistedB].filter(parent => parent?.linked_student_ids?.includes('PARENT-LINK-RACE-STUDENT'));
  assert.equal(owners.length, 1);
  assert.equal(await AuditLogModel.countDocuments({ action: 'Admin Linked Student to Parent', target_id: 'PARENT-LINK-RACE-STUDENT' }), 1);
});


test('real MongoDB: parent self-service linking writes the child claim, account aliases, legacy profile, and audit atomically', async () => {
  const parent = await UserModel.create({
    record_id: 'PARENT-SELF-LINK-PARENT',
    email: 'parent-self-link@example.test',
    password_hash: 'integration-only',
    name: 'Self Link Guardian',
    role: 'parent',
    status: 'active',
    linked_id: '',
    linked_student_ids: [],
  });
  await StudentModel.create({
    record_id: 'PARENT-SELF-LINK-STUDENT',
    admission_no: 'PL-SELF-01',
    roll_no: 'PL-SELF-01',
    full_name: 'Self Link Student',
    father_name: 'Self Link Guardian',
    dob: '2014-04-12',
    gender: 'Male',
    class_name: 'Class 5',
    section: 'A',
    academic_status: 'Active',
    parent_user_id: '',
  });

  const auth = token(parent.record_id!, parent.email, 'parent', parent.name);
  const identity = {
    father_name: 'Self Link Guardian',
    student_name: 'Self Link Student',
    class_name: 'Class 5',
    roll_no: 'PL-SELF-01',
  };
  const discovery = await request('/parents/find-child', auth, identity);
  assert.equal(discovery.status, 200, JSON.stringify(discovery.body));
  assert.equal(discovery.body.matches.length, 1);
  const result = await request('/parents/confirm-link-child', auth, {
    ...identity,
    student_id: discovery.body.matches[0].id,
  });
  assert.equal(result.status, 200, JSON.stringify(result.body));

  const persistedParent = await UserModel.findById(parent._id).lean();
  const persistedStudent = await StudentModel.findOne({ record_id: 'PARENT-SELF-LINK-STUDENT' }).lean();
  const legacyParent = await ParentModel.findOne({ user_id: parent.record_id }).lean();
  assert.deepEqual(persistedParent?.linked_student_ids, ['PARENT-SELF-LINK-STUDENT']);
  assert.equal(persistedParent?.linked_id, 'PARENT-SELF-LINK-STUDENT');
  assert.equal(persistedStudent?.parent_user_id, parent.record_id);
  assert.deepEqual(legacyParent?.linked_students, ['PARENT-SELF-LINK-STUDENT']);
  assert.equal(await AuditLogModel.countDocuments({ action: 'Linked Student to Parent', target_id: 'PARENT-SELF-LINK-STUDENT' }), 1);
});

test('real MongoDB: audit failure rolls back parent self-service linking across student and parent records', async () => {
  const parent = await UserModel.create({
    record_id: 'PARENT-SELF-ROLLBACK-PARENT',
    email: 'parent-self-rollback@example.test',
    password_hash: 'integration-only',
    name: 'Self Rollback Guardian',
    role: 'parent',
    status: 'active',
    linked_id: '',
    linked_student_ids: [],
  });
  await StudentModel.create({
    record_id: 'PARENT-SELF-ROLLBACK-STUDENT',
    admission_no: 'PL-SELF-ROLLBACK',
    roll_no: 'PL-SELF-ROLLBACK',
    full_name: 'Self Rollback Student',
    father_name: 'Self Rollback Guardian',
    dob: '2015-05-13',
    gender: 'Female',
    class_name: 'Class 4',
    section: 'B',
    academic_status: 'Active',
    parent_user_id: '',
  });

  const auth = token(parent.record_id!, parent.email, 'parent', parent.name);
  const identity = {
    father_name: 'Self Rollback Guardian',
    student_name: 'Self Rollback Student',
    class_name: 'Class 4',
    roll_no: 'PL-SELF-ROLLBACK',
  };
  const discovery = await request('/parents/find-child', auth, identity);
  assert.equal(discovery.status, 200, JSON.stringify(discovery.body));
  assert.equal(discovery.body.matches.length, 1);

  const originalCreate = (AuditLogModel as any).create;
  (AuditLogModel as any).create = async () => { throw new Error('simulated self-link audit failure'); };
  let result: { status: number; body: any };
  try {
    result = await request('/parents/confirm-link-child', auth, {
      ...identity,
      student_id: discovery.body.matches[0].id,
    });
  } finally {
    (AuditLogModel as any).create = originalCreate;
  }

  assert.equal(result!.status, 500);
  const persistedParent = await UserModel.findById(parent._id).lean();
  const persistedStudent = await StudentModel.findOne({ record_id: 'PARENT-SELF-ROLLBACK-STUDENT' }).lean();
  const legacyParent = await ParentModel.findOne({ user_id: parent.record_id }).lean();
  assert.deepEqual(persistedParent?.linked_student_ids, []);
  assert.equal(persistedParent?.linked_id || '', '');
  assert.equal(persistedStudent?.parent_user_id || '', '');
  assert.equal(legacyParent, null);
});


test('real MongoDB: parent signup atomically creates the account, links the verified child, and writes the legacy profile and audit', async () => {
  await StudentModel.create({
    record_id: 'PARENT-SIGNUP-STUDENT',
    admission_no: 'PL-SIGNUP-01',
    roll_no: 'PL-SIGNUP-01',
    full_name: 'Signup Child',
    father_name: 'Signup Guardian',
    dob: '2013-03-11',
    gender: 'Male',
    class_name: 'Class 6',
    section: 'A',
    academic_status: 'Active',
    parent_user_id: '',
  });

  const result = await request('/auth/register-parent', '', {
    full_name: 'Signup Guardian',
    email: 'parent-signup@example.test',
    password: 'ParentPass123',
    confirm_password: 'ParentPass123',
    child_admission_no: 'PL-SIGNUP-01',
    child_dob: '2013-03-11',
  });
  assert.equal(result.status, 201, JSON.stringify(result.body));

  const user = await UserModel.findOne({ email: 'parent-signup@example.test' }).lean();
  const student = await StudentModel.findOne({ record_id: 'PARENT-SIGNUP-STUDENT' }).lean();
  const legacyParent = await ParentModel.findOne({ email: 'parent-signup@example.test' }).lean();
  assert.ok(user);
  assert.equal(user?.role, 'parent');
  assert.deepEqual(user?.linked_student_ids, ['PARENT-SIGNUP-STUDENT']);
  assert.equal(user?.linked_id, 'PARENT-SIGNUP-STUDENT');
  assert.equal(student?.parent_user_id, user?.record_id);
  assert.deepEqual(legacyParent?.linked_students, ['PARENT-SIGNUP-STUDENT']);
  assert.equal(await AuditLogModel.countDocuments({ action: 'Parent Account Registered', target_id: user?.record_id }), 1);
});

test('real MongoDB: parent signup audit failure rolls back the new account, child claim, and legacy profile', async () => {
  await StudentModel.create({
    record_id: 'PARENT-SIGNUP-ROLLBACK-STUDENT',
    admission_no: 'PL-SIGNUP-ROLLBACK',
    roll_no: 'PL-SIGNUP-ROLLBACK',
    full_name: 'Signup Rollback Child',
    father_name: 'Signup Rollback Guardian',
    dob: '2012-02-10',
    gender: 'Female',
    class_name: 'Class 7',
    section: 'B',
    academic_status: 'Active',
    parent_user_id: '',
  });

  const originalCreate = (AuditLogModel as any).create;
  (AuditLogModel as any).create = async () => { throw new Error('simulated parent-signup audit failure'); };
  let result: { status: number; body: any };
  try {
    result = await request('/auth/register-parent', '', {
      full_name: 'Signup Rollback Guardian',
      email: 'parent-signup-rollback@example.test',
      password: 'ParentPass123',
      confirm_password: 'ParentPass123',
      child_admission_no: 'PL-SIGNUP-ROLLBACK',
      child_dob: '2012-02-10',
    });
  } finally {
    (AuditLogModel as any).create = originalCreate;
  }

  assert.equal(result!.status, 500);
  assert.equal(await UserModel.countDocuments({ email: 'parent-signup-rollback@example.test' }), 0);
  assert.equal(await ParentModel.countDocuments({ email: 'parent-signup-rollback@example.test' }), 0);
  const student = await StudentModel.findOne({ record_id: 'PARENT-SIGNUP-ROLLBACK-STUDENT' }).lean();
  assert.equal(student?.parent_user_id || '', '');
});

test('real MongoDB: parent signup refuses a child already claimed by another parent without creating an account', async () => {
  const owner = await UserModel.create({
    record_id: 'PARENT-SIGNUP-EXISTING-OWNER',
    email: 'parent-signup-owner@example.test',
    password_hash: 'integration-only',
    name: 'Existing Owner',
    role: 'parent',
    status: 'active',
    linked_student_ids: [],
  });
  await StudentModel.create({
    record_id: 'PARENT-SIGNUP-CONFLICT-STUDENT',
    admission_no: 'PL-SIGNUP-CONFLICT',
    roll_no: 'PL-SIGNUP-CONFLICT',
    full_name: 'Signup Conflict Child',
    father_name: 'Existing Owner',
    dob: '2011-01-09',
    gender: 'Male',
    class_name: 'Class 8',
    section: 'C',
    academic_status: 'Active',
    parent_user_id: owner.record_id,
  });

  const result = await request('/auth/register-parent', '', {
    full_name: 'New Guardian',
    email: 'parent-signup-conflict@example.test',
    password: 'ParentPass123',
    confirm_password: 'ParentPass123',
    child_admission_no: 'PL-SIGNUP-CONFLICT',
    child_dob: '2011-01-09',
  });

  assert.equal(result.status, 409, JSON.stringify(result.body));
  assert.equal(await UserModel.countDocuments({ email: 'parent-signup-conflict@example.test' }), 0);
  const student = await StudentModel.findOne({ record_id: 'PARENT-SIGNUP-CONFLICT-STUDENT' }).lean();
  assert.equal(student?.parent_user_id, owner.record_id);
});


test('real MongoDB: parent self-service unlink atomically clears only its own relationship records', async () => {
  const parent = await UserModel.create({
    record_id: 'PARENT-SELF-UNLINK-PARENT',
    email: 'parent-self-unlink@example.test',
    password_hash: 'integration-only',
    name: 'Self Unlink Guardian',
    role: 'parent',
    status: 'active',
    linked_id: 'PARENT-SELF-UNLINK-STUDENT',
    linked_student_ids: ['PARENT-SELF-UNLINK-STUDENT'],
  });
  await StudentModel.create({
    record_id: 'PARENT-SELF-UNLINK-STUDENT',
    admission_no: 'PL-SELF-UNLINK',
    roll_no: 'PL-SELF-UNLINK',
    full_name: 'Self Unlink Student',
    father_name: 'Self Unlink Guardian',
    dob: '2014-06-14',
    gender: 'Male',
    class_name: 'Class 5',
    section: 'A',
    academic_status: 'Active',
    parent_user_id: parent.record_id,
  });
  await ParentModel.create({
    record_id: 'prt_PARENT-SELF-UNLINK-PARENT',
    user_id: parent.record_id!,
    name: parent.name,
    father_name: parent.name,
    phone: '',
    email: parent.email,
    linked_students: ['PARENT-SELF-UNLINK-STUDENT'],
  });

  const result = await request(
    '/parents/unlink-child',
    token(parent.record_id!, parent.email, 'parent', parent.name),
    { student_id: 'PARENT-SELF-UNLINK-STUDENT' }
  );
  assert.equal(result.status, 200, JSON.stringify(result.body));

  const persistedParent = await UserModel.findById(parent._id).lean();
  const persistedStudent = await StudentModel.findOne({ record_id: 'PARENT-SELF-UNLINK-STUDENT' }).lean();
  const legacyParent = await ParentModel.findOne({ user_id: parent.record_id }).lean();
  assert.deepEqual(persistedParent?.linked_student_ids, []);
  assert.equal(persistedParent?.linked_id, '');
  assert.equal(persistedStudent?.parent_user_id, '');
  assert.deepEqual(legacyParent?.linked_students, []);
  assert.equal(await AuditLogModel.countDocuments({ action: 'Unlinked Student from Guardian Account', target_id: 'PARENT-SELF-UNLINK-STUDENT' }), 1);
});

test('real MongoDB: audit failure rolls back parent self-service unlink across all relationship records', async () => {
  const parent = await UserModel.create({
    record_id: 'PARENT-SELF-UNLINK-ROLLBACK-PARENT',
    email: 'parent-self-unlink-rollback@example.test',
    password_hash: 'integration-only',
    name: 'Self Unlink Rollback Guardian',
    role: 'parent',
    status: 'active',
    linked_id: 'PARENT-SELF-UNLINK-ROLLBACK-STUDENT',
    linked_student_ids: ['PARENT-SELF-UNLINK-ROLLBACK-STUDENT'],
  });
  await StudentModel.create({
    record_id: 'PARENT-SELF-UNLINK-ROLLBACK-STUDENT',
    admission_no: 'PL-SELF-UNLINK-ROLLBACK',
    roll_no: 'PL-SELF-UNLINK-ROLLBACK',
    full_name: 'Self Unlink Rollback Student',
    father_name: 'Self Unlink Rollback Guardian',
    dob: '2015-07-15',
    gender: 'Female',
    class_name: 'Class 4',
    section: 'B',
    academic_status: 'Active',
    parent_user_id: parent.record_id,
  });
  await ParentModel.create({
    record_id: 'prt_PARENT-SELF-UNLINK-ROLLBACK-PARENT',
    user_id: parent.record_id!,
    name: parent.name,
    father_name: parent.name,
    phone: '',
    email: parent.email,
    linked_students: ['PARENT-SELF-UNLINK-ROLLBACK-STUDENT'],
  });

  const originalCreate = (AuditLogModel as any).create;
  (AuditLogModel as any).create = async () => { throw new Error('simulated self-unlink audit failure'); };
  let result: { status: number; body: any };
  try {
    result = await request(
      '/parents/unlink-child',
      token(parent.record_id!, parent.email, 'parent', parent.name),
      { student_id: 'PARENT-SELF-UNLINK-ROLLBACK-STUDENT' }
    );
  } finally {
    (AuditLogModel as any).create = originalCreate;
  }

  assert.equal(result!.status, 500);
  const persistedParent = await UserModel.findById(parent._id).lean();
  const persistedStudent = await StudentModel.findOne({ record_id: 'PARENT-SELF-UNLINK-ROLLBACK-STUDENT' }).lean();
  const legacyParent = await ParentModel.findOne({ user_id: parent.record_id }).lean();
  assert.deepEqual(persistedParent?.linked_student_ids, ['PARENT-SELF-UNLINK-ROLLBACK-STUDENT']);
  assert.equal(persistedParent?.linked_id, 'PARENT-SELF-UNLINK-ROLLBACK-STUDENT');
  assert.equal(persistedStudent?.parent_user_id, parent.record_id);
  assert.deepEqual(legacyParent?.linked_students, ['PARENT-SELF-UNLINK-ROLLBACK-STUDENT']);
});


test('real MongoDB: concurrent parent self-service claims for one child produce exactly one owner', async () => {
  const [parentA, parentB] = await UserModel.create([
    {
      record_id: 'PARENT-SELF-RACE-A',
      email: 'parent-self-race-a@example.test',
      password_hash: 'integration-only',
      name: 'Shared Guardian',
      role: 'parent',
      status: 'active',
      linked_student_ids: [],
    },
    {
      record_id: 'PARENT-SELF-RACE-B',
      email: 'parent-self-race-b@example.test',
      password_hash: 'integration-only',
      name: 'Shared Guardian',
      role: 'parent',
      status: 'active',
      linked_student_ids: [],
    },
  ]);
  await StudentModel.create({
    record_id: 'PARENT-SELF-RACE-STUDENT',
    admission_no: 'PL-SELF-RACE',
    roll_no: 'PL-SELF-RACE',
    full_name: 'Self Race Student',
    father_name: 'Shared Guardian',
    dob: '2014-08-18',
    gender: 'Male',
    class_name: 'Class 5',
    section: 'C',
    academic_status: 'Active',
    parent_user_id: '',
  });

  const identity = {
    father_name: 'Shared Guardian',
    student_name: 'Self Race Student',
    class_name: 'Class 5',
    roll_no: 'PL-SELF-RACE',
  };
  const authA = token(parentA.record_id!, parentA.email, 'parent', parentA.name);
  const authB = token(parentB.record_id!, parentB.email, 'parent', parentB.name);
  const [discoveryA, discoveryB] = await Promise.all([
    request('/parents/find-child', authA, identity),
    request('/parents/find-child', authB, identity),
  ]);
  assert.equal(discoveryA.status, 200, JSON.stringify(discoveryA.body));
  assert.equal(discoveryB.status, 200, JSON.stringify(discoveryB.body));
  assert.equal(discoveryA.body.matches.length, 1);
  assert.equal(discoveryB.body.matches.length, 1);
  const studentId = discoveryA.body.matches[0].id;
  const results = await Promise.all([
    request('/parents/confirm-link-child', authA, { ...identity, student_id: studentId }),
    request('/parents/confirm-link-child', authB, { ...identity, student_id: studentId }),
  ]);

  assert.deepEqual(results.map(result => result.status).sort(), [200, 409], JSON.stringify(results));
  const student = await StudentModel.findOne({ record_id: 'PARENT-SELF-RACE-STUDENT' }).lean();
  assert.ok([parentA.record_id, parentB.record_id].includes(student?.parent_user_id || ''));
  const persistedA = await UserModel.findById(parentA._id).lean();
  const persistedB = await UserModel.findById(parentB._id).lean();
  const owners = [persistedA, persistedB].filter(parent => parent?.linked_student_ids?.includes('PARENT-SELF-RACE-STUDENT'));
  assert.equal(owners.length, 1);
  assert.equal(await AuditLogModel.countDocuments({ action: 'Linked Student to Parent', target_id: 'PARENT-SELF-RACE-STUDENT' }), 1);
});

test('real MongoDB: confirm-link-child atomically updates all parent relationship records', async () => {
  const parent = await UserModel.create({
    record_id: 'PARENT-CONFIRM-LINK',
    email: 'parent-confirm-link@example.test',
    password_hash: 'integration-only',
    name: 'Confirm Link Guardian',
    role: 'parent',
    status: 'active',
    linked_id: '',
    linked_student_ids: [],
  });
  await StudentModel.create({
    record_id: 'PARENT-CONFIRM-STUDENT',
    admission_no: 'PL-CONFIRM-01',
    roll_no: 'PL-CONFIRM-01',
    full_name: 'Confirm Link Student',
    father_name: 'Confirm Link Guardian',
    dob: '2015-09-19',
    gender: 'Female',
    class_name: 'Class 4',
    section: 'B',
    academic_status: 'Active',
    parent_user_id: '',
  });

  const result = await request(
    '/parents/confirm-link-child',
    token(parent.record_id!, parent.email, 'parent', parent.name),
    {
      student_id: 'PARENT-CONFIRM-STUDENT',
      father_name: 'Confirm Link Guardian',
      student_name: 'Confirm Link Student',
      class_name: 'Class 4',
      roll_no: 'PL-CONFIRM-01',
    }
  );
  assert.equal(result.status, 200, JSON.stringify(result.body));

  const persistedParent = await UserModel.findById(parent._id).lean();
  const persistedStudent = await StudentModel.findOne({ record_id: 'PARENT-CONFIRM-STUDENT' }).lean();
  const legacyParent = await ParentModel.findOne({ user_id: parent.record_id }).lean();
  assert.deepEqual(persistedParent?.linked_student_ids, ['PARENT-CONFIRM-STUDENT']);
  assert.equal(persistedParent?.linked_id, 'PARENT-CONFIRM-STUDENT');
  assert.equal(persistedStudent?.parent_user_id, parent.record_id);
  assert.deepEqual(legacyParent?.linked_students, ['PARENT-CONFIRM-STUDENT']);
  assert.equal(await AuditLogModel.countDocuments({ action: 'Linked Student to Guardian Account', target_id: 'PARENT-CONFIRM-STUDENT' }), 1);
});

test('real MongoDB: audit failure rolls back admin parent unlink across all relationship records', async () => {
  const admin = await UserModel.findOne({ record_id: 'PARENT-LINK-ADMIN' });
  const parent = await UserModel.create({
    record_id: 'PARENT-ADMIN-UNLINK-ROLLBACK',
    email: 'parent-admin-unlink-rollback@example.test',
    password_hash: 'integration-only',
    name: 'Admin Unlink Rollback Guardian',
    role: 'parent',
    status: 'active',
    linked_id: 'PARENT-ADMIN-UNLINK-ROLLBACK-STUDENT',
    linked_student_ids: ['PARENT-ADMIN-UNLINK-ROLLBACK-STUDENT'],
  });
  await StudentModel.create({
    record_id: 'PARENT-ADMIN-UNLINK-ROLLBACK-STUDENT',
    admission_no: 'PL-ADMIN-UNLINK-ROLLBACK',
    roll_no: 'PL-ADMIN-UNLINK-ROLLBACK',
    full_name: 'Admin Unlink Rollback Student',
    father_name: 'Admin Unlink Rollback Guardian',
    gender: 'Male',
    class_name: 'Class 3',
    section: 'A',
    academic_status: 'Active',
    parent_user_id: parent.record_id,
  });
  await ParentModel.create({
    record_id: 'prt_PARENT-ADMIN-UNLINK-ROLLBACK',
    user_id: parent.record_id!,
    name: parent.name,
    father_name: parent.name,
    phone: '',
    email: parent.email,
    linked_students: ['PARENT-ADMIN-UNLINK-ROLLBACK-STUDENT'],
  });

  const originalCreate = (AuditLogModel as any).create;
  (AuditLogModel as any).create = async () => { throw new Error('simulated admin-unlink audit failure'); };
  let result: { status: number; body: any };
  try {
    result = await request(
      '/admin/parent-links/unlink',
      token(admin!.record_id!, admin!.email, 'super_admin', admin!.name),
      { parent_id: parent.record_id, student_id: 'PARENT-ADMIN-UNLINK-ROLLBACK-STUDENT' }
    );
  } finally {
    (AuditLogModel as any).create = originalCreate;
  }

  assert.equal(result!.status, 500);
  const persistedParent = await UserModel.findById(parent._id).lean();
  const persistedStudent = await StudentModel.findOne({ record_id: 'PARENT-ADMIN-UNLINK-ROLLBACK-STUDENT' }).lean();
  const legacyParent = await ParentModel.findOne({ user_id: parent.record_id }).lean();
  assert.deepEqual(persistedParent?.linked_student_ids, ['PARENT-ADMIN-UNLINK-ROLLBACK-STUDENT']);
  assert.equal(persistedParent?.linked_id, 'PARENT-ADMIN-UNLINK-ROLLBACK-STUDENT');
  assert.equal(persistedStudent?.parent_user_id, parent.record_id);
  assert.deepEqual(legacyParent?.linked_students, ['PARENT-ADMIN-UNLINK-ROLLBACK-STUDENT']);
});


test('real MongoDB: parent self-service unlink refuses to clear a child transferred to another guardian', async () => {
  const [formerParent, currentParent] = await UserModel.create([
    {
      record_id: 'PARENT-TRANSFER-FORMER',
      email: 'parent-transfer-former@example.test',
      password_hash: 'integration-only',
      name: 'Former Guardian',
      role: 'parent',
      status: 'active',
      linked_id: 'PARENT-TRANSFER-STUDENT',
      linked_student_ids: ['PARENT-TRANSFER-STUDENT'],
    },
    {
      record_id: 'PARENT-TRANSFER-CURRENT',
      email: 'parent-transfer-current@example.test',
      password_hash: 'integration-only',
      name: 'Current Guardian',
      role: 'parent',
      status: 'active',
      linked_id: 'PARENT-TRANSFER-STUDENT',
      linked_student_ids: ['PARENT-TRANSFER-STUDENT'],
    },
  ]);
  await StudentModel.create({
    record_id: 'PARENT-TRANSFER-STUDENT',
    admission_no: 'PL-TRANSFER-01',
    roll_no: 'PL-TRANSFER-01',
    full_name: 'Transferred Student',
    father_name: 'Current Guardian',
    dob: '2016-10-20',
    gender: 'Male',
    class_name: 'Class 3',
    section: 'A',
    academic_status: 'Active',
    parent_user_id: currentParent.record_id,
  });
  await ParentModel.create({
    record_id: 'prt_PARENT-TRANSFER-FORMER',
    user_id: formerParent.record_id!,
    name: formerParent.name,
    father_name: formerParent.name,
    phone: '',
    email: formerParent.email,
    linked_students: ['PARENT-TRANSFER-STUDENT'],
  });

  const result = await request(
    '/parents/unlink-child',
    token(formerParent.record_id!, formerParent.email, 'parent', formerParent.name),
    { student_id: 'PARENT-TRANSFER-STUDENT' }
  );
  assert.equal(result.status, 403, JSON.stringify(result.body));

  const student = await StudentModel.findOne({ record_id: 'PARENT-TRANSFER-STUDENT' }).lean();
  const former = await UserModel.findById(formerParent._id).lean();
  const current = await UserModel.findById(currentParent._id).lean();
  assert.equal(student?.parent_user_id, currentParent.record_id);
  assert.deepEqual(former?.linked_student_ids, ['PARENT-TRANSFER-STUDENT']);
  assert.deepEqual(current?.linked_student_ids, ['PARENT-TRANSFER-STUDENT']);
});

test('real MongoDB: admin unlink cleans stale former-parent aliases without clearing the new guardian claim', async () => {
  const admin = await UserModel.findOne({ record_id: 'PARENT-LINK-ADMIN' });
  const [formerParent, currentParent] = await UserModel.create([
    {
      record_id: 'PARENT-ADMIN-TRANSFER-FORMER',
      email: 'parent-admin-transfer-former@example.test',
      password_hash: 'integration-only',
      name: 'Former Admin Guardian',
      role: 'parent',
      status: 'active',
      linked_id: 'PARENT-ADMIN-TRANSFER-STUDENT',
      linked_student_ids: ['PARENT-ADMIN-TRANSFER-STUDENT'],
    },
    {
      record_id: 'PARENT-ADMIN-TRANSFER-CURRENT',
      email: 'parent-admin-transfer-current@example.test',
      password_hash: 'integration-only',
      name: 'Current Admin Guardian',
      role: 'parent',
      status: 'active',
      linked_id: 'PARENT-ADMIN-TRANSFER-STUDENT',
      linked_student_ids: ['PARENT-ADMIN-TRANSFER-STUDENT'],
    },
  ]);
  await StudentModel.create({
    record_id: 'PARENT-ADMIN-TRANSFER-STUDENT',
    admission_no: 'PL-ADMIN-TRANSFER-01',
    roll_no: 'PL-ADMIN-TRANSFER-01',
    full_name: 'Admin Transferred Student',
    father_name: 'Current Admin Guardian',
    gender: 'Female',
    class_name: 'Class 2',
    section: 'B',
    academic_status: 'Active',
    parent_user_id: currentParent.record_id,
  });
  await ParentModel.create({
    record_id: 'prt_PARENT-ADMIN-TRANSFER-FORMER',
    user_id: formerParent.record_id!,
    name: formerParent.name,
    father_name: formerParent.name,
    phone: '',
    email: formerParent.email,
    linked_students: ['PARENT-ADMIN-TRANSFER-STUDENT'],
  });

  const result = await request(
    '/admin/parent-links/unlink',
    token(admin!.record_id!, admin!.email, 'super_admin', admin!.name),
    { parent_id: formerParent.record_id, student_id: 'PARENT-ADMIN-TRANSFER-STUDENT' }
  );
  assert.equal(result.status, 200, JSON.stringify(result.body));

  const student = await StudentModel.findOne({ record_id: 'PARENT-ADMIN-TRANSFER-STUDENT' }).lean();
  const former = await UserModel.findById(formerParent._id).lean();
  const current = await UserModel.findById(currentParent._id).lean();
  const formerLegacy = await ParentModel.findOne({ user_id: formerParent.record_id }).lean();
  assert.equal(student?.parent_user_id, currentParent.record_id);
  assert.deepEqual(former?.linked_student_ids, []);
  assert.deepEqual(current?.linked_student_ids, ['PARENT-ADMIN-TRANSFER-STUDENT']);
  assert.deepEqual(formerLegacy?.linked_students, []);
});


test('real MongoDB: duplicate legacy-profile key rolls back the earlier admin student and parent writes', async () => {
  const admin = await UserModel.findOne({ record_id: 'PARENT-LINK-ADMIN' });
  const parent = await UserModel.create({
    record_id: 'PARENT-LINK-DUPLICATE-PROFILE',
    email: 'parent-duplicate-profile@example.test',
    password_hash: 'integration-only',
    name: 'Duplicate Profile Guardian',
    role: 'parent',
    status: 'active',
    linked_id: '',
    linked_student_ids: [],
  });
  await StudentModel.create({
    record_id: 'PARENT-LINK-DUPLICATE-PROFILE-STUDENT',
    admission_no: 'PL-DUPLICATE-PROFILE',
    roll_no: 'PL-DUPLICATE-PROFILE',
    full_name: 'Duplicate Profile Student',
    father_name: 'Duplicate Profile Guardian',
    gender: 'Female',
    class_name: 'Class 3',
    section: 'C',
    academic_status: 'Active',
    parent_user_id: '',
  });

  // Force a real unique-index failure after the transaction has already claimed
  // the student and updated the parent account, but before the audit can commit.
  await ParentModel.create({
    record_id: 'prt_PARENT-LINK-DUPLICATE-PROFILE',
    user_id: 'UNRELATED-LEGACY-PARENT',
    name: 'Unrelated Legacy Profile',
    father_name: 'Unrelated Legacy Profile',
    phone: '',
    email: 'unrelated-legacy-profile@example.test',
    linked_students: [],
  });

  const result = await request(
    '/admin/parent-links/link',
    token(admin!.record_id!, admin!.email, 'super_admin', admin!.name),
    { parent_id: parent.record_id, student_id: 'PARENT-LINK-DUPLICATE-PROFILE-STUDENT' }
  );
  assert.equal(result.status, 500, JSON.stringify(result.body));

  const persistedParent = await UserModel.findById(parent._id).lean();
  const persistedStudent = await StudentModel.findOne({ record_id: 'PARENT-LINK-DUPLICATE-PROFILE-STUDENT' }).lean();
  const auditCount = await AuditLogModel.countDocuments({
    action: 'Admin Linked Student to Parent',
    target_id: 'PARENT-LINK-DUPLICATE-PROFILE-STUDENT',
  });
  assert.deepEqual(persistedParent?.linked_student_ids, []);
  assert.equal(persistedParent?.linked_id || '', '');
  assert.equal(persistedStudent?.parent_user_id || '', '');
  assert.equal(auditCount, 0);
});


test('real MongoDB: concurrent parent child unlinks recompute the active child from the transaction snapshot', async () => {
  const parentUser = await UserModel.create({
    record_id: 'PARENT-UNLINK-CONCURRENCY',
    email: 'parent-unlink-concurrency@example.test',
    password_hash: 'integration-only',
    name: 'Concurrent Unlink Parent',
    role: 'parent',
    status: 'active',
    linked_id: 'UNLINK-STUDENT-A',
    linked_student_ids: ['UNLINK-STUDENT-A', 'UNLINK-STUDENT-B'],
  });
  await StudentModel.create([
    {
      record_id: 'UNLINK-STUDENT-A',
      admission_no: 'UNLINK-A',
      roll_no: 'UNLINK-101',
      full_name: 'Unlink Student A',
      father_name: 'Concurrent Unlink Parent',
      dob: '2011-01-01',
      gender: 'Male',
      class_name: '6',
      section: 'A',
      parent_user_id: parentUser.record_id,
    },
    {
      record_id: 'UNLINK-STUDENT-B',
      admission_no: 'UNLINK-B',
      roll_no: 'UNLINK-102',
      full_name: 'Unlink Student B',
      father_name: 'Concurrent Unlink Parent',
      dob: '2011-02-02',
      gender: 'Female',
      class_name: '6',
      section: 'B',
      parent_user_id: parentUser.record_id,
    },
  ]);
  await ParentModel.create({
    record_id: 'prt_PARENT-UNLINK-CONCURRENCY',
    user_id: parentUser.record_id,
    name: parentUser.name,
    father_name: parentUser.name,
    email: parentUser.email,
    linked_students: ['UNLINK-STUDENT-A', 'UNLINK-STUDENT-B'],
  });

  const auth = token(parentUser.record_id!, parentUser.email, 'parent', parentUser.name);
  const unlink = (student_id: string) => fetch(`${baseUrl}/parents/unlink-child`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${auth}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ student_id }),
  });

  const [responseA, responseB] = await Promise.all([
    unlink('UNLINK-STUDENT-A'),
    unlink('UNLINK-STUDENT-B'),
  ]);
  assert.equal(responseA.status, 200, await responseA.text());
  assert.equal(responseB.status, 200, await responseB.text());

  const refreshedParent = await UserModel.findById(parentUser._id).lean();
  assert.deepEqual(refreshedParent?.linked_student_ids, []);
  assert.equal(refreshedParent?.linked_id, '');

  const [studentA, studentB] = await Promise.all([
    StudentModel.findOne({ record_id: 'UNLINK-STUDENT-A' }).lean(),
    StudentModel.findOne({ record_id: 'UNLINK-STUDENT-B' }).lean(),
  ]);
  assert.ok(!studentA?.parent_user_id);
  assert.ok(!studentB?.parent_user_id);
  const legacyParent = await ParentModel.findOne({ user_id: parentUser.record_id }).lean();
  assert.deepEqual(legacyParent?.linked_students, []);
});

test('real MongoDB HTTP: stale parent JWT cannot unlink a child after the live relationship has been removed', async () => {
  const admin = await UserModel.create({
    record_id: 'PARENT-STALE-UNLINK-ADMIN',
    email: 'parent-stale-unlink-admin@example.test',
    password_hash: 'integration-only',
    name: 'Stale Unlink Admin',
    role: 'super_admin',
    status: 'active',
  });
  const parent = await UserModel.create({
    record_id: 'PARENT-STALE-UNLINK-PARENT',
    email: 'parent-stale-unlink@example.test',
    password_hash: 'integration-only',
    name: 'Stale Unlink Parent',
    role: 'parent',
    status: 'active',
    linked_id: 'PARENT-STALE-UNLINK-STUDENT',
    linked_student_ids: ['PARENT-STALE-UNLINK-STUDENT'],
  });
  await StudentModel.create({
    record_id: 'PARENT-STALE-UNLINK-STUDENT',
    admission_no: 'PL-STALE-UNLINK-01',
    roll_no: 'PL-STALE-01',
    full_name: 'Stale Unlink Student',
    father_name: parent.name,
    gender: 'Male',
    class_name: 'Class 5',
    section: 'A',
    academic_status: 'Active',
    parent_user_id: parent.record_id,
  });
  await ParentModel.create({
    record_id: 'prt_PARENT-STALE-UNLINK-PARENT',
    user_id: parent.record_id,
    name: parent.name,
    father_name: parent.name,
    phone: '',
    email: parent.email,
    linked_students: ['PARENT-STALE-UNLINK-STUDENT'],
  });

  // Capture a token while the relationship exists, then remove the relationship
  // through the real admin endpoint before reusing that old token.
  const staleParentToken = generateToken({
    id: parent.record_id!,
    email: parent.email,
    role: 'parent',
    name: parent.name,
    linked_id: 'PARENT-STALE-UNLINK-STUDENT',
    linked_student_ids: ['PARENT-STALE-UNLINK-STUDENT'],
  });
  const adminToken = token(admin.record_id!, admin.email, 'super_admin', admin.name);
  const adminUnlink = await request('/admin/parent-links/unlink', adminToken, {
    parent_id: parent.record_id,
    student_id: 'PARENT-STALE-UNLINK-STUDENT',
  });
  assert.equal(adminUnlink.status, 200, JSON.stringify(adminUnlink.body));

  const staleAttempt = await request(
    '/parents/unlink-child',
    staleParentToken,
    { student_id: 'PARENT-STALE-UNLINK-STUDENT' }
  );
  assert.equal(staleAttempt.status, 403, JSON.stringify(staleAttempt.body));

  const [persistedParent, persistedStudent, legacyParent] = await Promise.all([
    UserModel.findById(parent._id).lean(),
    StudentModel.findOne({ record_id: 'PARENT-STALE-UNLINK-STUDENT' }).lean(),
    ParentModel.findOne({ user_id: parent.record_id }).lean(),
  ]);
  assert.deepEqual(persistedParent?.linked_student_ids, []);
  assert.equal(persistedParent?.linked_id, '');
  assert.equal(persistedStudent?.parent_user_id, '');
  assert.deepEqual(legacyParent?.linked_students, []);
  assert.equal(await AuditLogModel.countDocuments({
    action: 'Admin Unlinked Student from Parent',
    target_id: 'PARENT-STALE-UNLINK-STUDENT',
  }), 1, 'the stale request must not write a second unlink audit event');
});

test('real MongoDB HTTP: stale parent JWT cannot read a child after an administrator unlinks that child', async () => {
  const admin = await UserModel.create({
    record_id: 'PARENT-STALE-READ-ADMIN',
    email: 'parent-stale-read-admin@example.test',
    password_hash: 'integration-only',
    name: 'Stale Read Admin',
    role: 'super_admin',
    status: 'active',
  });
  const parent = await UserModel.create({
    record_id: 'PARENT-STALE-READ-PARENT',
    email: 'parent-stale-read@example.test',
    password_hash: 'integration-only',
    name: 'Stale Read Guardian',
    role: 'parent',
    status: 'active',
    linked_id: 'PARENT-STALE-READ-STUDENT',
    linked_student_ids: ['PARENT-STALE-READ-STUDENT'],
  });
  await StudentModel.create({
    record_id: 'PARENT-STALE-READ-STUDENT',
    admission_no: 'PL-STALE-READ-01',
    roll_no: 'PL-STALE-READ-01',
    full_name: 'Stale Read Student',
    father_name: parent.name,
    gender: 'Female',
    class_name: 'Class 4',
    section: 'B',
    academic_status: 'Active',
    parent_user_id: parent.record_id,
  });
  await ParentModel.create({
    record_id: 'prt_PARENT-STALE-READ-PARENT',
    user_id: parent.record_id,
    name: parent.name,
    father_name: parent.name,
    phone: '',
    email: parent.email,
    linked_students: ['PARENT-STALE-READ-STUDENT'],
  });

  const staleParentToken = generateToken({
    id: parent.record_id!,
    email: parent.email,
    role: 'parent',
    name: parent.name,
    linked_id: 'PARENT-STALE-READ-STUDENT',
    linked_student_ids: ['PARENT-STALE-READ-STUDENT'],
  });
  const adminToken = token(admin.record_id!, admin.email, 'super_admin', admin.name);
  const adminUnlink = await request('/admin/parent-links/unlink', adminToken, {
    parent_id: parent.record_id,
    student_id: 'PARENT-STALE-READ-STUDENT',
  });
  assert.equal(adminUnlink.status, 200, JSON.stringify(adminUnlink.body));

  const staleRead = await fetch(baseUrl + '/students/PARENT-STALE-READ-STUDENT', {
    headers: { Authorization: 'Bearer ' + staleParentToken },
  });
  assert.equal(staleRead.status, 403, await staleRead.text());

  const [persistedParent, persistedStudent, legacyParent] = await Promise.all([
    UserModel.findById(parent._id).lean(),
    StudentModel.findOne({ record_id: 'PARENT-STALE-READ-STUDENT' }).lean(),
    ParentModel.findOne({ user_id: parent.record_id }).lean(),
  ]);
  assert.deepEqual(persistedParent?.linked_student_ids, []);
  assert.equal(persistedParent?.linked_id, '');
  assert.equal(persistedStudent?.parent_user_id, '');
  assert.deepEqual(legacyParent?.linked_students, []);
});


test('real MongoDB HTTP: stale parent JWT cannot see child-targeted notifications after unlink', async () => {
  const admin = await UserModel.create({
    record_id: 'PARENT-STALE-NOTIF-ADMIN',
    email: 'parent-stale-notif-admin@example.test',
    password_hash: 'integration-only',
    name: 'Stale Notification Admin',
    role: 'super_admin',
    status: 'active',
  });
  const parent = await UserModel.create({
    record_id: 'PARENT-STALE-NOTIF-PARENT',
    email: 'parent-stale-notif@example.test',
    password_hash: 'integration-only',
    name: 'Stale Notification Guardian',
    role: 'parent',
    status: 'active',
    linked_id: 'PARENT-STALE-NOTIF-STUDENT',
    linked_student_ids: ['PARENT-STALE-NOTIF-STUDENT'],
  });
  await StudentModel.create({
    record_id: 'PARENT-STALE-NOTIF-STUDENT',
    admission_no: 'PL-STALE-NOTIF-01',
    roll_no: 'PL-STALE-NOTIF-01',
    full_name: 'Stale Notification Student',
    father_name: parent.name,
    gender: 'Male',
    class_name: 'Class 5',
    section: 'A',
    academic_status: 'Active',
    parent_user_id: parent.record_id,
  });
  await ParentModel.create({
    record_id: 'prt_PARENT-STALE-NOTIF-PARENT',
    user_id: parent.record_id,
    name: parent.name,
    father_name: parent.name,
    phone: '',
    email: parent.email,
    linked_students: ['PARENT-STALE-NOTIF-STUDENT'],
  });

  const staleParentToken = generateToken({
    id: parent.record_id!,
    email: parent.email,
    role: 'parent',
    name: parent.name,
    linked_id: 'PARENT-STALE-NOTIF-STUDENT',
    linked_student_ids: ['PARENT-STALE-NOTIF-STUDENT'],
  });
  const adminToken = token(admin.record_id!, admin.email, 'super_admin', admin.name);
  const adminUnlink = await request('/admin/parent-links/unlink', adminToken, {
    parent_id: parent.record_id,
    student_id: 'PARENT-STALE-NOTIF-STUDENT',
  });
  assert.equal(adminUnlink.status, 200, JSON.stringify(adminUnlink.body));

  const notification = await NotificationModel.create({
    notification_id: 'NOTIF-STALE-PARENT-CHILD-001',
    user_id: 'PARENT-STALE-NOTIF-STUDENT',
    role: 'parent',
    title: 'Former child alert',
    message: 'This alert belongs to the unlinked child.',
    read: false,
  });

  const response = await fetch(baseUrl + '/notifications', {
    headers: { Authorization: 'Bearer ' + staleParentToken },
  });
  assert.equal(response.status, 200);
  const visible = await response.json() as any[];
  assert.equal(
    visible.some(item => String(item.id || item.notification_id) === String(notification._id)),
    false,
    'an old child link in the JWT must not keep child-targeted notifications visible'
  );

  const unreadCount = await fetch(baseUrl + '/notifications/unread-count', {
    headers: { Authorization: 'Bearer ' + staleParentToken },
  });
  assert.equal(unreadCount.status, 200);
  assert.equal((await unreadCount.json() as any).unreadCount, 0);

  const markFormerChildNotificationRead = await fetch(
    baseUrl + '/notifications/' + notification._id.toString() + '/read',
    { method: 'PUT', headers: { Authorization: 'Bearer ' + staleParentToken } },
  );
  assert.equal(markFormerChildNotificationRead.status, 403);
});


test('real MongoDB: inactive parent accounts cannot discover or claim children through self-service linking', async () => {
  const parent = await UserModel.create({
    record_id: 'PARENT-INACTIVE-LINK',
    email: 'parent-inactive-link@example.test',
    password_hash: 'integration-only',
    name: 'Inactive Link Guardian',
    role: 'parent',
    status: 'inactive',
    linked_id: '',
    linked_student_ids: [],
  });
  await StudentModel.create({
    record_id: 'PARENT-INACTIVE-LINK-STUDENT',
    admission_no: 'PL-INACTIVE-01',
    roll_no: 'PL-INACTIVE-01',
    full_name: 'Inactive Link Student',
    father_name: 'Inactive Link Guardian',
    dob: '2014-06-12',
    gender: 'Female',
    class_name: 'Class 5',
    section: 'A',
    academic_status: 'Active',
    parent_user_id: '',
  });

  const auth = token(parent.record_id!, parent.email, 'parent', parent.name);
  const discover = await request('/parents/find-child', auth, {
    father_name: 'Inactive Link Guardian',
    student_name: 'Inactive Link Student',
    class_name: 'Class 5',
    roll_no: 'PL-INACTIVE-01',
  });
  const confirmLink = await request('/parents/confirm-link-child', auth, {
    student_id: 'PARENT-INACTIVE-LINK-STUDENT',
    father_name: 'Inactive Link Guardian',
    student_name: 'Inactive Link Student',
    class_name: 'Class 5',
    roll_no: 'PL-INACTIVE-01',
  });

  assert.deepEqual([discover.status, confirmLink.status], [403, 403]);
  const persistedParent = await UserModel.findById(parent._id).lean();
  const persistedStudent = await StudentModel.findOne({ record_id: 'PARENT-INACTIVE-LINK-STUDENT' }).lean();
  assert.deepEqual(persistedParent?.linked_student_ids, []);
  assert.equal(persistedParent?.linked_id || '', '');
  assert.equal(persistedStudent?.parent_user_id || '', '');
  assert.equal(await AuditLogModel.countDocuments({
    target_id: 'PARENT-INACTIVE-LINK-STUDENT',
    action: { $in: ['Linked Student to Parent', 'Linked Student to Guardian Account'] },
  }), 0);
});



test('real MongoDB HTTP: reactivating a former parent never restores a transferred guardian relationship', async () => {
  const admin = await UserModel.findOne({ record_id: 'PARENT-LINK-ADMIN' });
  assert.ok(admin, 'shared integration super-admin fixture must exist');

  const formerParent = await UserModel.create({
    record_id: 'PARENT-REACTIVATE-FORMER',
    email: 'parent-reactivate-former@example.test',
    password_hash: 'integration-only',
    name: 'Former Guardian',
    role: 'parent',
    status: 'active',
    linked_id: 'PARENT-REACTIVATE-STUDENT',
    linked_student_ids: ['PARENT-REACTIVATE-STUDENT'],
  });
  const newParent = await UserModel.create({
    record_id: 'PARENT-REACTIVATE-NEW',
    email: 'parent-reactivate-new@example.test',
    password_hash: 'integration-only',
    name: 'Current Guardian',
    role: 'parent',
    status: 'active',
    linked_id: '',
    linked_student_ids: [],
  });
  await StudentModel.create({
    record_id: 'PARENT-REACTIVATE-STUDENT',
    admission_no: 'PL-REACTIVATE-01',
    roll_no: 'PL-REACTIVATE-01',
    full_name: 'Reactivation Transfer Student',
    father_name: 'Former Guardian',
    gender: 'Female',
    class_name: 'Class 4',
    section: 'A',
    academic_status: 'Active',
    parent_user_id: formerParent.record_id,
  });
  await FeeRefundModel.create({
    refund_reference: 'REF-PARENT-UNLINK-HISTORY-0001',
    idempotency_key: 'parent-unlink-history-0001',
    payment_id: 'PAYMENT-PARENT-UNLINK-HISTORY-0001',
    payment_reference: 'PAY-PARENT-UNLINK-HISTORY-0001',
    original_receipt_no: 'REC-PARENT-UNLINK-HISTORY-0001',
    fee_id: 'FEE-PARENT-UNLINK-HISTORY-0001',
    student_id: 'PARENT-REACTIVATE-STUDENT',
    refund_amount: 125,
    currency: 'PKR',
    reason: 'Duplicate fee payment',
    requested_by_id: 'INTEGRATION-ADMIN',
    requested_by_name: 'Integration Admin',
    requested_by_role: 'admin',
  });
  await ParentModel.create({
    record_id: 'prt_PARENT-REACTIVATE-FORMER',
    user_id: formerParent.record_id!,
    name: formerParent.name,
    father_name: formerParent.name,
    phone: '',
    email: formerParent.email,
    linked_students: ['PARENT-REACTIVATE-STUDENT'],
  });

  const adminToken = token(admin.record_id!, admin.email, 'super_admin', admin.name);
  const formerParentToken = token(
    formerParent.record_id!,
    formerParent.email,
    'parent',
    formerParent.name,
    ['PARENT-REACTIVATE-STUDENT'],
  );

  const deactivate = await fetch(baseUrl + '/users/' + formerParent.record_id, {
    method: 'PUT',
    headers: { Authorization: 'Bearer ' + adminToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'inactive' }),
  });
  assert.equal(deactivate.status, 200, await deactivate.text());

  const unlink = await request('/admin/parent-links/unlink', adminToken, {
    parent_id: formerParent.record_id,
    student_id: 'PARENT-REACTIVATE-STUDENT',
  });
  assert.equal(unlink.status, 200, JSON.stringify(unlink.body));

  const transfer = await request('/admin/parent-links/link', adminToken, {
    parent_id: newParent.record_id,
    student_id: 'PARENT-REACTIVATE-STUDENT',
  });
  assert.equal(transfer.status, 200, JSON.stringify(transfer.body));

  const reactivate = await fetch(baseUrl + '/users/' + formerParent.record_id, {
    method: 'PUT',
    headers: { Authorization: 'Bearer ' + adminToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'active' }),
  });
  assert.equal(reactivate.status, 200, await reactivate.text());

  const formerParentAfter = await UserModel.findById(formerParent._id).lean();
  const newParentAfter = await UserModel.findById(newParent._id).lean();
  const studentAfter = await StudentModel.findOne({ record_id: 'PARENT-REACTIVATE-STUDENT' }).lean();
  const formerLegacy = await ParentModel.findOne({ user_id: formerParent.record_id }).lean();
  const newLegacy = await ParentModel.findOne({ user_id: newParent.record_id }).lean();

  assert.equal(formerParentAfter?.status, 'active');
  assert.equal(formerParentAfter?.linked_id || '', '');
  assert.deepEqual(formerParentAfter?.linked_student_ids || [], []);
  assert.equal(studentAfter?.parent_user_id, newParent.record_id);
  assert.equal(newParentAfter?.linked_id, 'PARENT-REACTIVATE-STUDENT');
  assert.deepEqual(newParentAfter?.linked_student_ids, ['PARENT-REACTIVATE-STUDENT']);
  assert.deepEqual(formerLegacy?.linked_students || [], []);
  assert.deepEqual(newLegacy?.linked_students, ['PARENT-REACTIVATE-STUDENT']);

  const formerRefundHistory = await fetch(baseUrl + '/parent/refunds/history', {
    headers: { Authorization: 'Bearer ' + formerParentToken },
  });
  assert.equal(formerRefundHistory.status, 200);
  assert.deepEqual(await formerRefundHistory.json(), [], 'stale parent JWT must not expose refunds for a child transferred to another guardian');

  const newParentToken = token(newParent.record_id!, newParent.email, 'parent', newParent.name, ['PARENT-REACTIVATE-STUDENT']);
  const currentRefundHistory = await fetch(baseUrl + '/parent/refunds/history', {
    headers: { Authorization: 'Bearer ' + newParentToken },
  });
  assert.equal(currentRefundHistory.status, 200);
  const currentRefunds = await currentRefundHistory.json();
  assert.equal(currentRefunds.length, 1, 'current guardian must retain access to the transferred student refund history');
  assert.equal(currentRefunds[0]?.refund_reference, 'REF-PARENT-UNLINK-HISTORY-0001');

  const formerAccess = await fetch(baseUrl + '/students/PARENT-REACTIVATE-STUDENT', {
    headers: { Authorization: 'Bearer ' + formerParentToken },
  });
  assert.equal(formerAccess.status, 403);
});

test('real MongoDB: concurrent admin unlink and relink preserve exactly one final parent owner', async () => {
  const admin = await UserModel.findOne({ record_id: 'PARENT-LINK-ADMIN' });
  assert.ok(admin, 'integration admin fixture must exist');
  const [formerParent, nextParent] = await UserModel.create([
    {
      record_id: 'PARENT-TRANSFER-RACE-FORMER',
      email: 'parent-transfer-race-former@example.test',
      password_hash: 'integration-only',
      name: 'Transfer Race Former Guardian',
      role: 'parent',
      status: 'active',
      linked_id: 'PARENT-TRANSFER-RACE-STUDENT',
      linked_student_ids: ['PARENT-TRANSFER-RACE-STUDENT'],
    },
    {
      record_id: 'PARENT-TRANSFER-RACE-NEXT',
      email: 'parent-transfer-race-next@example.test',
      password_hash: 'integration-only',
      name: 'Transfer Race New Guardian',
      role: 'parent',
      status: 'active',
      linked_id: '',
      linked_student_ids: [],
    },
  ]);
  await StudentModel.create({
    record_id: 'PARENT-TRANSFER-RACE-STUDENT',
    admission_no: 'PL-TRANSFER-RACE-01',
    roll_no: 'PL-TRANSFER-RACE-01',
    full_name: 'Transfer Race Student',
    father_name: 'Transfer Race New Guardian',
    dob: '2015-08-19',
    gender: 'Female',
    class_name: 'Class 4',
    section: 'A',
    academic_status: 'Active',
    parent_user_id: formerParent.record_id,
  });
  await ParentModel.create({
    record_id: 'prt_PARENT-TRANSFER-RACE-FORMER',
    user_id: formerParent.record_id!,
    name: formerParent.name,
    father_name: formerParent.name,
    email: formerParent.email,
    linked_students: ['PARENT-TRANSFER-RACE-STUDENT'],
  });

  const adminToken = token(admin!.record_id!, admin!.email, 'super_admin', admin!.name);
  const [unlink, relink] = await Promise.all([
    request('/admin/parent-links/unlink', adminToken, {
      parent_id: formerParent.record_id,
      student_id: 'PARENT-TRANSFER-RACE-STUDENT',
    }),
    request('/admin/parent-links/link', adminToken, {
      parent_id: nextParent.record_id,
      student_id: 'PARENT-TRANSFER-RACE-STUDENT',
    }),
  ]);

  assert.equal(unlink.status, 200, JSON.stringify(unlink.body));
  assert.ok(
    relink.status === 200 || relink.status === 409,
    `concurrent relink should either win after unlink or safely report the existing owner: ${JSON.stringify(relink.body)}`,
  );
  // If the relink observed the old owner before the unlink committed, a clean
  // retry after both transactions settle must succeed without touching any other owner.
  const finalRelink = relink.status === 409
    ? await request('/admin/parent-links/link', adminToken, {
        parent_id: nextParent.record_id,
        student_id: 'PARENT-TRANSFER-RACE-STUDENT',
      })
    : relink;
  assert.equal(finalRelink.status, 200, JSON.stringify(finalRelink.body));

  const [student, former, next, legacyFormer, legacyNext] = await Promise.all([
    StudentModel.findOne({ record_id: 'PARENT-TRANSFER-RACE-STUDENT' }).lean(),
    UserModel.findById(formerParent._id).lean(),
    UserModel.findById(nextParent._id).lean(),
    ParentModel.findOne({ user_id: formerParent.record_id }).lean(),
    ParentModel.findOne({ user_id: nextParent.record_id }).lean(),
  ]);

  assert.equal(student?.parent_user_id, nextParent.record_id);
  assert.deepEqual(former?.linked_student_ids || [], []);
  assert.equal(former?.linked_id || '', '');
  assert.deepEqual(next?.linked_student_ids, ['PARENT-TRANSFER-RACE-STUDENT']);
  assert.equal(next?.linked_id, 'PARENT-TRANSFER-RACE-STUDENT');
  assert.deepEqual(legacyFormer?.linked_students || [], []);
  assert.deepEqual(legacyNext?.linked_students || [], ['PARENT-TRANSFER-RACE-STUDENT']);
  assert.equal(
    await AuditLogModel.countDocuments({
      action: { $in: ['Admin Linked Student to Parent', 'Admin Unlinked Student from Parent'] },
      target_id: 'PARENT-TRANSFER-RACE-STUDENT',
    }),
    2,
  );
});


test('real MongoDB: deleting a parent atomically removes account aliases and only its current student ownership', async () => {
  const admin = await UserModel.create({
    record_id: 'PARENT-DELETE-ADMIN',
    email: 'parent-delete-admin@example.test',
    password_hash: 'integration-only',
    name: 'Parent Delete Admin',
    role: 'super_admin',
    status: 'active',
  });
  const parent = await UserModel.create({
    record_id: 'PARENT-DELETE-OWNER',
    email: 'parent-delete-owner@example.test',
    password_hash: 'integration-only',
    name: 'Parent Delete Owner',
    role: 'parent',
    status: 'active',
    linked_id: 'PARENT-DELETE-CHILD',
    linked_student_ids: ['PARENT-DELETE-CHILD', 'PARENT-DELETE-STALE-ALIAS'],
  });
  const otherParent = await UserModel.create({
    record_id: 'PARENT-DELETE-OTHER',
    email: 'parent-delete-other@example.test',
    password_hash: 'integration-only',
    name: 'Parent Delete Other',
    role: 'parent',
    status: 'active',
    linked_student_ids: ['PARENT-DELETE-OTHER-CHILD'],
  });
  await StudentModel.create([
    {
      record_id: 'PARENT-DELETE-CHILD',
      admission_no: 'PD-001',
      roll_no: 'PD-001',
      full_name: 'Parent Delete Child',
      father_name: parent.name,
      gender: 'Male',
      class_name: 'Class 4',
      section: 'A',
      academic_status: 'Active',
      parent_user_id: parent.record_id,
    },
    {
      record_id: 'PARENT-DELETE-OTHER-CHILD',
      admission_no: 'PD-002',
      roll_no: 'PD-002',
      full_name: 'Parent Delete Other Child',
      father_name: otherParent.name,
      gender: 'Female',
      class_name: 'Class 4',
      section: 'B',
      academic_status: 'Active',
      parent_user_id: otherParent.record_id,
    },
  ]);
  await ParentModel.create([
    {
      record_id: 'prt_PARENT-DELETE-OWNER',
      user_id: parent.record_id!,
      name: parent.name,
      father_name: parent.name,
      phone: '',
      email: parent.email,
      linked_students: ['PARENT-DELETE-CHILD', 'PARENT-DELETE-STALE-ALIAS'],
    },
    {
      record_id: 'prt_PARENT-DELETE-OTHER',
      user_id: otherParent.record_id!,
      name: otherParent.name,
      father_name: otherParent.name,
      phone: '',
      email: otherParent.email,
      linked_students: ['PARENT-DELETE-OTHER-CHILD'],
    },
  ]);

  const response = await fetch(baseUrl + '/parents/' + parent.record_id, {
    method: 'DELETE',
    headers: { Authorization: 'Bearer ' + token(admin.record_id!, admin.email, 'super_admin', admin.name) },
  });
  const raw = await response.text();
  let body: any = null;
  try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
  assert.equal(response.status, 200, JSON.stringify(body));

  assert.equal(await UserModel.findById(parent._id), null);
  assert.equal(await ParentModel.countDocuments({ user_id: parent.record_id }), 0);
  const deletedChild = await StudentModel.findOne({ record_id: 'PARENT-DELETE-CHILD' }).lean();
  const otherChild = await StudentModel.findOne({ record_id: 'PARENT-DELETE-OTHER-CHILD' }).lean();
  assert.equal(deletedChild?.parent_user_id, '');
  assert.equal(otherChild?.parent_user_id, otherParent.record_id);
  assert.equal(await AuditLogModel.countDocuments({
    action: 'Deleted Parent Account',
    target_id: parent.record_id,
  }), 1);
});


test('real MongoDB HTTP: inactive and deleted parent sessions are denied all notification operations', async () => {
  const scenarios = [
    { key: 'INACTIVE', status: 'inactive' as const },
    { key: 'DELETED', status: 'active' as const },
  ];

  for (const scenario of scenarios) {
    const expectedStatus = scenario.key === 'DELETED' ? 401 : 403;
    const parent = await UserModel.create({
      record_id: `PARENT-NOTIF-REVOKED-${scenario.key}`,
      email: `parent-notif-revoked-${scenario.key.toLowerCase()}@example.test`,
      password_hash: 'integration-only',
      name: `Revoked Notification ${scenario.key}`,
      role: 'parent',
      status: scenario.status,
      linked_id: '',
      linked_student_ids: [],
    });
    const staleToken = token(parent.record_id!, parent.email, 'parent', parent.name);
    await ParentModel.create({
      record_id: `prt_${parent.record_id}`,
      user_id: parent.record_id!,
      name: parent.name,
      father_name: parent.name,
      phone: '',
      email: parent.email,
      linked_students: [],
    });
    if (scenario.key === 'DELETED') {
      // Deliberately retain an orphan legacy profile to prove it cannot
      // resurrect access for a deleted account's still-valid JWT.
      await UserModel.deleteOne({ _id: parent._id, role: 'parent' });
    }

    const notification = await NotificationModel.create({
      notification_id: `NOTIF-PARENT-REVOKED-${scenario.key}`,
      user_id: parent.record_id,
      role: 'parent',
      title: 'Private parent notice',
      message: 'This notice must not be accessible after account revocation.',
      read: false,
    });
    const headers = { Authorization: 'Bearer ' + staleToken };

    const myStudents = await fetch(baseUrl + '/parents/my-students', { headers });
    assert.equal(myStudents.status, expectedStatus, `${scenario.key}: revoked account must not read linked students`);

    const profile = await fetch(baseUrl + '/parents/' + parent.record_id, { headers });
    assert.equal(profile.status, expectedStatus, `${scenario.key}: legacy profile must not restore access`);

    const updateProfile = await fetch(baseUrl + '/parents/' + parent.record_id, {
      method: 'PUT',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Unauthorized Profile Update' }),
    });
    assert.equal(updateProfile.status, expectedStatus, `${scenario.key}: revoked account must not update profile`);

    const list = await fetch(baseUrl + '/notifications', { headers });
    assert.equal(list.status, expectedStatus, `${scenario.key}: notification list must reject revoked account`);

    const unread = await fetch(baseUrl + '/notifications/unread-count', { headers });
    assert.equal(unread.status, expectedStatus, `${scenario.key}: unread count must reject revoked account`);

    const markOne = await fetch(baseUrl + '/notifications/' + notification._id.toString() + '/read', {
      method: 'PUT',
      headers,
    });
    assert.equal(markOne.status, expectedStatus, `${scenario.key}: marking one notification must reject revoked account`);

    const markAll = await fetch(baseUrl + '/notifications/mark-all-read', {
      method: 'PUT',
      headers,
    });
    assert.equal(markAll.status, expectedStatus, `${scenario.key}: mark-all-read must reject revoked account`);

    const persisted = await NotificationModel.findById(notification._id).lean();
    assert.equal(persisted?.read, false, `${scenario.key}: revoked account must not mutate notification state`);
  }
});


test('real MongoDB HTTP: transferred child disappears from former parent profile despite stale JWT and legacy links', async () => {
  const formerParent = await UserModel.create({
    record_id: 'PARENT-PROFILE-FORMER',
    email: 'parent-profile-former@example.test',
    password_hash: 'integration-only',
    name: 'Former Profile Guardian',
    role: 'parent',
    status: 'active',
    linked_id: 'PARENT-PROFILE-STUDENT',
    linked_student_ids: ['PARENT-PROFILE-STUDENT'],
  });
  const currentParent = await UserModel.create({
    record_id: 'PARENT-PROFILE-CURRENT',
    email: 'parent-profile-current@example.test',
    password_hash: 'integration-only',
    name: 'Current Profile Guardian',
    role: 'parent',
    status: 'active',
    linked_id: 'PARENT-PROFILE-STUDENT',
    linked_student_ids: ['PARENT-PROFILE-STUDENT'],
  });
  await StudentModel.create({
    record_id: 'PARENT-PROFILE-STUDENT',
    admission_no: 'PP-001',
    roll_no: 'PP-01',
    full_name: 'Transferred Profile Student',
    father_name: 'Current Profile Guardian',
    gender: 'Male',
    class_name: 'Class 5',
    section: 'A',
    academic_status: 'Active',
    parent_user_id: currentParent.record_id,
  });
  // Keep the former parent's legacy profile deliberately stale to ensure it
  // cannot restore a relationship after the live Student ownership changes.
  await ParentModel.create([
    {
      record_id: 'prt_PARENT-PROFILE-FORMER',
      user_id: formerParent.record_id!,
      name: formerParent.name,
      father_name: formerParent.name,
      phone: '',
      email: formerParent.email,
      linked_students: ['PARENT-PROFILE-STUDENT'],
    },
    {
      record_id: 'prt_PARENT-PROFILE-CURRENT',
      user_id: currentParent.record_id!,
      name: currentParent.name,
      father_name: currentParent.name,
      phone: '',
      email: currentParent.email,
      linked_students: ['PARENT-PROFILE-STUDENT'],
    },
  ]);

  const formerToken = token(
    formerParent.record_id!,
    formerParent.email,
    'parent',
    formerParent.name,
    ['PARENT-PROFILE-STUDENT']
  );
  const currentToken = token(
    currentParent.record_id!,
    currentParent.email,
    'parent',
    currentParent.name,
    ['PARENT-PROFILE-STUDENT']
  );
  const formerHeaders = { Authorization: 'Bearer ' + formerToken };
  const currentHeaders = { Authorization: 'Bearer ' + currentToken };

  const formerProfile = await fetch(baseUrl + '/parents/' + formerParent.record_id, { headers: formerHeaders });
  assert.equal(formerProfile.status, 200);
  const formerProfileBody: any = await formerProfile.json();
  assert.deepEqual(formerProfileBody.linked_students, []);

  const formerStudents = await fetch(baseUrl + '/parents/my-students', { headers: formerHeaders });
  assert.equal(formerStudents.status, 200);
  assert.deepEqual(await formerStudents.json(), []);

  const formerDirectory = await fetch(baseUrl + '/students', { headers: formerHeaders });
  assert.equal(formerDirectory.status, 200);
  assert.deepEqual(await formerDirectory.json(), []);

  const currentProfile = await fetch(baseUrl + '/parents/' + currentParent.record_id, { headers: currentHeaders });
  assert.equal(currentProfile.status, 200);
  const currentProfileBody: any = await currentProfile.json();
  assert.deepEqual(
    currentProfileBody.linked_students.map((student: any) => student.id),
    ['PARENT-PROFILE-STUDENT']
  );
});


test('real MongoDB HTTP: former parent cannot read transferred child fee summary or payment history', async () => {
  const formerParent = await UserModel.create({
    record_id: 'PARENT-FEE-FORMER',
    email: 'parent-fee-former@example.test',
    password_hash: 'integration-only',
    name: 'Former Fee Guardian',
    role: 'parent',
    status: 'active',
    linked_id: 'PARENT-FEE-STUDENT',
    linked_student_ids: ['PARENT-FEE-STUDENT'],
  });
  const currentParent = await UserModel.create({
    record_id: 'PARENT-FEE-CURRENT',
    email: 'parent-fee-current@example.test',
    password_hash: 'integration-only',
    name: 'Current Fee Guardian',
    role: 'parent',
    status: 'active',
    linked_id: 'PARENT-FEE-STUDENT',
    linked_student_ids: ['PARENT-FEE-STUDENT'],
  });
  await StudentModel.create({
    record_id: 'PARENT-FEE-STUDENT',
    admission_no: 'PF-001',
    roll_no: 'PF-01',
    full_name: 'Transferred Fee Student',
    father_name: currentParent.name,
    gender: 'Female',
    class_name: 'Class 7',
    section: 'A',
    academic_status: 'Active',
    parent_user_id: currentParent.record_id,
  });
  await ParentModel.create({
    record_id: 'prt_PARENT-FEE-FORMER',
    user_id: formerParent.record_id!,
    name: formerParent.name,
    father_name: formerParent.name,
    phone: '',
    email: formerParent.email,
    linked_students: ['PARENT-FEE-STUDENT'],
  });
  await FeeModel.create({
    voucher_id: 'VCH-PARENT-FEE-TRANSFER-001',
    student_id: 'PARENT-FEE-STUDENT',
    student_name: 'Transferred Fee Student',
    class_name: 'Class 7',
    fee_month: 'December',
    year: 2026,
    tuition_fee: 500,
    total_amount: 500,
    paid_amount: 200,
    pending_amount: 300,
    due_date: '2026-12-10',
    status: 'Partial',
    payment_history: [],
  });
  await FeePaymentModel.create({
    fee_id: 'VCH-PARENT-FEE-TRANSFER-001',
    student_id: 'PARENT-FEE-STUDENT',
    payment_reference: 'PAY-PARENT-FEE-TRANSFER-001',
    date: '2026-12-01',
    amount: 200,
    method: 'Bank Deposit',
    status: 'Paid',
    verification_status: 'Verified',
    parent_user_id: formerParent.record_id,
    parent_name: formerParent.name,
    student_name: 'Transferred Fee Student',
    class_name: 'Class 7',
  });

  const formerHeaders = {
    Authorization: 'Bearer ' + token(
      formerParent.record_id!,
      formerParent.email,
      'parent',
      formerParent.name,
      ['PARENT-FEE-STUDENT']
    ),
  };
  const currentHeaders = {
    Authorization: 'Bearer ' + token(
      currentParent.record_id!,
      currentParent.email,
      'parent',
      currentParent.name,
      ['PARENT-FEE-STUDENT']
    ),
  };

  const formerSummaryResponse = await fetch(baseUrl + '/parent/fees/summary', { headers: formerHeaders });
  assert.equal(formerSummaryResponse.status, 200);
  const formerSummary: any = await formerSummaryResponse.json();
  assert.equal(formerSummary.total_outstanding, 0);
  assert.equal(formerSummary.pending_vouchers_count, 0);

  const formerHistoryResponse = await fetch(baseUrl + '/parent/payments/history', { headers: formerHeaders });
  assert.equal(formerHistoryResponse.status, 200);
  assert.deepEqual(await formerHistoryResponse.json(), []);

  const currentSummaryResponse = await fetch(baseUrl + '/parent/fees/summary', { headers: currentHeaders });
  assert.equal(currentSummaryResponse.status, 200);
  const currentSummary: any = await currentSummaryResponse.json();
  assert.equal(currentSummary.total_outstanding, 300);
  assert.equal(currentSummary.pending_vouchers_count, 1);

  const currentHistoryResponse = await fetch(baseUrl + '/parent/payments/history', { headers: currentHeaders });
  assert.equal(currentHistoryResponse.status, 200);
  const currentHistory: any = await currentHistoryResponse.json();
  assert.equal(currentHistory.length, 1);
  assert.equal(currentHistory[0].student_id, 'PARENT-FEE-STUDENT');
  assert.equal(currentHistory[0].payment_reference, 'PAY-PARENT-FEE-TRANSFER-001');
});
