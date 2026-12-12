import test, { before, after } from 'node:test';
import type { Server } from 'node:http';

function objectProperty(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`Expected an object while reading ${key}.`);
  }
  return Reflect.get(value, key);
}

function arrayProperty(value: unknown, key: string): unknown[] {
  const result = objectProperty(value, key);
  if (!Array.isArray(result)) throw new Error(`Expected an array at ${key}.`);
  return result;
}

function stringProperty(value: unknown, key: string): string {
  const result = objectProperty(value, key);
  if (typeof result !== 'string') throw new Error(`Expected a string at ${key}.`);
  return result;
}

function booleanProperty(value: unknown, key: string): boolean {
  const result = objectProperty(value, key);
  if (typeof result !== 'boolean') throw new Error(`Expected a boolean at ${key}.`);
  return result;
}

import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import { router } from './routes.ts';
import { generateToken } from './auth.ts';
import { UserModel } from './models/User.ts';
import { ParentModel } from './models/Parent.ts';
import { StudentModel } from './models/Student.ts';
import { HomeworkModel } from './models/Homework.ts';

const TEST_DATABASE_NAME = `school_mgmt_hw_access_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: Server | null = null;
let baseUrl = '';

function token(user: { id: string; email: string; role: 'student' | 'parent' | 'teacher' | 'super_admin'; name: string; linked_id?: string; linked_student_ids?: string[] }) {
  return generateToken({ ...user, linked_student_ids: user.linked_student_ids || [] });
}

async function request(path: string, auth?: string) {
  const response = await fetch(baseUrl + path, {
    headers: auth ? { Authorization: 'Bearer ' + auth } : {},
  });
  const raw = await response.text();
  let body: unknown = null;
  try { body = raw ? JSON.parse(raw) as unknown : null; } catch { body = raw; }
  return {
    status: response.status,
    body,
    cacheControl: response.headers.get('cache-control') || '',
  };
}

before(async () => {
  if (!mongoUri) throw new Error('MONGODB_TEST_URI is required for the real MongoDB integration suite.');
  const parsed = new URL(mongoUri);
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || parsed.pathname.replace(/^\//, '') !== 'school_management_integration_test') {
    throw new Error('Homework access tests may only use localhost and the isolated integration-test database.');
  }
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    throw new Error('A dedicated 32+ character test JWT_SECRET must be provided by CI.');
  }

  parsed.pathname = `/${TEST_DATABASE_NAME}`;
  await mongoose.connect(parsed.toString());
  await Promise.all([UserModel.init(), ParentModel.init(), StudentModel.init(), HomeworkModel.init()]);

  const app = express();
  app.use(express.json());
  app.use(router);
  const listeningServer = app.listen(0, '127.0.0.1');
  server = listeningServer;
  await new Promise<void>((resolve, reject) => {
    listeningServer.once('listening', resolve);
    listeningServer.once('error', reject);
  });
  const address = listeningServer.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not expose a TCP address.');
  baseUrl = 'http://127.0.0.1:' + address.port;
});

after(async () => {
  const activeServer = server;
  if (activeServer) await new Promise<void>((resolve, reject) => activeServer.close((error: Error | undefined) => error ? reject(error) : resolve()));
  if (mongoose.connection.readyState === 1) {
    await mongoose.disconnect();
  }
});

test('real MongoDB: homework feed requires auth and is scoped to current student and linked children', async () => {
  const parent = await UserModel.create({
    record_id: 'HW-PARENT-1', email: 'hw-parent@example.test', password_hash: 'integration-only',
    name: 'Homework Parent', role: 'parent', status: 'active',
    linked_id: 'HW-STUDENT-A', linked_student_ids: ['HW-STUDENT-A', 'HW-STUDENT-B'],
  });
  const studentUser = await UserModel.create({
    record_id: 'HW-STUDENT-USER', email: 'hw-student@example.test', password_hash: 'integration-only',
    name: 'Homework Student', role: 'student', status: 'active', linked_id: 'HW-STUDENT-C',
  });
  const teacher = await UserModel.create({
    record_id: 'HW-TEACHER', email: 'hw-teacher@example.test', password_hash: 'integration-only',
    name: 'Homework Teacher', role: 'teacher', status: 'active',
  });
  const admin = await UserModel.create({
    record_id: 'HW-ADMIN', email: 'hw-admin@example.test', password_hash: 'integration-only',
    name: 'Homework Admin', role: 'super_admin', status: 'active',
  });

  const legacyStudentUser = await UserModel.create({
    record_id: 'HW-LEGACY-USER', email: 'hw-legacy@example.test', password_hash: 'integration-only',
    name: 'Legacy Homework Student', role: 'student', status: 'active', linked_id: 'HW-LEGACY-A',
  });

  await ParentModel.create({
    record_id: 'HW-PARENT-PROFILE', user_id: parent.record_id, name: parent.name,
    phone: '', email: parent.email, linked_students: ['HW-STUDENT-A', 'HW-STUDENT-B'],
  });
  await StudentModel.create([
    {
      record_id: 'HW-STUDENT-A', admission_no: 'HW-ADM-A', roll_no: '01',
      full_name: 'Homework Student A', father_name: parent.name, gender: 'Male',
      class_name: 'Class 5', section: 'A', parent_user_id: parent.record_id,
      user_id: studentUser.record_id, academic_status: 'Active',
    },
    {
      record_id: 'HW-STUDENT-B', admission_no: 'HW-ADM-B', roll_no: '02',
      full_name: 'Homework Student B', father_name: parent.name, gender: 'Female',
      class_name: 'Class 6', section: 'B', parent_user_id: parent.record_id,
      academic_status: 'Active',
    },
    {
      record_id: 'HW-STUDENT-C', admission_no: 'HW-ADM-C', roll_no: '03',
      full_name: 'Unlinked Student C', father_name: 'Other Guardian', gender: 'Male',
      class_name: 'Class 7', section: 'C', parent_user_id: '', user_id: 'HW-OTHER-USER',
      academic_status: 'Active',
    },
    {
      record_id: 'HW-LEGACY-A', admission_no: 'HW-ADM-LEGACY-A', roll_no: '04',
      full_name: 'Legacy Linked Student A', father_name: 'Legacy Guardian', gender: 'Male',
      class_name: 'Class 8', section: 'A', parent_user_id: '', academic_status: 'Active',
    },
    {
      record_id: 'HW-LEGACY-B', admission_no: 'HW-ADM-LEGACY-B', roll_no: '05',
      full_name: 'Stale JWT Student B', father_name: 'Legacy Guardian', gender: 'Female',
      class_name: 'Class 9', section: 'B', parent_user_id: '', academic_status: 'Active',
    },
  ]);
  await HomeworkModel.create([
    { homework_id: 'HW-ASSIGN-A', title: 'Class 5 A work', description: 'A', class_name: 'Class 5', section: 'A', subject: 'Math', teacher_id: 'T1', due_date: '2026-12-01' },
    { homework_id: 'HW-ASSIGN-A2', title: 'Class 5 B work', description: 'A2', class_name: 'Class 5', section: 'B', subject: 'Math', teacher_id: 'T1', due_date: '2026-12-01' },
    { homework_id: 'HW-ASSIGN-B', title: 'Class 6 B work', description: 'B', class_name: 'Class 6', section: 'B', subject: 'Science', teacher_id: 'T2', due_date: '2026-12-02' },
    { homework_id: 'HW-ASSIGN-C', title: 'Class 7 C work', description: 'C', class_name: 'Class 7', section: 'C', subject: 'English', teacher_id: 'T3', due_date: '2026-12-03' },
    { homework_id: 'HW-LEGACY-A-WORK', title: 'Live linked legacy work', description: 'Live link', class_name: 'Class 8', section: 'A', subject: 'Science', teacher_id: 'T4', due_date: '2026-12-04' },
    { homework_id: 'HW-LEGACY-B-WORK', title: 'Stale token legacy work', description: 'Stale link', class_name: 'Class 9', section: 'B', subject: 'Science', teacher_id: 'T5', due_date: '2026-12-05' },
  ]);

  const studentToken = token({
    id: studentUser.record_id!, email: studentUser.email, role: 'student',
    name: studentUser.name, linked_id: 'HW-STUDENT-C',
  });
  const parentToken = token({
    id: parent.record_id!, email: parent.email, role: 'parent', name: parent.name,
    linked_id: 'HW-STUDENT-A', linked_student_ids: ['HW-STUDENT-A', 'HW-STUDENT-B'],
  });
  const teacherToken = token({
    id: teacher.record_id!, email: teacher.email, role: 'teacher', name: teacher.name,
  });
  const adminToken = token({
    id: admin.record_id!, email: admin.email, role: 'super_admin', name: admin.name,
  });

  const anonymous = await request('/homework?class_name=Class%207&section=C');
  assert.equal(anonymous.status, 401);

  const teacherDenied = await request('/homework', teacherToken);
  assert.equal(teacherDenied.status, 403);
  const adminDenied = await request('/homework', adminToken);
  assert.equal(adminDenied.status, 403);

  const studentFeed = await request('/homework?class_name=Class%207&section=C', studentToken);
  assert.equal(studentFeed.status, 200, JSON.stringify(studentFeed.body));
  assert.match(studentFeed.cacheControl, /no-store/i);
  assert.deepEqual(arrayProperty(studentFeed.body, 'homework').map(item => stringProperty(item, 'homework_id')), ['HW-ASSIGN-A']);

  // Legacy profiles without user_id must follow the live account link, not a stale JWT linked_id.
  const legacyStudentToken = token({
    id: legacyStudentUser.record_id!, email: legacyStudentUser.email, role: 'student',
    name: legacyStudentUser.name, linked_id: 'HW-LEGACY-B',
  });
  const legacyStudentFeed = await request('/homework?class_name=Class%209&section=B', legacyStudentToken);
  assert.equal(legacyStudentFeed.status, 200, JSON.stringify(legacyStudentFeed.body));
  assert.deepEqual(
    arrayProperty(legacyStudentFeed.body, 'homework').map(item => stringProperty(item, 'homework_id')),
    ['HW-LEGACY-A-WORK'],
  );

  const parentFeed = await request('/homework?class_name=Class%207&section=C', parentToken);
  assert.equal(parentFeed.status, 200, JSON.stringify(parentFeed.body));
  assert.match(parentFeed.cacheControl, /no-store/i);
  assert.deepEqual(
    new Set(arrayProperty(parentFeed.body, 'homework').map(item => stringProperty(item, 'homework_id'))),
    new Set(['HW-ASSIGN-A', 'HW-ASSIGN-B']),
  );
  assert.equal(arrayProperty(parentFeed.body, 'homework').some(item => stringProperty(item, 'homework_id') === 'HW-ASSIGN-C'), false);

  // Remove child B from the live account records. The pre-existing JWT must not preserve stale access.
  await UserModel.updateOne(
    { record_id: parent.record_id },
    { $set: { linked_id: 'HW-STUDENT-A', linked_student_ids: ['HW-STUDENT-A'] } },
  );
  await ParentModel.updateOne(
    { user_id: parent.record_id },
    { $set: { linked_students: ['HW-STUDENT-A'] } },
  );
  await StudentModel.updateOne(
    { record_id: 'HW-STUDENT-B', parent_user_id: parent.record_id },
    { $set: { parent_user_id: '' } },
  );

  const parentFeedAfterUnlink = await request('/homework', parentToken);
  assert.equal(parentFeedAfterUnlink.status, 200, JSON.stringify(parentFeedAfterUnlink.body));
  assert.deepEqual(arrayProperty(parentFeedAfterUnlink.body, 'homework').map(item => stringProperty(item, 'homework_id')), ['HW-ASSIGN-A']);
});
