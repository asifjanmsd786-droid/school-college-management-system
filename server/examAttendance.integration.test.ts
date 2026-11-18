import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import { examAttendanceRouter } from './examAttendanceRoutes.ts';
import { generateToken } from './auth.ts';
import { UserModel } from './models/User.ts';
import { TeacherModel } from './models/Teacher.ts';
import { ExamSeatingPlanModel } from './models/ExamSeatingPlan.ts';
import { ExamAttendanceModel } from './models/ExamAttendance.ts';

const DB = 'school_management_integration_test', uri = process.env.MONGODB_TEST_URI || '';
let server: any, base = '';
const token = (id: string, role: 'super_admin' | 'teacher') => generateToken({ id, email: id + '@example.test', role, name: 'Test', linked_student_ids: [] });
async function call(path: string, t: string, method = 'GET', body?: unknown) {
  const r = await fetch(base + path, { method, headers: { Authorization: 'Bearer ' + t, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const raw = await r.text(); let data: any; try { data = JSON.parse(raw); } catch { data = raw; } return { status: r.status, body: data };
}
before(async () => {
  if (!uri) throw new Error('MONGODB_TEST_URI required');
  const u = new URL(uri);
  if (!['127.0.0.1', 'localhost'].includes(u.hostname) || u.pathname.slice(1) !== DB) throw new Error('Refusing non-local integration database');
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error('Dedicated test JWT_SECRET required');
  await mongoose.connect(uri); await mongoose.connection.db!.dropDatabase();
  const app = express(); app.use(express.json()); app.use(examAttendanceRouter);
  server = app.listen(0, '127.0.0.1'); await new Promise<void>(r => server.once('listening', r)); base = 'http://127.0.0.1:' + server.address().port;
});
after(async () => {
  if (server) await new Promise<void>(r => server.close(() => r()));
  if (mongoose.connection.readyState === 1) await mongoose.connection.db!.dropDatabase();
  await mongoose.disconnect();
});
test('exam attendance requires admin, complete seating roster and active invigilators', async () => {
  const admin = await UserModel.create({ record_id: 'ATT-ADMIN', email: 'att.admin@example.test', password_hash: 'test', name: 'Admin', role: 'super_admin', status: 'active' });
  const teacherUser = await UserModel.create({ record_id: 'ATT-TEACHER-USER', email: 'att.teacher.user@example.test', password_hash: 'test', name: 'Teacher User', role: 'teacher', status: 'active' });
  const teacher = await TeacherModel.create({ record_id: 'ATT-TEACHER', name: 'Invigilator One', subject: 'Science', status: 'Active' });
  const a = token(admin.record_id!, 'super_admin'), t = token(teacherUser.record_id!, 'teacher');
  await ExamSeatingPlanModel.create({ plan_id: 'ATT-PLAN-1', exam_id: 'ATT-EXAM', exam_title: 'Annual Exam', exam_date: '2026-11-18', session: 'Morning', class_name: 'Class 8', section: 'A', room: 'Hall A', capacity: 2, seats: [{ student_id: 'ATT-STU-1', student_name: 'Student One', roll_no: '01', seat_number: '1' }, { student_id: 'ATT-STU-2', student_name: 'Student Two', roll_no: '02', seat_number: '2' }] });
  assert.equal((await call('/admin/exam-attendance', t)).status, 403);
  const bad = await call('/admin/exam-attendance/ATT-PLAN-1', a, 'PUT', { invigilator_ids: ['ATT-TEACHER'], marks: [{ student_id: 'ATT-STU-1', status: 'Present' }] });
  assert.equal(bad.status, 400);
  const saved = await call('/admin/exam-attendance/ATT-PLAN-1', a, 'PUT', { invigilator_ids: [teacher.record_id], marks: [{ student_id: 'ATT-STU-1', status: 'Present' }, { student_id: 'ATT-STU-2', status: 'Absent', note: 'Not present at roll call' }] });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.record.marks.length, 2);
  assert.equal(saved.body.record.invigilators[0].teacher_name, 'Invigilator One');
  assert.equal((await call('/admin/exam-attendance', a)).body.records.length, 1);
  assert.equal(await ExamAttendanceModel.countDocuments({ plan_id: 'ATT-PLAN-1' }), 1);
  await ExamSeatingPlanModel.create({ plan_id: 'ATT-PLAN-2', exam_id: 'ATT-EXAM', exam_title: 'Annual Exam', exam_date: '2026-11-18', session: 'Morning', class_name: 'Class 9', section: 'A', room: 'Hall B', capacity: 1, seats: [{ student_id: 'ATT-STU-3', student_name: 'Student Three', roll_no: '03', seat_number: '1' }] });
  const dutyClash = await call('/admin/exam-attendance/ATT-PLAN-2', a, 'PUT', { invigilator_ids: [teacher.record_id], marks: [{ student_id: 'ATT-STU-3', status: 'Present' }] });
  assert.equal(dutyClash.status, 409);
  assert.match(dutyClash.body.error, /already assigned/i);
});
