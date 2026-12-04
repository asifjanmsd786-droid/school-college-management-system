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
import { TeacherModel } from './models/Teacher.ts';
import { NotificationModel } from './models/Notification.ts';
import { EnrollmentModel } from './models/Enrollment.ts';

const BASE_TEST_DATABASE_NAME = 'school_management_integration_test';
const TEST_DATABASE_NAME = `school_mgmt_it_parent_registration_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: any;
let baseUrl = '';

async function registerParent(body: Record<string, unknown>) {
  const response = await fetch(`${baseUrl}/auth/register-parent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const raw = await response.text();
  let result: any = null;
  try { result = raw ? JSON.parse(raw) : null; } catch { result = raw; }
  return { status: response.status, body: result };
}

function registration(email: string, admissionNo?: string) {
  return {
    full_name: 'Integration Parent',
    email,
    password: 'parent-test-password',
    confirm_password: 'parent-test-password',
    ...(admissionNo ? { child_admission_no: admissionNo, child_dob: '2012-05-12' } : {}),
  };
}

before(async () => {
  if (!mongoUri) throw new Error('MONGODB_TEST_URI is required for the parent registration integration suite.');
  const parsed = new URL(mongoUri);
  const databaseName = parsed.pathname.replace(/^\//, '');
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || databaseName !== BASE_TEST_DATABASE_NAME) {
    throw new Error(`Parent registration integration tests may only use localhost database "${BASE_TEST_DATABASE_NAME}". Refusing any other database.`);
  }
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    throw new Error('A dedicated 32+ character test JWT_SECRET is required.');
  }

  parsed.pathname = '/' + TEST_DATABASE_NAME;
  await mongoose.connect(parsed.toString());
  const hello = await mongoose.connection.db!.admin().command({ hello: 1 });
  if (!hello?.setName && hello?.msg !== 'isdbgrid') {
    throw new Error('Parent registration integration tests require a transaction-capable MongoDB replica set or sharded cluster.');
  }
  await Promise.all([
    UserModel.init(),
    StudentModel.init(),
    ParentModel.init(),
    AuditLogModel.init(),
    RateLimitBucketModel.init(),
    TeacherModel.init(),
    NotificationModel.init(),
    EnrollmentModel.init(),
  ]);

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
    await mongoose.disconnect();
  }
});

test('real MongoDB: parent signup atomically commits child claim, legacy profile, and audit; rolls back on audit failure and ownership conflict', async () => {
  await StudentModel.create({
    record_id: 'PARENT-REG-STUDENT-1',
    admission_no: 'REG-CHILD-001',
    roll_no: 'REG-001',
    full_name: 'Registration Child One',
    father_name: 'Student Father',
    dob: '2012-05-12',
    gender: 'Male',
    class_name: '5',
    section: 'A',
  });

  const success = await registerParent(registration('parent-success@example.test', 'REG-CHILD-001'));
  assert.equal(success.status, 201, JSON.stringify(success.body));
  const successfulUser = await UserModel.findOne({ email: 'parent-success@example.test' }).lean();
  assert.ok(successfulUser);
  assert.equal(successfulUser.role, 'parent');
  assert.deepEqual(successfulUser.linked_student_ids, ['PARENT-REG-STUDENT-1']);
  const claimedStudent = await StudentModel.findOne({ admission_no: 'REG-CHILD-001' }).lean();
  assert.equal(claimedStudent?.parent_user_id, successfulUser.record_id);
  const legacyParent = await ParentModel.findOne({ email: 'parent-success@example.test' }).lean();
  assert.ok(legacyParent);
  assert.deepEqual(legacyParent.linked_students, ['PARENT-REG-STUDENT-1']);
  assert.equal(await AuditLogModel.countDocuments({ action: 'Parent Account Registered', target_id: successfulUser.record_id }), 1);

  await StudentModel.create({
    record_id: 'PARENT-REG-STUDENT-2',
    admission_no: 'REG-CHILD-002',
    roll_no: 'REG-002',
    full_name: 'Registration Child Two',
    father_name: 'Student Father',
    dob: '2012-05-12',
    gender: 'Female',
    class_name: '5',
    section: 'B',
  });

  const originalAuditCreate = AuditLogModel.create.bind(AuditLogModel);
  try {
    (AuditLogModel as any).create = async () => { throw new Error('simulated audit persistence failure'); };
    const failed = await registerParent(registration('parent-rollback@example.test', 'REG-CHILD-002'));
    assert.equal(failed.status, 500);
  } finally {
    (AuditLogModel as any).create = originalAuditCreate;
  }
  assert.equal(await UserModel.countDocuments({ email: 'parent-rollback@example.test' }), 0);
  assert.equal(await ParentModel.countDocuments({ email: 'parent-rollback@example.test' }), 0);
  const rolledBackStudent = await StudentModel.findOne({ admission_no: 'REG-CHILD-002' }).lean();
  assert.ok(!rolledBackStudent?.parent_user_id);

  const conflict = await registerParent(registration('parent-conflict@example.test', 'REG-CHILD-001'));
  assert.equal(conflict.status, 409);
  assert.equal(await UserModel.countDocuments({ email: 'parent-conflict@example.test' }), 0);
  assert.equal(await ParentModel.countDocuments({ email: 'parent-conflict@example.test' }), 0);
  const stillOwnedStudent = await StudentModel.findOne({ admission_no: 'REG-CHILD-001' }).lean();
  assert.equal(stillOwnedStudent?.parent_user_id, successfulUser.record_id);
});


test('real MongoDB: teacher signup commits teacher, pending user, and audit together; audit failure rolls everything back', async () => {
  const successfulResponse = await fetch(`${baseUrl}/auth/register-teacher`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      full_name: 'Integration Teacher',
      email: 'teacher-success@example.test',
      password: 'teacher-test-password',
      confirm_password: 'teacher-test-password',
      qualification: 'BS Education',
      subject: 'Mathematics',
    }),
  });
  assert.equal(successfulResponse.status, 201, await successfulResponse.text().then(value => value.slice(0, 300)));

  const successfulTeacher = await TeacherModel.findOne({ email: 'teacher-success@example.test' }).lean();
  const successfulUser = await UserModel.findOne({ email: 'teacher-success@example.test' }).lean();
  assert.ok(successfulTeacher);
  assert.ok(successfulUser);
  assert.equal(successfulTeacher.status, 'Pending');
  assert.equal(successfulUser.role, 'teacher');
  assert.equal(successfulUser.status, 'pending');
  assert.equal(successfulUser.linked_id, successfulTeacher.record_id);
  assert.equal(await AuditLogModel.countDocuments({
    action: 'Teacher Signup Requested',
    target_id: successfulTeacher.record_id,
  }), 1);
  assert.equal(await NotificationModel.countDocuments({
    role: 'admin',
    title: 'New Teacher Signup Application',
    message: { $regex: 'teacher-success@example.test' },
  }), 1);

  const originalAuditCreate = AuditLogModel.create.bind(AuditLogModel);
  try {
    (AuditLogModel as any).create = async () => { throw new Error('simulated teacher audit persistence failure'); };
    const failedResponse = await fetch(`${baseUrl}/auth/register-teacher`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        full_name: 'Rollback Teacher',
        email: 'teacher-rollback@example.test',
        password: 'teacher-test-password',
        confirm_password: 'teacher-test-password',
        qualification: 'BS Education',
        subject: 'Physics',
      }),
    });
    assert.equal(failedResponse.status, 500);
  } finally {
    (AuditLogModel as any).create = originalAuditCreate;
  }

  assert.equal(await TeacherModel.countDocuments({ email: 'teacher-rollback@example.test' }), 0);
  assert.equal(await UserModel.countDocuments({ email: 'teacher-rollback@example.test' }), 0);
  assert.equal(await NotificationModel.countDocuments({
    role: 'admin',
    title: 'New Teacher Signup Application',
    message: { $regex: 'teacher-rollback@example.test' },
  }), 0);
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

  const auth = generateToken({
    id: parentUser.record_id!,
    email: parentUser.email,
    role: 'parent',
    name: parentUser.name,
    linked_id: 'UNLINK-STUDENT-A',
    linked_student_ids: ['UNLINK-STUDENT-A', 'UNLINK-STUDENT-B'],
  });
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


test('real MongoDB: student signup commits account, student, enrollment, and audit atomically; audit failure rolls all records back', async () => {
  const signup = (email: string) => fetch(`${baseUrl}/auth/register-student`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      full_name: email.startsWith('student-success') ? 'Integration Student Success' : 'Integration Student Rollback',
      email,
      password: 'student-test-password',
      confirm_password: 'student-test-password',
      father_name: 'Integration Father',
      class_name: '7',
      section: 'A',
      dob: '2011-04-04',
      gender: 'Male',
    }),
  });

  const successResponse = await signup('student-success@example.test');
  assert.equal(successResponse.status, 201, await successResponse.text());
  const successfulUser = await UserModel.findOne({ email: 'student-success@example.test' }).lean();
  assert.ok(successfulUser);
  const successfulStudent = await StudentModel.findOne({ user_id: successfulUser.record_id }).lean();
  assert.ok(successfulStudent);
  assert.equal(successfulStudent.academic_status, 'Active');
  assert.equal(successfulUser.role, 'student');
  assert.equal(successfulUser.linked_id, successfulStudent.record_id);
  const enrollment = await EnrollmentModel.findOne({ student_id: successfulStudent.record_id }).lean();
  assert.ok(enrollment);
  assert.equal(enrollment.enrollment_date, successfulStudent.admission_date);
  assert.equal(await AuditLogModel.countDocuments({
    action: 'Student Account Registered',
    target_id: successfulStudent.record_id,
  }), 1);

  const originalAuditCreate = AuditLogModel.create.bind(AuditLogModel);
  try {
    (AuditLogModel as any).create = async () => { throw new Error('simulated student audit persistence failure'); };
    const failedResponse = await signup('student-rollback@example.test');
    assert.equal(failedResponse.status, 500);
  } finally {
    (AuditLogModel as any).create = originalAuditCreate;
  }

  assert.equal(await UserModel.countDocuments({ email: 'student-rollback@example.test' }), 0);
  assert.equal(await StudentModel.countDocuments({ full_name: 'Integration Student Rollback' }), 0);
  assert.equal(await EnrollmentModel.countDocuments({ student_name: 'Integration Student Rollback' }), 0);
  assert.equal(await StudentModel.countDocuments({ full_name: 'Integration Student Success' }), 1);
  assert.equal(await EnrollmentModel.countDocuments({ student_name: 'Integration Student Success' }), 1);
});


test('real MongoDB: concurrent student registrations in one class allocate distinct admission and roll numbers', async () => {
  const register = (email: string, fullName: string) => fetch(`${baseUrl}/auth/register-student`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      full_name: fullName,
      email,
      password: 'student-test-password',
      confirm_password: 'student-test-password',
      father_name: 'Concurrent Registration Father',
      class_name: 'Class 9',
      section: 'A',
      dob: '2010-08-08',
      gender: 'Female',
    }),
  });

  const [responseA, responseB] = await Promise.all([
    register('student-concurrent-a@example.test', 'Concurrent Student A'),
    register('student-concurrent-b@example.test', 'Concurrent Student B'),
  ]);
  assert.deepEqual([responseA.status, responseB.status].sort(), [201, 201], 'both concurrent registrations should succeed');

  const users = await UserModel.find({
    email: { $in: ['student-concurrent-a@example.test', 'student-concurrent-b@example.test'] },
  }).lean();
  assert.equal(users.length, 2);
  const studentIds = users.map(user => user.linked_id).filter(Boolean);
  const students = await StudentModel.find({ record_id: { $in: studentIds } }).lean();
  assert.equal(students.length, 2);
  assert.equal(new Set(students.map(student => student.admission_no)).size, 2);
  assert.equal(new Set(students.map(student => student.roll_no)).size, 2);
  assert.ok(students.every(student => student.class_name === 'Class 9' && student.section === 'A'));
  assert.equal(await EnrollmentModel.countDocuments({ student_id: { $in: studentIds }, status: 'Active' }), 2);
});


test('real MongoDB: student signup rejects missing or impossible date of birth without creating records', async () => {
  const register = (email: string, dob?: string) => fetch(`${baseUrl}/auth/register-student`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      full_name: 'Invalid DOB Student',
      email,
      password: 'student-test-password',
      confirm_password: 'student-test-password',
      father_name: 'Invalid DOB Father',
      class_name: 'Class 8',
      section: 'A',
      ...(dob ? { dob } : {}),
    }),
  });

  const missingDob = await register('student-missing-dob@example.test');
  assert.equal(missingDob.status, 400);
  const impossibleDob = await register('student-impossible-dob@example.test', '2011-02-30');
  assert.equal(impossibleDob.status, 400);

  assert.equal(await UserModel.countDocuments({
    email: { $in: ['student-missing-dob@example.test', 'student-impossible-dob@example.test'] },
  }), 0);
  assert.equal(await StudentModel.countDocuments({ full_name: 'Invalid DOB Student' }), 0);
  assert.equal(await EnrollmentModel.countDocuments({ student_name: 'Invalid DOB Student' }), 0);
});


test('real MongoDB: parent signup rejects missing or mismatched child DOB without creating or claiming records', async () => {
  await StudentModel.create({
    record_id: 'PARENT-DOB-VALIDATION-STUDENT',
    admission_no: 'PARENT-DOB-VALIDATION-001',
    roll_no: 'PARENT-DOB-VALIDATION-001',
    full_name: 'Parent DOB Validation Student',
    father_name: 'Parent DOB Validation Guardian',
    dob: '2012-05-12',
    gender: 'Female',
    class_name: 'Class 6',
    section: 'A',
    academic_status: 'Active',
    parent_user_id: '',
  });

  const missingDob = await registerParent({
    full_name: 'Missing DOB Guardian',
    email: 'parent-missing-child-dob@example.test',
    password: 'parent-test-password',
    confirm_password: 'parent-test-password',
    child_admission_no: 'PARENT-DOB-VALIDATION-001',
  });
  assert.equal(missingDob.status, 400, JSON.stringify(missingDob.body));

  const mismatchedDob = await registerParent({
    full_name: 'Mismatched DOB Guardian',
    email: 'parent-mismatched-child-dob@example.test',
    password: 'parent-test-password',
    confirm_password: 'parent-test-password',
    child_admission_no: 'PARENT-DOB-VALIDATION-001',
    child_dob: '2012-05-13',
  });
  assert.equal(mismatchedDob.status, 404, JSON.stringify(mismatchedDob.body));

  const impossibleDob = await registerParent({
    full_name: 'Impossible DOB Guardian',
    email: 'parent-impossible-child-dob@example.test',
    password: 'parent-test-password',
    confirm_password: 'parent-test-password',
    child_admission_no: 'PARENT-DOB-VALIDATION-001',
    child_dob: '2012-02-30',
  });
  assert.equal(impossibleDob.status, 400, JSON.stringify(impossibleDob.body));

  const futureDob = await registerParent({
    full_name: 'Future DOB Guardian',
    email: 'parent-future-child-dob@example.test',
    password: 'parent-test-password',
    confirm_password: 'parent-test-password',
    child_admission_no: 'PARENT-DOB-VALIDATION-001',
    child_dob: '2099-01-01',
  });
  assert.equal(futureDob.status, 400, JSON.stringify(futureDob.body));

  const rejectedEmails = [
    'parent-missing-child-dob@example.test',
    'parent-mismatched-child-dob@example.test',
    'parent-impossible-child-dob@example.test',
    'parent-future-child-dob@example.test',
  ];
  assert.equal(await UserModel.countDocuments({ email: { $in: rejectedEmails } }), 0);
  assert.equal(await ParentModel.countDocuments({ email: { $in: rejectedEmails } }), 0);
  const student = await StudentModel.findOne({ record_id: 'PARENT-DOB-VALIDATION-STUDENT' }).lean();
  assert.equal(student?.parent_user_id || '', '');
});
