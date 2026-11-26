import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import { examIncidentRouter } from './examIncidentRoutes.ts';
import { generateToken } from './auth.ts';
import { UserModel } from './models/User.ts';
import { ExamSeatingPlanModel } from './models/ExamSeatingPlan.ts';
import { ExamIncidentModel } from './models/ExamIncident.ts';
import { AuditLogModel } from './models/AuditLog.ts';

const BASE_DATABASE = 'school_management_integration_test';
const DATABASE = `school_mgmt_it_exam_incidents_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: any;
let baseUrl = '';

const token = (id: string, role: 'super_admin' | 'teacher') =>
  generateToken({ id, email: id + '@example.test', role, name: 'Test Admin', linked_student_ids: [] });

async function call(path: string, auth: string, method = 'GET', body?: unknown) {
  const response = await fetch(baseUrl + path, {
    method,
    headers: { Authorization: 'Bearer ' + auth, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const raw = await response.text();
  let data: any;
  try { data = JSON.parse(raw); } catch { data = raw; }
  return { status: response.status, body: data };
}

before(async () => {
  if (!mongoUri) throw new Error('MONGODB_TEST_URI required');
  const parsed = new URL(mongoUri);
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || parsed.pathname.slice(1) !== BASE_DATABASE) {
    throw new Error('Refusing non-local integration database');
  }
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error('Dedicated test JWT_SECRET required');
  parsed.pathname = '/' + DATABASE;
  await mongoose.connect(parsed.toString());
  await mongoose.connection.db!.dropDatabase();
  await Promise.all([UserModel.init(), ExamSeatingPlanModel.init(), ExamIncidentModel.init(), AuditLogModel.init()]);
  await ExamIncidentModel.createIndexes();

  const app = express();
  app.use(express.json());
  app.use(examIncidentRouter);
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  baseUrl = 'http://127.0.0.1:' + server.address().port;
});

after(async () => {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.db!.dropDatabase();
    await mongoose.disconnect();
  }
});

test('exam incidents are admin-only, roster-validated, and audit writes roll back both create and review', async () => {
  const admin = await UserModel.create({
    record_id: 'INC-ADMIN', email: 'inc.admin@example.test', password_hash: 'test',
    name: 'Admin', role: 'super_admin', status: 'active',
  });
  const teacher = await UserModel.create({
    record_id: 'INC-TEACHER', email: 'inc.teacher@example.test', password_hash: 'test',
    name: 'Teacher', role: 'teacher', status: 'active',
  });
  const adminToken = token(admin.record_id!, 'super_admin');
  const teacherToken = token(teacher.record_id!, 'teacher');
  await ExamSeatingPlanModel.create({
    plan_id: 'INC-PLAN', exam_id: 'INC-EXAM', exam_title: 'Annual Exam',
    exam_date: '2026-11-18', session: 'Morning', class_name: 'Class 8',
    section: 'A', room: 'Hall A', capacity: 2,
    seats: [{ student_id: 'INC-STU-1', student_name: 'Student One', roll_no: '01', seat_number: '1' }],
  });

  assert.equal((await call('/admin/exam-incidents', teacherToken)).status, 403);
  const invalidRoster = await call('/admin/exam-incidents', adminToken, 'POST', {
    plan_id: 'INC-PLAN', category: 'Malpractice', severity: 'High',
    title: 'Cheating', description: 'Student had unauthorized notes', involved_student_id: 'NOT-IN-PLAN',
  });
  assert.equal(invalidRoster.status, 400);

  const originalAuditCreate = (AuditLogModel as any).create;
  (AuditLogModel as any).create = async () => { throw new Error('simulated incident create audit failure'); };
  try {
    const failedCreate = await call('/admin/exam-incidents', adminToken, 'POST', {
      plan_id: 'INC-PLAN', category: 'Malpractice', severity: 'High',
      title: 'Audit failure', description: 'This incident must roll back with its audit event.',
      involved_student_id: 'INC-STU-1',
    });
    assert.equal(failedCreate.status, 500);
  } finally {
    (AuditLogModel as any).create = originalAuditCreate;
  }
  assert.equal(await ExamIncidentModel.countDocuments({ plan_id: 'INC-PLAN' }), 0);
  assert.equal(await AuditLogModel.countDocuments({ target_type: 'ExamIncident' }), 0);

  const created = await call('/admin/exam-incidents', adminToken, 'POST', {
    plan_id: 'INC-PLAN', category: 'Malpractice', severity: 'High',
    title: 'Suspected cheating', description: 'Unauthorized notes were found during the examination.',
    involved_student_id: 'INC-STU-1',
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.incident.involved_student_name, 'Student One');
  assert.equal(await ExamIncidentModel.countDocuments({ plan_id: 'INC-PLAN' }), 1);
  assert.equal(await AuditLogModel.countDocuments({ target_type: 'ExamIncident', action: 'Reported exam incident' }), 1);

  const badResolve = await call('/admin/exam-incidents/' + created.body.incident.incident_id + '/review', adminToken, 'PATCH', { status: 'Resolved' });
  assert.equal(badResolve.status, 400);

  (AuditLogModel as any).create = async () => { throw new Error('simulated incident review audit failure'); };
  try {
    const failedReview = await call('/admin/exam-incidents/' + created.body.incident.incident_id + '/review', adminToken, 'PATCH', {
      status: 'Resolved', resolution_note: 'Review should roll back when audit fails.',
    });
    assert.equal(failedReview.status, 500);
  } finally {
    (AuditLogModel as any).create = originalAuditCreate;
  }
  assert.equal((await ExamIncidentModel.findOne({ incident_id: created.body.incident.incident_id }).lean())?.status, 'Open');
  assert.equal(await AuditLogModel.countDocuments({ target_type: 'ExamIncident', action: 'Reviewed exam incident' }), 0);

  const reviewed = await call('/admin/exam-incidents/' + created.body.incident.incident_id + '/review', adminToken, 'PATCH', {
    status: 'Resolved', resolution_note: 'Reviewed CCTV and invigilator statement.',
  });
  assert.equal(reviewed.status, 200, JSON.stringify(reviewed.body));
  assert.equal(reviewed.body.incident.status, 'Resolved');
  assert.equal((await call('/admin/exam-incidents', adminToken)).body.incidents.length, 1);
  assert.equal(await AuditLogModel.countDocuments({ target_type: 'ExamIncident', action: 'Reviewed exam incident' }), 1);
});
