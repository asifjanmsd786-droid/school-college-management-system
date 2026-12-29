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
import { StoredDocumentModel } from './models/StoredDocument.ts';
import { AuditLogModel } from './models/AuditLog.ts';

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


test('student access rejects a valid linked_id that belongs to another student', async () => {
  const studentUser = await UserModel.create({
    record_id: 'TR-CROSS-OWN-USER', email: 'cross-own@example.test', password_hash: 'integration-only',
    name: 'Own Student', role: 'student', status: 'active', linked_id: 'TR-CROSS-VICTIM',
  });
  const victimUser = await UserModel.create({
    record_id: 'TR-CROSS-VICTIM-USER', email: 'cross-victim@example.test', password_hash: 'integration-only',
    name: 'Other Student', role: 'student', status: 'active', linked_id: 'TR-CROSS-VICTIM',
  });
  const ownStudent = await StudentModel.create({
    record_id: 'TR-CROSS-OWN', user_id: studentUser.record_id, admission_no: 'TR-CROSS-OWN-ADM',
    roll_no: 'TR-CROSS-OWN-ROLL', full_name: 'Own Student', father_name: 'Parent One', gender: 'Male',
    class_name: 'Class 10th', section: 'A', academic_status: 'Active',
  });
  const victimStudent = await StudentModel.create({
    record_id: 'TR-CROSS-VICTIM', user_id: victimUser.record_id, admission_no: 'TR-CROSS-VICTIM-ADM',
    roll_no: 'TR-CROSS-VICTIM-ROLL', full_name: 'Other Student', father_name: 'Parent Two', gender: 'Male',
    class_name: 'Class 10th', section: 'A', academic_status: 'Active',
  });

  await AttendanceModel.create([
    {
      record_id: 'TR-CROSS-OWN-ATT', student_id: ownStudent.record_id, student_name: ownStudent.full_name,
      class_name: ownStudent.class_name, section: 'A', date: '2026-12-29', status: 'Present', marked_by: 'Admin',
    },
    {
      record_id: 'TR-CROSS-VICTIM-ATT', student_id: victimStudent.record_id, student_name: victimStudent.full_name,
      class_name: victimStudent.class_name, section: 'A', date: '2026-12-29', status: 'Absent', marked_by: 'Admin',
    },
  ]);
  await FeeModel.create([
    {
      voucher_id: 'TR-CROSS-OWN-FEE', student_id: ownStudent.record_id, student_name: ownStudent.full_name,
      class_name: ownStudent.class_name, fee_month: 'December', year: 2026, tuition_fee: 1000,
      admission_fee: 0, other_charges: 0, total_amount: 1000, paid_amount: 0, pending_amount: 1000,
      due_date: '2026-12-31', status: 'Unpaid', payment_history: [], refund_history: [],
    },
    {
      voucher_id: 'TR-CROSS-VICTIM-FEE', student_id: victimStudent.record_id, student_name: victimStudent.full_name,
      class_name: victimStudent.class_name, fee_month: 'December', year: 2026, tuition_fee: 2000,
      admission_fee: 0, other_charges: 0, total_amount: 2000, paid_amount: 0, pending_amount: 2000,
      due_date: '2026-12-31', status: 'Unpaid', payment_history: [], refund_history: [],
    },
  ]);
  await ResultModel.create([
    {
      record_id: 'TR-CROSS-OWN-RESULT', exam_id: 'TR-CROSS-EXAM', exam_title: 'Term Test',
      student_id: ownStudent.record_id, student_name: ownStudent.full_name, class_name: ownStudent.class_name,
      section: 'A', subjects: [{ subject_name: 'English', total_marks: 100, obtained_marks: 70, grade: 'B' }],
      total_marks: 100, obtained_marks: 70, percentage: 70, overall_grade: 'B', published: true,
    },
    {
      record_id: 'TR-CROSS-VICTIM-RESULT', exam_id: 'TR-CROSS-EXAM', exam_title: 'Term Test',
      student_id: victimStudent.record_id, student_name: victimStudent.full_name, class_name: victimStudent.class_name,
      section: 'A', subjects: [{ subject_name: 'English', total_marks: 100, obtained_marks: 95, grade: 'A+' }],
      total_marks: 100, obtained_marks: 95, percentage: 95, overall_grade: 'A+', published: true,
    },
  ]);

  const documentRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'shawan-cross-link-test-'));
  const privateDir = path.join(documentRoot, 'private');
  fs.mkdirSync(privateDir, { recursive: true });
  const filename = 'cross_link_private.pdf';
  const documentBytes = Buffer.from('%PDF-1.4 cross-link isolation test');
  fs.writeFileSync(path.join(privateDir, filename), documentBytes);
  const previousUploadStorageDir = process.env.UPLOAD_STORAGE_DIR;
  process.env.UPLOAD_STORAGE_DIR = documentRoot;

  try {
    await StoredDocumentModel.create({
      filename, original_name: 'other-student.pdf', mime_type: 'application/pdf',
      size_bytes: documentBytes.length, visibility: 'private', category: 'student_document',
      uploaded_by_user_id: victimUser.record_id, uploaded_by_role: 'student',
      student_id: victimStudent.record_id, storage_backend: 'local_fs', relative_path: 'private/' + filename,
    });

    const studentToken = token({
      id: studentUser.record_id!, email: studentUser.email!, role: 'student',
      name: studentUser.name, linked_id: victimStudent.record_id,
    });

    const meResponse = await request('/auth/me', studentToken);
    assert.equal(meResponse.status, 200);
    const meBody = meResponse.body as { studentProfile?: { id: string } };
    assert.equal(meBody.studentProfile?.id, ownStudent.record_id);

    const studentListResponse = await request('/students', studentToken);
    assert.equal(studentListResponse.status, 200);
    const visibleStudents = studentListResponse.body as Array<{ id: string }>;
    assert.deepEqual(visibleStudents.map(student => student.id), [ownStudent.record_id]);

    const victimProfileResponse = await request('/students/' + victimStudent.record_id, studentToken);
    assert.equal(victimProfileResponse.status, 403);

    const ownProfileResponse = await request('/students/' + ownStudent.record_id, studentToken);
    assert.equal(ownProfileResponse.status, 200);

    const updateProfileResponse = await request('/student/profile', studentToken, {
      method: 'PUT',
      body: { profile_image: 'https://example.test/student-profile.png' },
    });
    assert.equal(updateProfileResponse.status, 200);

    const attendanceResponse = await request('/attendance', studentToken);
    assert.equal(attendanceResponse.status, 200);
    const attendanceRows = attendanceResponse.body as Array<{ student_id: string }>;
    assert.deepEqual(attendanceRows.map(row => row.student_id), [ownStudent.record_id]);

    const victimAttendanceResponse = await request('/attendance/student/' + victimStudent.record_id, studentToken);
    assert.equal(victimAttendanceResponse.status, 403);

    const feesResponse = await request('/fees', studentToken);
    assert.equal(feesResponse.status, 200);
    const fees = feesResponse.body as Array<{ id: string }>;
    assert.deepEqual(fees.map(fee => fee.id), ['TR-CROSS-OWN-FEE']);

    const resultsResponse = await request('/results', studentToken);
    assert.equal(resultsResponse.status, 200);
    const results = resultsResponse.body as Array<{ id: string }>;
    assert.deepEqual(results.map(result => result.id), ['TR-CROSS-OWN-RESULT']);

    const uploadResponse = await request('/upload', studentToken, {
      method: 'POST',
      body: {
        filename: 'other-student.pdf',
        student_id: victimStudent.record_id,
        dataUrl: 'data:application/pdf;base64,' + documentBytes.toString('base64'),
      },
    });
    assert.equal(uploadResponse.status, 403);

    const documentResponse = await request('/documents/' + filename, studentToken);
    assert.equal(documentResponse.status, 403);
  } finally {
    if (previousUploadStorageDir === undefined) delete process.env.UPLOAD_STORAGE_DIR;
    else process.env.UPLOAD_STORAGE_DIR = previousUploadStorageDir;
    fs.rmSync(documentRoot, { recursive: true, force: true });
  }
});
