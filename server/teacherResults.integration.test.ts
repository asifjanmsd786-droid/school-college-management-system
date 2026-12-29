import assert from 'node:assert/strict';
import test, { before, after } from 'node:test';
import type { Server } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import mongoose from 'mongoose';
import { router } from './routes.ts';
import { generateToken } from './auth.ts';
import { UserModel } from './models/User.ts';
import { StudentModel } from './models/Student.ts';
import { TeacherModel } from './models/Teacher.ts';
import { TeacherAssignmentModel } from './models/TeacherAssignment.ts';
import { ClassModel } from './models/Class.ts';
import { ExamModel } from './models/Exam.ts';
import { ResultModel } from './models/Result.ts';
import { FeeModel } from './models/Fee.ts';
import { AttendanceModel } from './models/Attendance.ts';
import { AuditLogModel } from './models/AuditLog.ts';
import { StoredDocumentModel } from './models/StoredDocument.ts';

const TEST_DATABASE_NAME = `school_mgmt_teacher_results_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: Server | null = null;
let baseUrl = '';

function token(user: { id: string; email: string; role: 'student' | 'teacher'; name: string; linked_id: string }) {
  return generateToken({ ...user, linked_student_ids: [] });
}

async function request(path: string, auth: string, init: { method?: string; body?: unknown } = {}) {
  const response = await fetch(baseUrl + path, {
    method: init.method || 'GET',
    headers: { Authorization: 'Bearer ' + auth, ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const raw = await response.text();
  let body: unknown = null;
  try { body = raw ? JSON.parse(raw) as unknown : null; } catch { body = raw; }
  return { status: response.status, body };
}

before(async () => {
  if (!mongoUri) throw new Error('MONGODB_TEST_URI is required for the real MongoDB integration suite.');
  const parsed = new URL(mongoUri);
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || parsed.pathname.replace(/^\//, '') !== 'school_management_integration_test') {
    throw new Error('Teacher result tests may only use the isolated localhost integration database. Refusing any other MongoDB target.');
  }
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error('A dedicated test JWT_SECRET is required.');
  parsed.pathname = `/${TEST_DATABASE_NAME}`;
  await mongoose.connect(parsed.toString());
  await Promise.all([
    UserModel.init(), StudentModel.init(), TeacherModel.init(), TeacherAssignmentModel.init(),
    ClassModel.init(), ExamModel.init(), ResultModel.init(), FeeModel.init(), AttendanceModel.init(), AuditLogModel.init(), StoredDocumentModel.init(),
  ]);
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
  if (mongoose.connection.readyState === 1) await mongoose.disconnect();
});

test('teacher update republishes an existing result so the student can see the saved marks', async () => {
  const teacherUser = await UserModel.create({
    record_id: 'TR-TEACHER-USER', email: 'teacher-results@example.test', password_hash: 'integration-only',
    name: 'Mr Usman', role: 'teacher', status: 'active', linked_id: 'TR-TEACHER',
  });
  const studentUser = await UserModel.create({
    record_id: 'TR-STUDENT-USER', email: 'student-results@example.test', password_hash: 'integration-only',
    name: 'Ali Raza', role: 'student', status: 'active', linked_id: 'TR-STUDENT',
  });
  await ClassModel.create({ record_id: 'TR-CLASS', name: 'Class 10th' });
  await TeacherModel.create({
    record_id: 'TR-TEACHER', user_id: teacherUser.record_id, name: 'Mr Usman', subject: 'English',
    classes: ['Class 10th'], status: 'Active',
  });
  await TeacherAssignmentModel.create({
    record_id: 'TR-ASSIGNMENT', teacher_id: 'TR-TEACHER', teacher_name: 'Mr Usman',
    class_name: 'Class 10th', section: 'A', subject: 'English', academic_session: '2026-2027',
  });
  const student = await StudentModel.create({
    record_id: 'TR-STUDENT', user_id: studentUser.record_id, admission_no: 'TR-ADM-109', roll_no: '109',
    full_name: 'Ali Raza', father_name: 'Kamran Khan', gender: 'Male', class_name: 'Class 10th',
    section: 'A', academic_status: 'Active',
  });
  await ExamModel.create({
    record_id: 'TR-EXAM', title: 'Re Board (2026-2027)', term: 'Re Board',
    academic_year: '2026-2027', start_date: '2026-12-01', end_date: '2026-12-10',
    classes: ['Class 10th'], status: 'Completed',
  });
  await ResultModel.create({
    record_id: 'TR-RESULT', exam_id: 'TR-EXAM', exam_title: 'Re Board (2026-2027)',
    student_id: student.record_id, student_name: student.full_name, class_name: student.class_name,
    section: 'A', subjects: [{ subject_name: 'English', total_marks: 100, obtained_marks: 50, grade: 'C' }],
    total_marks: 100, obtained_marks: 50, percentage: 50, overall_grade: 'C',
    published: false,
  });

  const teacherToken = token({
    id: teacherUser.record_id!, email: teacherUser.email!, role: 'teacher',
    name: teacherUser.name, linked_id: 'TR-TEACHER',
  });
  const studentToken = token({
    id: studentUser.record_id!, email: studentUser.email!, role: 'student',
    name: studentUser.name, linked_id: 'TR-STUDENT',
  });

  const saveResponse = await request('/teacher/results', teacherToken, {
    method: 'POST',
    body: {
      exam_id: 'TR-EXAM', exam_title: 'Re Board (2026-2027)', student_id: 'TR-STUDENT',
      subject_name: 'English', total_marks: 100, obtained_marks: 56, remarks: 'Updated by teacher',
    },
  });
  assert.equal(saveResponse.status, 200);
  const saveBody = saveResponse.body as { result?: { published?: boolean; obtained_marks?: number } };
  assert.equal(saveBody.result?.published, true);
  assert.equal(saveBody.result?.obtained_marks, 56);

  const studentResponse = await request('/results', studentToken);
  assert.equal(studentResponse.status, 200);
  const studentResults = studentResponse.body as Array<{ id: string; obtained_marks: number; published: boolean }>;
  assert.equal(studentResults.length, 1);
  assert.equal(studentResults[0].id, 'TR-RESULT');
  assert.equal(studentResults[0].obtained_marks, 56);
  assert.equal(studentResults[0].published, true);
});

test('student attendance reads the student record by user ID when the legacy linked ID is stale', async () => {
  const studentUser = await UserModel.create({
    record_id: 'TR-ATT-USER', email: 'student-attendance@example.test', password_hash: 'integration-only',
    name: 'Ali Raza', role: 'student', status: 'active', linked_id: 'TR-OLD-LINK',
  });
  const student = await StudentModel.create({
    record_id: 'TR-ATT-STUDENT', user_id: studentUser.record_id, admission_no: 'TR-ATT-ADM-109',
    roll_no: 'TR-ATT-109', full_name: 'Ali Raza', father_name: 'Kamran Khan', gender: 'Male',
    class_name: 'Class 10th', section: 'A', academic_status: 'Active',
  });
  await AttendanceModel.create({
    record_id: 'TR-ATT-RECORD', student_id: student.record_id, student_name: student.full_name,
    class_name: student.class_name, section: 'A', date: '2026-12-24', status: 'Present',
    marked_by: 'Mr Usman',
  });

  const studentToken = token({
    id: studentUser.record_id!, email: studentUser.email!, role: 'student',
    name: studentUser.name, linked_id: 'TR-OLD-LINK',
  });

  const listResponse = await request('/attendance', studentToken);
  assert.equal(listResponse.status, 200);
  const attendanceRows = listResponse.body as Array<{ student_id: string; status: string }>;
  assert.equal(attendanceRows.length, 1);
  assert.equal(attendanceRows[0].student_id, 'TR-ATT-STUDENT');
  assert.equal(attendanceRows[0].status, 'Present');

  const summaryResponse = await request('/attendance/student/TR-ATT-STUDENT', studentToken);
  assert.equal(summaryResponse.status, 200);
  const summaryBody = summaryResponse.body as { summary?: { total?: number }; records?: Array<{ student_id: string }> };
  assert.equal(summaryBody.summary?.total, 1);
  assert.equal(summaryBody.records?.[0]?.student_id, 'TR-ATT-STUDENT');
});

 
test('student fees and results resolve the canonical student record when linked_id is stale', async () => {
  const studentUser = await UserModel.create({
    record_id: 'TR-STALE-USER', email: 'student-stale-link@example.test', password_hash: 'integration-only',
    name: 'Ali Raza', role: 'student', status: 'active', linked_id: 'TR-STALE-OLD',
  });
  const student = await StudentModel.create({
    record_id: 'TR-STALE-STUDENT', user_id: studentUser.record_id, admission_no: 'TR-STALE-ADM-110',
    roll_no: 'TR-STALE-110', full_name: 'Ali Raza', father_name: 'Kamran Khan', gender: 'Male',
    class_name: 'Class 10th', section: 'A', academic_status: 'Active',
  });
  await FeeModel.create({
    voucher_id: 'TR-STALE-FEE', student_id: student.record_id, student_name: student.full_name,
    class_name: student.class_name, fee_month: 'December', year: 2026, tuition_fee: 2500,
    admission_fee: 0, other_charges: 0, total_amount: 2500, paid_amount: 0, pending_amount: 2500,
    due_date: '2026-12-31', status: 'Unpaid', payment_history: [], refund_history: [],
  });
  await ResultModel.create({
    record_id: 'TR-STALE-RESULT', exam_id: 'TR-STALE-EXAM', exam_title: 'Term Test',
    student_id: student.record_id, student_name: student.full_name, class_name: student.class_name,
    section: 'A', subjects: [{ subject_name: 'English', total_marks: 100, obtained_marks: 75, grade: 'B' }],
    total_marks: 100, obtained_marks: 75, percentage: 75, overall_grade: 'B', published: true,
  });

  const studentToken = token({
    id: studentUser.record_id!, email: studentUser.email!, role: 'student',
    name: studentUser.name, linked_id: 'TR-STALE-OLD',
  });

  const feesResponse = await request('/fees', studentToken);
  assert.equal(feesResponse.status, 200);
  const fees = feesResponse.body as Array<{ id: string; student_id: string; pending_amount: number }>;
  assert.equal(fees.length, 1);
  assert.equal(fees[0].id, 'TR-STALE-FEE');
  assert.equal(fees[0].student_id, 'TR-STALE-STUDENT');
  assert.equal(fees[0].pending_amount, 2500);

  const resultsResponse = await request('/results', studentToken);
  assert.equal(resultsResponse.status, 200);
  const results = resultsResponse.body as Array<{ id: string; student_id: string; obtained_marks: number }>;
  assert.equal(results.length, 1);
  assert.equal(results[0].id, 'TR-STALE-RESULT');
  assert.equal(results[0].student_id, 'TR-STALE-STUDENT');
  assert.equal(results[0].obtained_marks, 75);
});


test('student can read their private document when linked_id is stale but user_id link is valid', async () => {
  const studentUser = await UserModel.create({
    record_id: 'TR-DOC-STALE-USER', email: 'student-doc-stale@example.test', password_hash: 'integration-only',
    name: 'Ali Raza', role: 'student', status: 'active', linked_id: 'TR-DOC-OLD-LINK',
  });
  const student = await StudentModel.create({
    record_id: 'TR-DOC-STALE-STUDENT', user_id: studentUser.record_id, admission_no: 'TR-DOC-ADM-111',
    roll_no: 'TR-DOC-111', full_name: 'Ali Raza', father_name: 'Kamran Khan', gender: 'Male',
    class_name: 'Class 10th', section: 'A', academic_status: 'Active',
  });
  const filename = 'stale_link_document.pdf';
  const documentRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'shawan-document-test-'));
  const privateDir = path.join(documentRoot, 'private');
  fs.mkdirSync(privateDir, { recursive: true });
  const documentBytes = Buffer.from('%PDF-1.4 integration test document');
  fs.writeFileSync(path.join(privateDir, filename), documentBytes);
  const previousUploadStorageDir = process.env.UPLOAD_STORAGE_DIR;
  process.env.UPLOAD_STORAGE_DIR = documentRoot;

  try {
    await StoredDocumentModel.create({
      filename, original_name: 'receipt.pdf', mime_type: 'application/pdf',
      size_bytes: documentBytes.length, visibility: 'private', category: 'student_document',
      uploaded_by_user_id: studentUser.record_id, uploaded_by_role: 'student',
      student_id: student.record_id, storage_backend: 'local_fs', relative_path: 'private/' + filename,
    });

    const studentToken = token({
      id: studentUser.record_id!, email: studentUser.email!, role: 'student',
      name: studentUser.name, linked_id: 'TR-DOC-OLD-LINK',
    });
    const response = await request('/documents/' + filename, studentToken);
    assert.equal(response.status, 200);
    assert.equal(response.body, documentBytes.toString());
  } finally {
    if (previousUploadStorageDir === undefined) delete process.env.UPLOAD_STORAGE_DIR;
    else process.env.UPLOAD_STORAGE_DIR = previousUploadStorageDir;
    fs.rmSync(documentRoot, { recursive: true, force: true });
  }
});
