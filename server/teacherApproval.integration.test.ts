import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import { router } from './routes.ts';
import { generateToken } from './auth.ts';
import { UserModel } from './models/User.ts';
import { TeacherModel } from './models/Teacher.ts';
import { TeacherAssignmentModel } from './models/TeacherAssignment.ts';
import { AuditLogModel } from './models/AuditLog.ts';
import { NotificationModel } from './models/Notification.ts';
import { RevokedTokenModel } from './models/RevokedToken.ts';

const BASE_TEST_DATABASE_NAME = 'school_management_integration_test';
const TEST_DATABASE_NAME = `school_mgmt_it_teacher_approval_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: any;
let baseUrl = '';
let adminToken = '';

async function request(path: string, body: unknown) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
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

async function createPendingTeacher(suffix: string) {
  const teacherId = `TEACHER-APPROVAL-${suffix}`;
  const email = `teacher-${suffix.toLowerCase()}@example.test`;
  const user = await UserModel.create({
    record_id: `USER-APPROVAL-${suffix}`,
    email,
    password_hash: 'integration-only-hash',
    name: `Approval Teacher ${suffix}`,
    role: 'teacher',
    status: 'pending',
    linked_id: teacherId,
  });
  const teacher = await TeacherModel.create({
    record_id: teacherId,
    user_id: user.record_id,
    name: user.name,
    qualification: 'BS Education',
    subject: 'Mathematics',
    specialization: 'Mathematics',
    classes: [],
    contact_no: '',
    email,
    joining_date: '2026-12-01',
    experience: '2 years',
    status: 'Pending',
    bio: '',
  });
  return { user, teacher };
}

before(async () => {
  if (!mongoUri) throw new Error('MONGODB_TEST_URI is required for the teacher approval integration suite.');
  const parsed = new URL(mongoUri);
  const databaseName = parsed.pathname.replace(/^\//, '');
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || databaseName !== BASE_TEST_DATABASE_NAME) {
    throw new Error(`Teacher approval integration tests may only use localhost database "${BASE_TEST_DATABASE_NAME}". Refusing any other database.`);
  }
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    throw new Error('A dedicated 32+ character test JWT_SECRET is required.');
  }

  parsed.pathname = '/' + TEST_DATABASE_NAME;
  await mongoose.connect(parsed.toString());
  const hello = await mongoose.connection.db!.admin().command({ hello: 1 });
  if (!hello?.setName && hello?.msg !== 'isdbgrid') {
    throw new Error('Teacher approval integration tests require a transaction-capable MongoDB replica set or sharded cluster.');
  }
  await mongoose.connection.db!.dropDatabase();
  await Promise.all([
    UserModel.init(),
    TeacherModel.init(),
    TeacherAssignmentModel.init(),
    AuditLogModel.init(),
    NotificationModel.init(),
    RevokedTokenModel.init(),
  ]);

  const admin = await UserModel.create({
    record_id: 'ADMIN-TEACHER-APPROVAL-TEST',
    email: 'teacher-approval-admin@example.test',
    password_hash: 'integration-only-hash',
    name: 'Teacher Approval Test Admin',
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

test('real MongoDB: approval commits account, profile, assignments, audit, and post-commit notification', async () => {
  const { user, teacher } = await createPendingTeacher('SUCCESS');
  const result = await request(`/admin/teacher-requests/${user.record_id}/approve`, {
    classes: ['Class 7'],
    subject: 'Mathematics',
    assignments: [{ class_name: 'Class 7', section: 'A', subject: 'Mathematics' }],
  });
  assert.equal(result.status, 200, JSON.stringify(result.body));

  const savedUser = await UserModel.findById(user._id).lean();
  const savedTeacher = await TeacherModel.findById(teacher._id).lean();
  assert.equal(savedUser?.status, 'active');
  assert.equal(savedTeacher?.status, 'Active');
  assert.deepEqual(savedTeacher?.classes, ['Class 7']);
  assert.equal(await TeacherAssignmentModel.countDocuments({ teacher_id: teacher.record_id, class_name: 'Class 7', section: 'A', subject: 'Mathematics' }), 1);
  assert.equal(await AuditLogModel.countDocuments({ action: 'Approved Teacher Application', target_id: teacher.record_id }), 1);
  assert.equal(await NotificationModel.countDocuments({ user_id: user.record_id, title: 'Teacher Account Approved' }), 1);
});

test('real MongoDB: approval audit failure rolls back user, teacher, assignments, and notification', async () => {
  const { user, teacher } = await createPendingTeacher('APPROVAL-ROLLBACK');
  const originalCreate = AuditLogModel.create.bind(AuditLogModel);
  try {
    (AuditLogModel as any).create = async () => { throw new Error('simulated approval audit failure'); };
    const result = await request(`/admin/teacher-requests/${user.record_id}/approve`, {
      classes: ['Class 8'],
      subject: 'Physics',
      assignments: [{ class_name: 'Class 8', section: 'B', subject: 'Physics' }],
    });
    assert.equal(result.status, 500);
  } finally {
    (AuditLogModel as any).create = originalCreate;
  }

  const savedUser = await UserModel.findById(user._id).lean();
  const savedTeacher = await TeacherModel.findById(teacher._id).lean();
  assert.equal(savedUser?.status, 'pending');
  assert.equal(savedTeacher?.status, 'Pending');
  assert.deepEqual(savedTeacher?.classes, []);
  assert.equal(await TeacherAssignmentModel.countDocuments({ teacher_id: teacher.record_id }), 0);
  assert.equal(await AuditLogModel.countDocuments({ target_id: teacher.record_id, action: 'Approved Teacher Application' }), 0);
  assert.equal(await NotificationModel.countDocuments({ user_id: user.record_id, title: 'Teacher Account Approved' }), 0);
});

test('real MongoDB: rejection audit failure rolls back user and teacher status', async () => {
  const { user, teacher } = await createPendingTeacher('REJECTION-ROLLBACK');
  const originalCreate = AuditLogModel.create.bind(AuditLogModel);
  try {
    (AuditLogModel as any).create = async () => { throw new Error('simulated rejection audit failure'); };
    const result = await request(`/admin/teacher-requests/${user.record_id}/reject`, { reason: 'Integration rollback test' });
    assert.equal(result.status, 500);
  } finally {
    (AuditLogModel as any).create = originalCreate;
  }

  const savedUser = await UserModel.findById(user._id).lean();
  const savedTeacher = await TeacherModel.findById(teacher._id).lean();
  assert.equal(savedUser?.status, 'pending');
  assert.equal(savedTeacher?.status, 'Pending');
  assert.equal(await AuditLogModel.countDocuments({ target_id: user.record_id, action: 'Rejected Teacher Application' }), 0);
});

test('real MongoDB: concurrent admins can approve a pending teacher only once', async () => {
  const { user, teacher } = await createPendingTeacher('CONCURRENT');
  const path = `/admin/teacher-requests/${user.record_id}/approve`;
  const payload = {
    classes: ['Class 9'],
    subject: 'Computer Science',
    assignments: [{ class_name: 'Class 9', section: 'C', subject: 'Computer Science' }],
  };
  const responses = await Promise.all([request(path, payload), request(path, payload)]);
  assert.deepEqual(responses.map(response => response.status).sort((a, b) => a - b), [200, 409]);

  const savedUser = await UserModel.findById(user._id).lean();
  const savedTeacher = await TeacherModel.findById(teacher._id).lean();
  assert.equal(savedUser?.status, 'active');
  assert.equal(savedTeacher?.status, 'Active');
  assert.equal(await TeacherAssignmentModel.countDocuments({ teacher_id: teacher.record_id }), 1);
  assert.equal(await AuditLogModel.countDocuments({ target_id: teacher.record_id, action: 'Approved Teacher Application' }), 1);
  assert.equal(await NotificationModel.countDocuments({ user_id: user.record_id, title: 'Teacher Account Approved' }), 1);
});

test('real MongoDB: rejection commits user and teacher state with one audit event', async () => {
  const { user, teacher } = await createPendingTeacher('REJECTION-SUCCESS');
  const result = await request(`/admin/teacher-requests/${user.record_id}/reject`, { reason: 'Not eligible' });
  assert.equal(result.status, 200, JSON.stringify(result.body));

  const savedUser = await UserModel.findById(user._id).lean();
  const savedTeacher = await TeacherModel.findById(teacher._id).lean();
  assert.equal(savedUser?.status, 'inactive');
  assert.equal(savedTeacher?.status, 'Resigned');
  assert.equal(await AuditLogModel.countDocuments({ action: 'Rejected Teacher Application', target_id: teacher.record_id }), 1);
});
