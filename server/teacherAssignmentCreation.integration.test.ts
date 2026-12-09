import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import { router } from './routes.ts';
import { generateToken } from './auth.ts';
import { UserModel } from './models/User.ts';
import { TeacherModel } from './models/Teacher.ts';
import { TeacherAssignmentModel } from './models/TeacherAssignment.ts';
import { ClassModel } from './models/Class.ts';
import { AuditLogModel } from './models/AuditLog.ts';
import { SchoolSettingsModel } from './models/SchoolSettings.ts';

const BASE_TEST_DATABASE_NAME = 'school_management_integration_test';
const TEST_DATABASE_NAME = `school_mgmt_it_teacher_assignment_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: any;
let baseUrl = '';
let adminToken = '';

async function request(body: unknown, method = 'POST', path = '/admin/teacher-assignments') {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${adminToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  const raw = await response.text();
  let parsed: any = null;
  try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = raw; }
  return { status: response.status, body: parsed };
}

async function createActiveTeacher(suffix: string) {
  return TeacherModel.create({
    record_id: `TEACHER-ASSIGNMENT-${suffix}`,
    name: `Assignment Teacher ${suffix}`,
    qualification: 'BS Education',
    subject: 'Mathematics',
    specialization: 'Mathematics',
    classes: [],
    contact_no: '',
    email: `assignment-teacher-${suffix.toLowerCase()}@example.test`,
    joining_date: '2026-12-01',
    experience: '2 years',
    status: 'Active',
    bio: '',
  });
}

function payload(teacherId: string) {
  return {
    teacher_id: teacherId,
    class_name: 'Class 7',
    section: 'A',
    subject: 'Mathematics',
    academic_session: '2026-2027',
  };
}

before(async () => {
  if (!mongoUri) throw new Error('MONGODB_TEST_URI is required for the teacher assignment integration suite.');
  const parsed = new URL(mongoUri);
  const databaseName = parsed.pathname.replace(/^\//, '');
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || databaseName !== BASE_TEST_DATABASE_NAME) {
    throw new Error(`Teacher assignment integration tests may only use localhost database "${BASE_TEST_DATABASE_NAME}". Refusing any other database.`);
  }
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    throw new Error('A dedicated 32+ character test JWT_SECRET is required.');
  }

  parsed.pathname = '/' + TEST_DATABASE_NAME;
  await mongoose.connect(parsed.toString());
  const hello = await mongoose.connection.db!.admin().command({ hello: 1 });
  if (!hello?.setName && hello?.msg !== 'isdbgrid') {
    throw new Error('Teacher assignment integration tests require a transaction-capable MongoDB replica set or sharded cluster.');
  }
  await mongoose.connection.db!.dropDatabase();
  await Promise.all([
    UserModel.init(),
    TeacherModel.init(),
    TeacherAssignmentModel.init(),
    ClassModel.init(),
    AuditLogModel.init(),
  ]);

  await ClassModel.create({
    record_id: 'CLASS-TEACHER-ASSIGNMENT-TEST',
    name: 'Class 7',
    grade_level: '7',
  });
  const admin = await UserModel.create({
    record_id: 'ADMIN-TEACHER-ASSIGNMENT-TEST',
    email: 'teacher-assignment-admin@example.test',
    password_hash: 'integration-only-hash',
    name: 'Teacher Assignment Test Admin',
    role: 'super_admin',
    status: 'active',
  });
  adminToken = generateToken({
    id: admin.record_id!,
    email: admin.email,
    role: 'super_admin',
    name: admin.name,
  });

  const app = express();
  app.use(express.json());
  app.use(router);
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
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

test('real MongoDB: assignment, teacher class projection, and audit commit together', async () => {
  const teacher = await createActiveTeacher('SUCCESS');
  const result = await request(payload(teacher.record_id!));
  assert.equal(result.status, 201, JSON.stringify(result.body));

  const savedTeacher = await TeacherModel.findById(teacher._id).lean();
  assert.deepEqual(savedTeacher?.classes, ['Class 7']);
  assert.equal(await TeacherAssignmentModel.countDocuments({ teacher_id: teacher.record_id, academic_session: '2026-2027' }), 1);
  assert.equal(await AuditLogModel.countDocuments({ action: 'Created Teacher Assignment', target_type: 'TeacherAssignment', target_id: result.body.id }), 1);
});

test('real MongoDB: audit failure rolls back assignment, teacher projection, and previous class-teacher demotion', async () => {
  const previousTeacher = await createActiveTeacher('ROLLBACK-PREVIOUS');
  const teacher = await createActiveTeacher('ROLLBACK');
  const previous = await request({ ...payload(previousTeacher.record_id!), is_class_teacher: true });
  assert.equal(previous.status, 201, JSON.stringify(previous.body));

  const originalCreate = AuditLogModel.create.bind(AuditLogModel);
  try {
    (AuditLogModel as any).create = async () => { throw new Error('simulated teacher assignment audit failure'); };
    const result = await request({ ...payload(teacher.record_id!), is_class_teacher: true });
    assert.equal(result.status, 500, JSON.stringify(result.body));
  } finally {
    (AuditLogModel as any).create = originalCreate;
  }

  const savedTeacher = await TeacherModel.findById(teacher._id).lean();
  assert.deepEqual(savedTeacher?.classes, []);
  assert.equal(await TeacherAssignmentModel.countDocuments({ teacher_id: teacher.record_id }), 0);
  assert.equal(await TeacherAssignmentModel.countDocuments({ teacher_id: previousTeacher.record_id, is_class_teacher: true }), 1);
  assert.equal(await AuditLogModel.countDocuments({ action: 'Created Teacher Assignment', details: /Assignment Teacher ROLLBACK/ }), 0);
});

test('real MongoDB: duplicate assignment detection remains case-insensitive', async () => {
  const teacher = await createActiveTeacher('CASE');
  const first = await request(payload(teacher.record_id!));
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const caseVariant = await request({
    ...payload(teacher.record_id!),
    section: 'a',
    subject: 'mathematics',
  });
  assert.equal(caseVariant.status, 409, JSON.stringify(caseVariant.body));
  assert.equal(await TeacherAssignmentModel.countDocuments({ teacher_id: teacher.record_id }), 1);
});

test('real MongoDB: omitted assignment session uses the configured school academic year', async () => {
  await SchoolSettingsModel.findOneAndUpdate(
    { singleton_key: 'default' },
    { $set: { current_academic_year: '2027-2028' } },
    { upsert: true, new: true }
  );
  const teacher = await createActiveTeacher('CURRENT-YEAR');
  const body = payload(teacher.record_id!);
  delete body.academic_session;
  const result = await request(body);
  assert.equal(result.status, 201, JSON.stringify(result.body));
  assert.equal(result.body.academic_session, '2027-2028');
});

test('real MongoDB: promoting a class teacher replaces the previous teacher only for the same class, section, and year', async () => {
  await SchoolSettingsModel.findOneAndUpdate(
    { singleton_key: 'default' },
    { $set: { current_academic_year: '2027-2028' } },
    { upsert: true, new: true }
  );
  const firstTeacher = await createActiveTeacher('HOMEROOM-ONE');
  const secondTeacher = await createActiveTeacher('HOMEROOM-TWO');

  const first = await request({ ...payload(firstTeacher.record_id!), is_class_teacher: true, academic_session: '2027-2028' });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const second = await request({ ...payload(secondTeacher.record_id!), is_class_teacher: true, academic_session: '2027-2028' });
  assert.equal(second.status, 201, JSON.stringify(second.body));

  assert.equal(await TeacherAssignmentModel.countDocuments({
    class_name: 'Class 7', section: 'A', academic_session: '2027-2028', is_class_teacher: true,
  }), 1);
  assert.equal(await TeacherAssignmentModel.countDocuments({ teacher_id: firstTeacher.record_id, is_class_teacher: true }), 0);
  assert.equal(await TeacherAssignmentModel.countDocuments({ teacher_id: secondTeacher.record_id, is_class_teacher: true }), 1);
});

test('real MongoDB: updating an assignment to class teacher is atomic and replaces the previous class teacher', async () => {
  const firstTeacher = await createActiveTeacher('UPDATE-ONE');
  const secondTeacher = await createActiveTeacher('UPDATE-TWO');
  const first = await request({ ...payload(firstTeacher.record_id!), is_class_teacher: true });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const second = await request(payload(secondTeacher.record_id!));
  assert.equal(second.status, 201, JSON.stringify(second.body));

  const promoted = await request(
    { is_class_teacher: true },
    'PUT',
    `/admin/teacher-assignments/${second.body.id}`
  );
  assert.equal(promoted.status, 200, JSON.stringify(promoted.body));
  assert.equal(await TeacherAssignmentModel.countDocuments({
    class_name: 'Class 7', section: 'A', academic_session: '2026-2027', is_class_teacher: true,
  }), 1);
  assert.equal(await TeacherAssignmentModel.countDocuments({ teacher_id: firstTeacher.record_id, is_class_teacher: true }), 0);
  assert.equal(await TeacherAssignmentModel.countDocuments({ teacher_id: secondTeacher.record_id, is_class_teacher: true }), 1);
});

test('real MongoDB: assignment deletion commits with exactly one audit event', async () => {
  const teacher = await createActiveTeacher('DELETE-SUCCESS');
  const created = await request(payload(teacher.record_id!));
  assert.equal(created.status, 201, JSON.stringify(created.body));

  const removed = await request(undefined, 'DELETE', `/admin/teacher-assignments/${created.body.id}`);
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.equal(await TeacherAssignmentModel.countDocuments({ record_id: created.body.id }), 0);
  assert.equal(await AuditLogModel.countDocuments({
    action: 'Deleted Teacher Assignment', target_type: 'TeacherAssignment', target_id: created.body.id,
  }), 1);
});

test('real MongoDB: deleting the final class assignment removes its stale teacher class projection', async () => {
  const teacher = await createActiveTeacher('DELETE-CLASS-CLEANUP');
  const created = await request(payload(teacher.record_id!));
  assert.equal(created.status, 201, JSON.stringify(created.body));

  const before = await TeacherModel.findById(teacher._id).lean();
  assert.deepEqual(before?.classes, ['Class 7']);

  const removed = await request(undefined, 'DELETE', `/admin/teacher-assignments/${created.body.id}`);
  assert.equal(removed.status, 200, JSON.stringify(removed.body));

  const afterDelete = await TeacherModel.findById(teacher._id).lean();
  assert.deepEqual(afterDelete?.classes, []);
});

test('real MongoDB: deleting one assignment keeps the class projection while another section remains assigned', async () => {
  const teacher = await createActiveTeacher('DELETE-CLASS-RETAIN');
  const first = await request(payload(teacher.record_id!));
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const second = await request({ ...payload(teacher.record_id!), section: 'B' });
  assert.equal(second.status, 201, JSON.stringify(second.body));

  const removed = await request(undefined, 'DELETE', `/admin/teacher-assignments/${first.body.id}`);
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  const savedTeacher = await TeacherModel.findById(teacher._id).lean();
  assert.deepEqual(savedTeacher?.classes, ['Class 7']);
});

test('real MongoDB: assignment audit failure rolls back the deletion', async () => {
  const teacher = await createActiveTeacher('DELETE-ROLLBACK');
  const created = await request(payload(teacher.record_id!));
  assert.equal(created.status, 201, JSON.stringify(created.body));

  const originalCreate = AuditLogModel.create.bind(AuditLogModel);
  try {
    (AuditLogModel as any).create = async () => { throw new Error('simulated delete audit failure'); };
    const removed = await request(undefined, 'DELETE', `/admin/teacher-assignments/${created.body.id}`);
    assert.equal(removed.status, 500, JSON.stringify(removed.body));
  } finally {
    (AuditLogModel as any).create = originalCreate;
  }

  assert.equal(await TeacherAssignmentModel.countDocuments({ record_id: created.body.id }), 1);
  const savedTeacher = await TeacherModel.findOne({ record_id: teacher.record_id }).lean();
  assert.deepEqual(savedTeacher?.classes, ['Class 7']);
  assert.equal(await AuditLogModel.countDocuments({
    action: 'Deleted Teacher Assignment', target_type: 'TeacherAssignment', target_id: created.body.id,
  }), 0);
});

test('real MongoDB: concurrent deletion requests produce one deletion and one not-found response', async () => {
  const teacher = await createActiveTeacher('DELETE-RACE');
  const created = await request(payload(teacher.record_id!));
  assert.equal(created.status, 201, JSON.stringify(created.body));

  const results = await Promise.all([
    request(undefined, 'DELETE', `/admin/teacher-assignments/${created.body.id}`),
    request(undefined, 'DELETE', `/admin/teacher-assignments/${created.body.id}`),
  ]);
  assert.deepEqual(results.map(result => result.status).sort((a, b) => a - b), [200, 404]);
  assert.equal(await TeacherAssignmentModel.countDocuments({ record_id: created.body.id }), 0);
  assert.equal(await AuditLogModel.countDocuments({
    action: 'Deleted Teacher Assignment', target_type: 'TeacherAssignment', target_id: created.body.id,
  }), 1);
});

test('real MongoDB: concurrent class-teacher promotions serialize to one current class teacher', async () => {
  const firstTeacher = await createActiveTeacher('HOMEROOM-RACE-ONE');
  const secondTeacher = await createActiveTeacher('HOMEROOM-RACE-TWO');
  const responses = await Promise.all([
    request({ ...payload(firstTeacher.record_id!), is_class_teacher: true }),
    request({ ...payload(secondTeacher.record_id!), is_class_teacher: true }),
  ]);
  assert.deepEqual(responses.map(response => response.status).sort((a, b) => a - b), [201, 201]);
  assert.equal(await TeacherAssignmentModel.countDocuments({
    class_name: 'Class 7', section: 'A', academic_session: '2026-2027', is_class_teacher: true,
  }), 1);
});

test('real MongoDB: concurrent duplicate assignment requests create one record and one audit', async () => {
  const teacher = await createActiveTeacher('CONCURRENT');
  const body = payload(teacher.record_id!);
  const responses = await Promise.all([request(body), request(body)]);
  assert.deepEqual(responses.map(response => response.status).sort((a, b) => a - b), [201, 409]);
  assert.equal(await TeacherAssignmentModel.countDocuments({ teacher_id: teacher.record_id, class_name: 'Class 7', section: 'A', subject: 'Mathematics', academic_session: '2026-2027' }), 1);
  assert.equal(await AuditLogModel.countDocuments({ action: 'Created Teacher Assignment', target_type: 'TeacherAssignment', details: /Assignment Teacher CONCURRENT/ }), 1);
});
