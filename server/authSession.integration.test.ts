import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import express from 'express';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { router } from './routes.ts';
import { UserModel, type UserRole } from './models/User.ts';
import { StudentModel } from './models/Student.ts';
import { ClassModel } from './models/Class.ts';
import { SectionModel } from './models/Section.ts';
import { EnrollmentModel, computeActiveEnrollmentKey } from './models/Enrollment.ts';
import { AdmissionModel } from './models/Admission.ts';
import { PasswordResetTokenModel } from './models/PasswordResetToken.ts';
import { createHash } from 'node:crypto';

const BASE_TEST_DATABASE_NAME = 'school_management_integration_test';
const TEST_DATABASE_NAME = `school_mgmt_auth_cookie_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
const TEST_JWT_SECRET = 'isolated-auth-cookie-role-matrix-test-secret-2026';
const TEST_PASSWORD = 'IntegrationOnly-Strong-Password-2026';
const roles: UserRole[] = ['super_admin', 'admin', 'teacher', 'student', 'parent'];
let server: Server | null = null;
let baseUrl = '';
let requestClientIp: string | null = null;
let previousNodeEnv: string | undefined;
let previousJwtSecret: string | undefined;

function parseCookie(headers: Headers): string {
  const raw = headers.get('set-cookie') || '';
  const pair = raw.split(';', 1)[0];
  assert.match(pair, /^shawan_session=/, 'login must set the HttpOnly session cookie');
  return pair;
}

async function request(path: string, init: {
  method?: string;
  body?: unknown;
  cookie?: string;
  forwardedProto?: string;
} = {}) {
  const response = await fetch(baseUrl + path, {
    method: init.method || 'GET',
    headers: {
      ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(init.cookie ? { Cookie: init.cookie } : {}),
      ...(init.forwardedProto ? { 'x-forwarded-proto': init.forwardedProto } : {}),
      ...(requestClientIp ? { 'x-forwarded-for': requestClientIp } : {}),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const raw = await response.text();
  let body: unknown = null;
  try {
    body = raw ? JSON.parse(raw) as unknown : null;
  } catch {
    body = raw;
  }
  return { status: response.status, body, headers: response.headers };
}

function objectValue(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`Expected object while reading ${key}`);
  }
  return Reflect.get(value, key);
}

before(async () => {
  if (!mongoUri) throw new Error('MONGODB_TEST_URI is required for the isolated authentication integration suite.');
  const parsed = new URL(mongoUri);
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) ||
      parsed.pathname.replace(/^\//, '') !== BASE_TEST_DATABASE_NAME) {
    throw new Error('Authentication integration tests may only use localhost and the isolated integration-test database.');
  }

  previousNodeEnv = process.env.NODE_ENV;
  previousJwtSecret = process.env.JWT_SECRET;
  process.env.NODE_ENV = 'production';
  process.env.JWT_SECRET = TEST_JWT_SECRET;

  parsed.pathname = `/${TEST_DATABASE_NAME}`;
  await mongoose.connect(parsed.toString());
  await UserModel.init();

  const passwordHash = await bcrypt.hash(TEST_PASSWORD, 10);
  await UserModel.create(roles.map(role => ({
    record_id: `AUTH-ROLE-${role.toUpperCase()}`,
    email: `auth-${role}@example.test`,
    password_hash: passwordHash,
    name: `Integration ${role}`,
    role,
    status: 'active',
    linked_student_ids: [],
  })));

  const app = express();
  app.use(express.json());
  app.set('trust proxy', true);
  app.use(router);
  const listeningServer = app.listen(0, '127.0.0.1');
  server = listeningServer;
  await new Promise<void>((resolve, reject) => {
    listeningServer.once('listening', resolve);
    listeningServer.once('error', reject);
  });
  const address = listeningServer.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not expose a TCP address.');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  const activeServer = server;
  if (activeServer) {
    await new Promise<void>((resolve, reject) =>
      activeServer.close(error => error ? reject(error) : resolve())
    );
  }
  if (mongoose.connection.readyState === 1) await mongoose.disconnect();
  if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = previousNodeEnv;
  if (previousJwtSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = previousJwtSecret;
});

test('all five portal roles log in, establish a secure HttpOnly cookie, and restore /auth/me from cookie alone', async () => {
  for (const role of roles) {
    const login = await request('/auth/login', {
      method: 'POST',
      forwardedProto: 'https',
      body: { email: `auth-${role}@example.test`, password: TEST_PASSWORD },
    });

    assert.equal(login.status, 200, `${role} login should succeed`);
    const cookie = parseCookie(login.headers);
    const setCookie = login.headers.get('set-cookie') || '';
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /Secure/i);
    assert.match(setCookie, /SameSite=None/i);

    const loginUser = objectValue(login.body, 'user');
    assert.equal(objectValue(loginUser, 'role'), role);
    assert.equal(objectValue(login.body, 'token') !== undefined, true);

    const me = await request('/auth/me', { cookie });
    assert.equal(me.status, 200, `${role} session cookie should restore /auth/me`);
    const meUser = objectValue(me.body, 'user');
    assert.equal(objectValue(meUser, 'role'), role);
    assert.equal(objectValue(meUser, 'email'), `auth-${role}@example.test`);
    assert.equal(objectValue(meUser, 'password_hash'), undefined);
  }
});

test('dashboard access is allowed only for super-admin, admin, and assigned-role teacher sessions', async () => {
  for (const role of roles) {
    const login = await request('/auth/login', {
      method: 'POST',
      forwardedProto: 'https',
      body: { email: `auth-${role}@example.test`, password: TEST_PASSWORD },
    });
    assert.equal(login.status, 200);
    const cookie = parseCookie(login.headers);
    const dashboard = await request('/dashboard/stats', { cookie });

    if (['super_admin', 'admin', 'teacher'].includes(role)) {
      assert.equal(dashboard.status, 200, `${role} should access dashboard stats`);
    } else {
      assert.equal(dashboard.status, 403, `${role} must not access admin/teacher dashboard stats`);
    }
  }
});

test('inactive account cannot establish a session', async () => {
  await UserModel.create({
    record_id: 'AUTH-INACTIVE-ACCOUNT',
    email: 'auth-inactive@example.test',
    password_hash: await bcrypt.hash(TEST_PASSWORD, 10),
    name: 'Inactive Integration Account',
    role: 'student',
    status: 'inactive',
  });

  const login = await request('/auth/login', {
    method: 'POST',
    forwardedProto: 'https',
    body: { email: 'auth-inactive@example.test', password: TEST_PASSWORD },
  });
  assert.equal(login.status, 403);
  assert.equal(login.headers.get('set-cookie'), null);
});

test('logout clears the session cookie and revokes cookie-only access', async () => {
  const login = await request('/auth/login', {
    method: 'POST',
    forwardedProto: 'https',
    body: { email: 'auth-admin@example.test', password: TEST_PASSWORD },
  });
  assert.equal(login.status, 200);
  const cookie = parseCookie(login.headers);

  const logout = await request('/auth/logout', { method: 'POST', cookie, forwardedProto: 'https' });
  assert.equal(logout.status, 200);
  const clearedCookie = logout.headers.get('set-cookie') || '';
  assert.match(clearedCookie, /shawan_session=/);
  assert.match(clearedCookie, /Max-Age=0/i);

  const restored = await request('/auth/me', { cookie });
  assert.equal(restored.status, 401);
});


test('student self-registration atomically creates its active enrollment', async () => {
  await ClassModel.create({
    record_id: 'AUTH-ENROLLMENT-CLASS-9',
    name: 'Grade 9',
    grade_level: '9',
    stream: 'General',
    capacity: 40,
    class_teacher: '',
  });
  await SectionModel.create({
    record_id: 'AUTH-ENROLLMENT-SECTION-9A',
    name: 'A',
    class_name: 'Grade 9',
    capacity: 40,
    room: '',
    teacher_name: '',
  });

  const registration = await request('/auth/register-student', {
    method: 'POST',
    forwardedProto: 'https',
    body: {
      full_name: 'Enrollment Test Student',
      email: 'auth-enrollment-student@example.test',
      password: TEST_PASSWORD,
      confirm_password: TEST_PASSWORD,
      father_name: 'Enrollment Test Guardian',
      dob: '2011-03-14',
      gender: 'Male',
      class_name: 'Grade 9',
      section: 'A',
      phone: '',
      address: 'Paharpur',
    },
  });
  assert.equal(registration.status, 201);
  const profile = objectValue(registration.body, 'studentProfile');
  const studentIdValue = objectValue(profile, 'id');
  assert.equal(typeof studentIdValue, 'string');
  const studentId = String(studentIdValue);

  const student = await StudentModel.findOne({ record_id: studentId }).lean();
  assert.ok(student);
  const enrollments = await EnrollmentModel.find({
    student_id: studentId,
    academic_year: '2026-2027',
    status: 'Active',
  }).lean();
  assert.equal(enrollments.length, 1);
  assert.equal(enrollments[0].class_name, 'Grade 9');
  assert.equal(enrollments[0].section, 'A');
  assert.equal(enrollments[0].roll_no, student.roll_no);
  assert.equal(enrollments[0].enrollment_date, student.admission_date);
});


test('admin student creation atomically writes the account, student, and active enrollment', async () => {
  await ClassModel.create({
    record_id: 'AUTH-ADMIN-ENROLLMENT-CLASS',
    name: 'Grade 8',
    grade_level: '8',
    stream: 'General',
    capacity: 40,
    class_teacher: '',
  });
  await SectionModel.create({
    record_id: 'AUTH-ADMIN-ENROLLMENT-SECTION',
    name: 'A',
    class_name: 'Grade 8',
    capacity: 40,
    room: '',
    teacher_name: '',
  });

  const login = await request('/auth/login', {
    method: 'POST',
    forwardedProto: 'https',
    body: { email: 'auth-admin@example.test', password: TEST_PASSWORD },
  });
  assert.equal(login.status, 200);
  const cookie = parseCookie(login.headers);

  const created = await request('/students', {
    method: 'POST',
    cookie,
    body: {
      full_name: 'Admin Enrollment Student',
      father_name: 'Admin Enrollment Guardian',
      email: 'admin-enrollment-student@example.test',
      password: TEST_PASSWORD,
      class_name: 'Grade 8',
      section: 'A',
      academic_status: 'Active',
      gender: 'Male',
      admission_no: 'SSC-ADMIN-ENROLL-01',
      roll_no: '801',
    },
  });
  assert.equal(created.status, 201);
  const studentIdValue = objectValue(created.body, 'id');
  assert.equal(typeof studentIdValue, 'string');
  const studentId = String(studentIdValue);
  const student = await StudentModel.findOne({ record_id: studentId }).lean();
  assert.ok(student);
  assert.ok(await UserModel.findOne({ email: 'admin-enrollment-student@example.test', role: 'student' }).lean());
  const enrollment = await EnrollmentModel.findOne({
    student_id: studentId,
    academic_year: '2026-2027',
    status: 'Active',
  }).lean();
  assert.ok(enrollment);
  assert.equal(enrollment.class_name, 'Grade 8');
  assert.equal(enrollment.section, 'A');
  assert.equal(enrollment.roll_no, '801');
});

test('admission approval atomically provisions a student login account and supports admission-number sign-in', async () => {
  await ClassModel.create({
    record_id: 'AUTH-ADMISSION-ENROLLMENT-CLASS',
    name: 'Grade 7',
    grade_level: '7',
    stream: 'General',
    capacity: 40,
    class_teacher: '',
  });
  await SectionModel.create({
    record_id: 'AUTH-ADMISSION-ENROLLMENT-SECTION',
    name: 'A',
    class_name: 'Grade 7',
    capacity: 40,
    room: '',
    teacher_name: '',
  });
  const admission = await AdmissionModel.create({
    record_id: 'AUTH-ADMISSION-ENROLLMENT-APP',
    application_no: 'AUTH-APP-ENROLL-01',
    student_name: 'Admission Enrollment Student',
    father_name: 'Admission Enrollment Guardian',
    dob: '2012-02-11',
    gender: 'Male',
    class_applying: 'Grade 7',
    previous_school: '',
    parent_phone: '03000000000',
    parent_email: '',
    address: 'Paharpur',
    documents: [],
    status: 'Pending',
  });

  const adminLogin = await request('/auth/login', {
    method: 'POST',
    forwardedProto: 'https',
    body: { email: 'auth-admin@example.test', password: TEST_PASSWORD },
  });
  assert.equal(adminLogin.status, 200);
  const adminCookie = parseCookie(adminLogin.headers);

  const approval = await request(`/admissions/${String(admission.record_id)}/status`, {
    method: 'PUT',
    cookie: adminCookie,
    body: { status: 'Approved', createStudentRecord: true },
  });
  assert.equal(approval.status, 200);
  const credentials = objectValue(approval.body, 'account_credentials');
  const admissionNo = String(objectValue(credentials, 'admission_no'));
  const temporaryPassword = String(objectValue(credentials, 'temporary_password'));
  assert.match(admissionNo, /^SSC-\\d{4}-\\d{4,5}$/);
  assert.ok(temporaryPassword.length >= 35);

  const student = await StudentModel.findOne({
    full_name: 'Admission Enrollment Student',
    father_name: 'Admission Enrollment Guardian',
  }).lean();
  assert.ok(student);
  assert.equal(student.admission_no, admissionNo);
  assert.ok(student.user_id);

  const account = await UserModel.findOne({ record_id: student.user_id }).lean();
  assert.ok(account);
  assert.equal(account.role, 'student');
  assert.equal(account.linked_id, student.record_id);
  assert.equal(account.status, 'active');
  assert.notEqual(account.password_hash, temporaryPassword);
  assert.equal(await bcrypt.compare(temporaryPassword, account.password_hash), true);

  const enrollment = await EnrollmentModel.findOne({
    student_id: student.record_id,
    academic_year: '2026-2027',
    status: 'Active',
  }).lean();
  assert.ok(enrollment);
  assert.equal(enrollment.class_name, 'Grade 7');
  assert.equal(enrollment.section, 'A');
  assert.equal(enrollment.roll_no, student.roll_no);

  const studentLogin = await request('/auth/login', {
    method: 'POST',
    forwardedProto: 'https',
    body: { email: admissionNo.toLowerCase(), password: temporaryPassword },
  });
  assert.equal(studentLogin.status, 200, 'student should be able to sign in with the issued admission number');
  const studentCookie = parseCookie(studentLogin.headers);
  const loginUser = objectValue(studentLogin.body, 'user');
  assert.equal(objectValue(loginUser, 'role'), 'student');
  assert.equal(objectValue(loginUser, 'linked_id'), student.record_id);

  const currentUser = await request('/auth/me', { cookie: studentCookie });
  assert.equal(currentUser.status, 200);
  assert.equal(objectValue(objectValue(currentUser.body, 'user'), 'role'), 'student');

  const updatedAdmission = await AdmissionModel.findById(admission._id).lean();
  assert.equal(updatedAdmission?.status, 'Approved');
});

test('admin enrollment creation atomically updates the student class and section', async () => {
  await ClassModel.create({
    record_id: 'AUTH-ENROLLMENT-CREATE-CLASS',
    name: 'Grade 6',
    grade_level: '6',
    stream: 'General',
    capacity: 40,
    class_teacher: '',
  });
  await SectionModel.create({
    record_id: 'AUTH-ENROLLMENT-CREATE-SECTION',
    name: 'A',
    class_name: 'Grade 6',
    capacity: 40,
    room: '',
    teacher_name: '',
  });
  await StudentModel.create({
    record_id: 'AUTH-ENROLLMENT-CREATE-STUDENT',
    admission_no: 'AUTH-ENROLLMENT-CREATE-ADM',
    roll_no: '501',
    full_name: 'Enrollment Create Student',
    father_name: 'Enrollment Create Guardian',
    dob: '2012-01-01',
    gender: 'Male',
    class_name: 'Grade 5',
    section: 'A',
    admission_date: '2026-12-17',
    academic_status: 'Active',
  });

  const login = await request('/auth/login', {
    method: 'POST',
    forwardedProto: 'https',
    body: { email: 'auth-admin@example.test', password: TEST_PASSWORD },
  });
  assert.equal(login.status, 200);
  const cookie = parseCookie(login.headers);
  const created = await request('/admin/enrollments', {
    method: 'POST',
    cookie,
    body: {
      student_id: 'AUTH-ENROLLMENT-CREATE-STUDENT',
      class_name: 'Grade 6',
      section: 'A',
      academic_year: '2026-2027',
      roll_no: '601',
    },
  });
  assert.equal(created.status, 201);

  const student = await StudentModel.findOne({ record_id: 'AUTH-ENROLLMENT-CREATE-STUDENT' }).lean();
  assert.equal(student?.class_name, 'Grade 6');
  assert.equal(student?.section, 'A');
  assert.equal(student?.roll_no, '601');
  const enrollment = await EnrollmentModel.findOne({
    student_id: 'AUTH-ENROLLMENT-CREATE-STUDENT',
    academic_year: '2026-2027',
    status: 'Active',
  }).lean();
  assert.ok(enrollment);
  assert.equal(enrollment.class_name, student?.class_name);
  assert.equal(enrollment.section, student?.section);
  assert.equal(enrollment.roll_no, student?.roll_no);
});

test('admin enrollment transfer atomically closes the old enrollment and moves the student', async () => {
  await ClassModel.create({
    record_id: 'AUTH-ENROLLMENT-TRANSFER-CLASS',
    name: 'Grade 4',
    grade_level: '4',
    stream: 'General',
    capacity: 40,
    class_teacher: '',
  });
  await SectionModel.create({
    record_id: 'AUTH-ENROLLMENT-TRANSFER-SECTION-A',
    name: 'A',
    class_name: 'Grade 4',
    capacity: 40,
    room: '',
    teacher_name: '',
  });
  await ClassModel.create({
    record_id: 'AUTH-ENROLLMENT-TRANSFER-TARGET-CLASS',
    name: 'Grade 3',
    grade_level: '3',
    stream: 'General',
    capacity: 40,
    class_teacher: '',
  });
  await SectionModel.create({
    record_id: 'AUTH-ENROLLMENT-TRANSFER-TARGET-SECTION',
    name: 'B',
    class_name: 'Grade 3',
    capacity: 40,
    room: '',
    teacher_name: '',
  });
  await StudentModel.create({
    record_id: 'AUTH-ENROLLMENT-TRANSFER-STUDENT',
    admission_no: 'AUTH-ENROLLMENT-TRANSFER-ADM',
    roll_no: '401',
    full_name: 'Enrollment Transfer Student',
    father_name: 'Enrollment Transfer Guardian',
    dob: '2013-01-01',
    gender: 'Female',
    class_name: 'Grade 4',
    section: 'A',
    admission_date: '2026-12-17',
    academic_status: 'Active',
  });
  await EnrollmentModel.create({
    record_id: 'AUTH-ENROLLMENT-TRANSFER-OLD',
    student_id: 'AUTH-ENROLLMENT-TRANSFER-STUDENT',
    student_name: 'Enrollment Transfer Student',
    class_name: 'Grade 4',
    section: 'A',
    academic_year: '2026-2027',
    roll_no: '401',
    enrollment_date: '2026-12-17',
    status: 'Active',
    active_enrollment_key: computeActiveEnrollmentKey('AUTH-ENROLLMENT-TRANSFER-STUDENT', '2026-2027', 'Active'),
  });
  await EnrollmentModel.create({
    record_id: 'AUTH-ENROLLMENT-TRANSFER-HISTORY',
    student_id: 'AUTH-ENROLLMENT-TRANSFER-STUDENT',
    student_name: 'Enrollment Transfer Student',
    class_name: 'Grade 4',
    section: 'A',
    academic_year: '2025-2026',
    roll_no: '401',
    enrollment_date: '2025-08-15',
    status: 'Active',
    active_enrollment_key: computeActiveEnrollmentKey('AUTH-ENROLLMENT-TRANSFER-STUDENT', '2025-2026', 'Active'),
  });

  const login = await request('/auth/login', {
    method: 'POST',
    forwardedProto: 'https',
    body: { email: 'auth-admin@example.test', password: TEST_PASSWORD },
  });
  assert.equal(login.status, 200);
  const cookie = parseCookie(login.headers);
  const transfer = await request('/admin/enrollments/transfer', {
    method: 'POST',
    cookie,
    body: {
      student_id: 'AUTH-ENROLLMENT-TRANSFER-STUDENT',
      new_class_name: 'Grade 3',
      new_section: 'B',
      academic_year: '2026-2027',
      reason: 'Integration test transfer',
    },
  });
  assert.equal(transfer.status, 200);

  const student = await StudentModel.findOne({ record_id: 'AUTH-ENROLLMENT-TRANSFER-STUDENT' }).lean();
  assert.equal(student?.class_name, 'Grade 3');
  assert.equal(student?.section, 'B');
  const oldEnrollment = await EnrollmentModel.findOne({ record_id: 'AUTH-ENROLLMENT-TRANSFER-OLD' }).lean();
  assert.equal(oldEnrollment?.status, 'Transferred');
  assert.equal(oldEnrollment?.active_enrollment_key, undefined);
  const historicalEnrollment = await EnrollmentModel.findOne({
    record_id: 'AUTH-ENROLLMENT-TRANSFER-HISTORY',
  }).lean();
  assert.equal(historicalEnrollment?.status, 'Active', 'a transfer must not rewrite another academic year');
  const activeEnrollment = await EnrollmentModel.findOne({
    student_id: 'AUTH-ENROLLMENT-TRANSFER-STUDENT',
    academic_year: '2026-2027',
    status: 'Active',
  }).lean();
  assert.ok(activeEnrollment);
  assert.equal(activeEnrollment.class_name, student?.class_name);
  assert.equal(activeEnrollment.section, student?.section);
  assert.equal(activeEnrollment.roll_no, student?.roll_no);
});


test('admin student edits atomically synchronize active enrollment class, section, and roll number', async () => {
  await ClassModel.create({
    record_id: 'AUTH-STUDENT-UPDATE-CLASS',
    name: 'Grade 2',
    grade_level: '2',
    stream: 'General',
    capacity: 40,
    class_teacher: '',
  });
  await SectionModel.create({
    record_id: 'AUTH-STUDENT-UPDATE-SECTION',
    name: 'B',
    class_name: 'Grade 2',
    capacity: 40,
    room: '',
    teacher_name: '',
  });
  await StudentModel.create({
    record_id: 'AUTH-STUDENT-UPDATE-RECORD',
    admission_no: 'AUTH-STUDENT-UPDATE-ADM',
    roll_no: '201',
    full_name: 'Student Update Example',
    father_name: 'Student Update Guardian',
    dob: '2014-01-01',
    gender: 'Male',
    class_name: 'Grade 1',
    section: 'A',
    admission_date: '2026-12-17',
    academic_status: 'Active',
  });
  await EnrollmentModel.create({
    record_id: 'AUTH-STUDENT-UPDATE-ENROLLMENT',
    student_id: 'AUTH-STUDENT-UPDATE-RECORD',
    student_name: 'Student Update Example',
    class_name: 'Grade 1',
    section: 'A',
    academic_year: '2026-2027',
    roll_no: '201',
    enrollment_date: '2026-12-17',
    status: 'Active',
    active_enrollment_key: computeActiveEnrollmentKey('AUTH-STUDENT-UPDATE-RECORD', '2026-2027', 'Active'),
  });

  const login = await request('/auth/login', {
    method: 'POST',
    forwardedProto: 'https',
    body: { email: 'auth-admin@example.test', password: TEST_PASSWORD },
  });
  assert.equal(login.status, 200);
  const cookie = parseCookie(login.headers);
  const update = await request('/students/AUTH-STUDENT-UPDATE-RECORD', {
    method: 'PUT',
    cookie,
    body: { class_name: 'Grade 2', section: 'B', roll_no: '202' },
  });
  assert.equal(update.status, 200);

  const student = await StudentModel.findOne({ record_id: 'AUTH-STUDENT-UPDATE-RECORD' }).lean();
  assert.equal(student?.class_name, 'Grade 2');
  assert.equal(student?.section, 'B');
  assert.equal(student?.roll_no, '202');
  const enrollment = await EnrollmentModel.findOne({ record_id: 'AUTH-STUDENT-UPDATE-ENROLLMENT' }).lean();
  assert.equal(enrollment?.class_name, 'Grade 2');
  assert.equal(enrollment?.section, 'B');
  assert.equal(enrollment?.roll_no, '202');
});


test('class rename atomically updates current academic references and preserves historical enrollments', async () => {
  await ClassModel.create({
    record_id: 'AUTH-CLASS-RENAME',
    name: 'Grade 10',
    grade_level: '10',
    stream: 'General',
    capacity: 40,
    class_teacher: '',
  });
  await SectionModel.create({
    record_id: 'AUTH-CLASS-RENAME-SECTION',
    name: 'A',
    class_name: 'Grade 10',
    capacity: 40,
    room: '',
    teacher_name: '',
  });
  await StudentModel.create({
    record_id: 'AUTH-CLASS-RENAME-STUDENT',
    admission_no: 'AUTH-CLASS-RENAME-ADM',
    roll_no: '1001',
    full_name: 'Class Rename Student',
    father_name: 'Class Rename Guardian',
    dob: '2011-01-01',
    gender: 'Male',
    class_name: 'Grade 10',
    section: 'A',
    admission_date: '2026-12-17',
    academic_status: 'Active',
  });
  await EnrollmentModel.create([
    {
      record_id: 'AUTH-CLASS-RENAME-ACTIVE',
      student_id: 'AUTH-CLASS-RENAME-STUDENT',
      student_name: 'Class Rename Student',
      class_name: 'Grade 10',
      section: 'A',
      academic_year: '2026-2027',
      roll_no: '1001',
      enrollment_date: '2026-12-17',
      status: 'Active',
      active_enrollment_key: computeActiveEnrollmentKey('AUTH-CLASS-RENAME-STUDENT', '2026-2027', 'Active'),
    },
    {
      record_id: 'AUTH-CLASS-RENAME-HISTORY',
      student_id: 'AUTH-CLASS-RENAME-STUDENT',
      student_name: 'Class Rename Student',
      class_name: 'Grade 10',
      section: 'A',
      academic_year: '2025-2026',
      roll_no: '1001',
      enrollment_date: '2025-08-15',
      status: 'Transferred',
    },
  ]);

  const login = await request('/auth/login', {
    method: 'POST',
    forwardedProto: 'https',
    body: { email: 'auth-admin@example.test', password: TEST_PASSWORD },
  });
  assert.equal(login.status, 200);
  const cookie = parseCookie(login.headers);
  const rename = await request('/classes/AUTH-CLASS-RENAME', {
    method: 'PUT',
    cookie,
    body: { name: 'Class 10' },
  });
  assert.equal(rename.status, 200);

  const updatedClass = await ClassModel.findOne({ record_id: 'AUTH-CLASS-RENAME' }).lean();
  const updatedSection = await SectionModel.findOne({ record_id: 'AUTH-CLASS-RENAME-SECTION' }).lean();
  const updatedStudent = await StudentModel.findOne({ record_id: 'AUTH-CLASS-RENAME-STUDENT' }).lean();
  const activeEnrollment = await EnrollmentModel.findOne({ record_id: 'AUTH-CLASS-RENAME-ACTIVE' }).lean();
  const historicalEnrollment = await EnrollmentModel.findOne({ record_id: 'AUTH-CLASS-RENAME-HISTORY' }).lean();
  assert.equal(updatedClass?.name, 'Class 10');
  assert.equal(updatedSection?.class_name, 'Class 10');
  assert.equal(updatedStudent?.class_name, 'Class 10');
  assert.equal(activeEnrollment?.class_name, 'Class 10');
  assert.equal(historicalEnrollment?.class_name, 'Grade 10');

  const deletion = await request('/classes/AUTH-CLASS-RENAME', { method: 'DELETE', cookie });
  assert.equal(deletion.status, 409, 'a class with live student/enrollment references must not be deleted');
});

test('section rename atomically updates current students and active enrollments and blocks unsafe deletion', async () => {
  await ClassModel.create({
    record_id: 'AUTH-SECTION-RENAME-CLASS',
    name: 'Grade 11',
    grade_level: '11',
    stream: 'General',
    capacity: 40,
    class_teacher: '',
  });
  await SectionModel.create({
    record_id: 'AUTH-SECTION-RENAME',
    name: 'A',
    class_name: 'Grade 11',
    capacity: 40,
    room: '',
    teacher_name: '',
  });
  await StudentModel.create({
    record_id: 'AUTH-SECTION-RENAME-STUDENT',
    admission_no: 'AUTH-SECTION-RENAME-ADM',
    roll_no: '1101',
    full_name: 'Section Rename Student',
    father_name: 'Section Rename Guardian',
    dob: '2010-01-01',
    gender: 'Female',
    class_name: 'Grade 11',
    section: 'A',
    admission_date: '2026-12-17',
    academic_status: 'Active',
  });
  await EnrollmentModel.create([
    {
      record_id: 'AUTH-SECTION-RENAME-ACTIVE',
      student_id: 'AUTH-SECTION-RENAME-STUDENT',
      student_name: 'Section Rename Student',
      class_name: 'Grade 11',
      section: 'A',
      academic_year: '2026-2027',
      roll_no: '1101',
      enrollment_date: '2026-12-17',
      status: 'Active',
      active_enrollment_key: computeActiveEnrollmentKey('AUTH-SECTION-RENAME-STUDENT', '2026-2027', 'Active'),
    },
    {
      record_id: 'AUTH-SECTION-RENAME-HISTORY',
      student_id: 'AUTH-SECTION-RENAME-STUDENT',
      student_name: 'Section Rename Student',
      class_name: 'Grade 11',
      section: 'A',
      academic_year: '2025-2026',
      roll_no: '1101',
      enrollment_date: '2025-08-15',
      status: 'Transferred',
    },
  ]);

  const login = await request('/auth/login', {
    method: 'POST',
    forwardedProto: 'https',
    body: { email: 'auth-admin@example.test', password: TEST_PASSWORD },
  });
  assert.equal(login.status, 200);
  const cookie = parseCookie(login.headers);
  const rename = await request('/sections/AUTH-SECTION-RENAME', {
    method: 'PUT',
    cookie,
    body: { name: 'B' },
  });
  assert.equal(rename.status, 200);

  const updatedSection = await SectionModel.findOne({ record_id: 'AUTH-SECTION-RENAME' }).lean();
  const updatedStudent = await StudentModel.findOne({ record_id: 'AUTH-SECTION-RENAME-STUDENT' }).lean();
  const activeEnrollment = await EnrollmentModel.findOne({ record_id: 'AUTH-SECTION-RENAME-ACTIVE' }).lean();
  const historicalEnrollment = await EnrollmentModel.findOne({ record_id: 'AUTH-SECTION-RENAME-HISTORY' }).lean();
  assert.equal(updatedSection?.name, 'B');
  assert.equal(updatedStudent?.section, 'B');
  assert.equal(activeEnrollment?.section, 'B');
  assert.equal(historicalEnrollment?.section, 'A');

  const deletion = await request('/sections/AUTH-SECTION-RENAME', { method: 'DELETE', cookie });
  assert.equal(deletion.status, 409, 'a section with student/enrollment references must not be deleted');
});

test('parent registration defers child linking to name, class, roll number, and guardian verification', async () => {
  await StudentModel.create({
    record_id: 'AUTH-PARENT-LINK-STUDENT',
    admission_no: 'SSC-AUTH-2026-9001',
    roll_no: '110',
    full_name: 'Student Example',
    father_name: 'Guardian Example',
    dob: '2010-05-15',
    gender: 'Male',
    class_name: 'Grade 9',
    section: 'A',
    contact_no: '',
    address: '',
    emergency_contact: '',
    admission_date: '2026-12-17',
    academic_status: 'Active',
  });

  const registration = await request('/auth/register-parent', {
    method: 'POST',
    forwardedProto: 'https',
    body: {
      full_name: 'Guardian Example',
      email: 'auth-parent-link@example.test',
      password: TEST_PASSWORD,
      confirm_password: TEST_PASSWORD,
      child_admission_no: 'SSC-AUTH-2026-9001',
      child_dob: '2010-05-15',
    },
  });
  assert.equal(registration.status, 201);
  const cookie = parseCookie(registration.headers);
  const initialLinks = objectValue(registration.body, 'linked_students');
  assert.ok(Array.isArray(initialLinks));
  assert.equal(initialLinks.length, 0, 'legacy admission number and DOB fields must not link a child during signup');

  const search = await request('/parents/find-child', {
    method: 'POST',
    cookie,
    body: {
      father_name: 'Guardian Example',
      student_name: 'Student Example',
      class_name: 'Grade 9',
      roll_no: '110',
    },
  });
  assert.equal(search.status, 200);
  const matches = objectValue(search.body, 'matches');
  assert.ok(Array.isArray(matches));
  assert.equal(matches.length, 1);
  const candidateId = objectValue(matches[0], 'id');
  assert.equal(candidateId, 'AUTH-PARENT-LINK-STUDENT');

  const rejectedConfirmation = await request('/parents/confirm-link-child', {
    method: 'POST',
    cookie,
    body: {
      student_id: candidateId,
      father_name: 'Guardian Example',
      student_name: 'Student Example',
      class_name: 'Grade 10',
      roll_no: '110',
    },
  });
  assert.equal(rejectedConfirmation.status, 403, 'confirmation must revalidate the submitted class against the live student record');

  const confirmation = await request('/parents/confirm-link-child', {
    method: 'POST',
    cookie,
    body: {
      student_id: candidateId,
      father_name: 'Guardian Example',
      student_name: 'Student Example',
      class_name: 'Grade 9',
      roll_no: '110',
    },
  });
  assert.equal(confirmation.status, 200);
  const linkedStudents = objectValue(confirmation.body, 'linked_students');
  assert.ok(Array.isArray(linkedStudents));
  assert.equal(linkedStudents.length, 1);
  assert.equal(objectValue(linkedStudents[0], 'id'), 'AUTH-PARENT-LINK-STUDENT');

  const legacyEndpoint = await request('/parents/link-student', {
    method: 'POST',
    cookie,
    body: { admission_no: 'SSC-AUTH-2026-9001', dob: '2010-05-15' },
  });
  assert.equal(legacyEndpoint.status, 404);
});


test('password reset email lifecycle works for all five portal roles using supported email transports', async () => {
  const originalFetch = globalThis.fetch;
  const previousApiKey = process.env.RESEND_API_KEY;
  const previousFrom = process.env.RESEND_FROM;
  const previousRecipient = process.env.RESEND_TEST_RECIPIENT;
  const previousFrontendUrl = process.env.FRONTEND_URL;
  const previousRelayUrl = process.env.GMAIL_APPS_SCRIPT_URL;
  const previousRelaySecret = process.env.GMAIL_APPS_SCRIPT_SECRET;
  const providerBodies: Record<string, unknown>[] = [];
  const relayRequests: Record<string, unknown>[] = [];
  const relayUrl = 'https://script.google.com/macros/s/test-deployment-id/exec';
  const relaySecret = 'integration-test-apps-script-relay-secret-2026';

  try {
    process.env.FRONTEND_URL = 'https://school.example.test';

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input) === 'https://api.resend.com/emails') {
        providerBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response(JSON.stringify({ id: 're_test_password_reset' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (String(input) === relayUrl) {
        relayRequests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    for (const [roleIndex, role] of roles.entries()) {
      requestClientIp = `198.51.100.${roleIndex + 1}`;
      const email = 'auth-' + role + '@example.test';
      const usesAppsScript = role === 'parent';

      if (usesAppsScript) {
        process.env.GMAIL_APPS_SCRIPT_URL = relayUrl;
        process.env.GMAIL_APPS_SCRIPT_SECRET = relaySecret;
        delete process.env.RESEND_API_KEY;
        delete process.env.RESEND_FROM;
        delete process.env.RESEND_TEST_RECIPIENT;
      } else {
        delete process.env.GMAIL_APPS_SCRIPT_URL;
        delete process.env.GMAIL_APPS_SCRIPT_SECRET;
        process.env.RESEND_API_KEY = 'integration-test-resend-key';
        process.env.RESEND_FROM = 'Shawan School <noreply@school.example.test>';
        delete process.env.RESEND_TEST_RECIPIENT;
      }

      const loginBeforeReset = await request('/auth/login', {
        method: 'POST',
        forwardedProto: 'https',
        body: { email, password: TEST_PASSWORD },
      });
      assert.equal(loginBeforeReset.status, 200, role + ' should log in before reset');
      const oldSessionCookie = parseCookie(loginBeforeReset.headers);

      const previousProviderCount = providerBodies.length;
      const previousRelayCount = relayRequests.length;
      const forgot = await request('/auth/forgot-password', {
        method: 'POST',
        body: { email: ' ' + email.toUpperCase() + ' ' },
      });
      assert.equal(forgot.status, 200, role + ' should receive the generic reset response');

      let messageText = '';
      if (usesAppsScript) {
        assert.equal(relayRequests.length, previousRelayCount + 1, role + ' reset email should reach the Apps Script relay');
        assert.equal(relayRequests[previousRelayCount]?.to, email);
        assert.equal(relayRequests[previousRelayCount]?.secret, relaySecret);
        messageText = String(relayRequests[previousRelayCount]?.text || '');
      } else {
        assert.equal(providerBodies.length, previousProviderCount + 1, role + ' reset email should reach the mocked Resend API');
        assert.deepEqual(providerBodies[previousProviderCount]?.to, [email]);
        messageText = String(providerBodies[previousProviderCount]?.text || '');
      }

      const tokenMatch = messageText.match(/token=([a-f0-9]{64})/i);
      assert.ok(tokenMatch, role + ' reset email should contain a 64-character token');
      const rawToken = tokenMatch[1] as string;
      const storedHash = createHash('sha256').update(rawToken).digest('hex');
      const storedToken = await PasswordResetTokenModel.findOne({ token_hash: storedHash }).lean();
      assert.ok(storedToken, role + ' should store the token hash');
      assert.equal(storedToken.email, email);
      assert.equal(storedToken.used_at, null);
      assert.ok(storedToken.expires_at.getTime() > Date.now());
      assert.equal(JSON.stringify(storedToken).includes(rawToken), false);

      const verify = await request('/auth/verify-reset-token?token=' + rawToken);
      assert.equal(verify.status, 200, role + ' token should verify');
      assert.equal(objectValue(verify.body, 'valid'), true);

      const confirm = await request('/auth/confirm-reset-password', {
        method: 'POST',
        forwardedProto: 'https',
        body: {
          token: rawToken,
          new_password: 'Reset-Test-Password-2026!',
          confirm_password: 'Reset-Test-Password-2026!',
        },
      });
      assert.equal(confirm.status, 200, role + ' password should reset');
      assert.match(String(objectValue(confirm.body, 'message')), /reset successfully/i);

      const consumedToken = await PasswordResetTokenModel.findOne({ token_hash: storedHash }).lean();
      assert.ok(consumedToken?.used_at, role + ' token must be marked used');

      const reuse = await request('/auth/confirm-reset-password', {
        method: 'POST',
        body: {
          token: rawToken,
          new_password: 'Another-Test-Password-2026!',
          confirm_password: 'Another-Test-Password-2026!',
        },
      });
      assert.equal(reuse.status, 400, role + ' consumed token must not be reusable');

      const oldSession = await request('/auth/me', { cookie: oldSessionCookie });
      assert.equal(oldSession.status, 401, role + ' reset must invalidate existing sessions');

      const oldPasswordLogin = await request('/auth/login', {
        method: 'POST',
        body: { email, password: TEST_PASSWORD },
      });
      assert.equal(oldPasswordLogin.status, 401, role + ' old password must stop working');

      const newPasswordLogin = await request('/auth/login', {
        method: 'POST',
        forwardedProto: 'https',
        body: { email, password: 'Reset-Test-Password-2026!' },
      });
      assert.equal(newPasswordLogin.status, 200, role + ' new password must authenticate');
    }

    assert.equal(providerBodies.length, 4, 'four roles should exercise the mocked Resend provider');
    assert.equal(relayRequests.length, 1, 'the parent role should exercise the mocked Apps Script relay');
  } finally {
    globalThis.fetch = originalFetch;
    requestClientIp = null;
    if (previousApiKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = previousApiKey;
    if (previousFrom === undefined) delete process.env.RESEND_FROM;
    else process.env.RESEND_FROM = previousFrom;
    if (previousRecipient === undefined) delete process.env.RESEND_TEST_RECIPIENT;
    else process.env.RESEND_TEST_RECIPIENT = previousRecipient;
    if (previousFrontendUrl === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = previousFrontendUrl;
    if (previousRelayUrl === undefined) delete process.env.GMAIL_APPS_SCRIPT_URL;
    else process.env.GMAIL_APPS_SCRIPT_URL = previousRelayUrl;
    if (previousRelaySecret === undefined) delete process.env.GMAIL_APPS_SCRIPT_SECRET;
    else process.env.GMAIL_APPS_SCRIPT_SECRET = previousRelaySecret;
  }
});
