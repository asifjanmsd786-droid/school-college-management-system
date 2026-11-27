import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import { router } from './routes.ts';
import { generateToken } from './auth.ts';
import { UserModel } from './models/User.ts';
import { TeacherModel } from './models/Teacher.ts';
import { TeacherAssignmentModel } from './models/TeacherAssignment.ts';
import { LessonPlanModel } from './models/LessonPlan.ts';
import { AuditLogModel } from './models/AuditLog.ts';

const BASE_TEST_DATABASE_NAME = 'school_management_integration_test';
const TEST_DATABASE_NAME = `school_mgmt_it_lesson_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: any;
let baseUrl = '';

function token(user: { id: string; email: string; role: 'teacher' | 'parent'; name: string; linked_id?: string }) {
  return generateToken({ ...user, linked_student_ids: [] });
}

async function request(path: string, auth: string, init: { method?: string; body?: unknown } = {}) {
  const response = await fetch(baseUrl + path, {
    method: init.method || 'GET',
    headers: { Authorization: 'Bearer ' + auth, ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const raw = await response.text();
  let body: any = null;
  try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
  return { status: response.status, body, cacheControl: response.headers.get('cache-control') || '' };
}

before(async () => {
  if (!mongoUri) throw new Error('MONGODB_TEST_URI is required for the real MongoDB integration suite.');
  const parsed = new URL(mongoUri);
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || parsed.pathname.replace(/^\//, '') !== BASE_TEST_DATABASE_NAME) {
    throw new Error('Lesson planner tests may only use the isolated localhost integration database. Refusing any other MongoDB target.');
  }
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error('A dedicated test JWT_SECRET is required.');
  parsed.pathname = '/' + TEST_DATABASE_NAME;
  await mongoose.connect(parsed.toString());
  // Reset only this process-scoped disposable database before creating test indexes.
  await mongoose.connection.db!.dropDatabase();
  await Promise.all([UserModel.init(), TeacherModel.init(), TeacherAssignmentModel.init(), LessonPlanModel.init(), AuditLogModel.init()]);
  await LessonPlanModel.createIndexes();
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
    // Drop only this process-scoped lesson-planner test database.
    await mongoose.connection.db!.dropDatabase();
    await mongoose.disconnect();
  }
});

test('real MongoDB: teacher lesson plan ownership, assignment scope, validation, future status rules and audit logging', async () => {
  const teacherUser = await UserModel.create({
    record_id: 'LESSON-TEACHER-USER', email: 'lesson-teacher@example.test', password_hash: 'integration-only',
    name: 'Lesson Teacher', role: 'teacher', status: 'active', linked_id: 'LESSON-TEACHER',
  });
  const otherTeacherUser = await UserModel.create({
    record_id: 'LESSON-OTHER-USER', email: 'lesson-other@example.test', password_hash: 'integration-only',
    name: 'Other Teacher', role: 'teacher', status: 'active', linked_id: 'LESSON-OTHER',
  });
  const legacyTeacherUser = await UserModel.create({
    record_id: 'LESSON-LEGACY-USER', email: 'lesson-legacy@example.test', password_hash: 'integration-only',
    name: 'Legacy Teacher', role: 'teacher', status: 'active',
  });
  const classOnlyTeacherUser = await UserModel.create({
    record_id: 'LESSON-CLASS-ONLY-USER', email: 'lesson-class-only@example.test', password_hash: 'integration-only',
    name: 'Class Only Teacher', role: 'teacher', status: 'active', linked_id: 'LESSON-CLASS-ONLY',
  });
  const parentUser = await UserModel.create({
    record_id: 'LESSON-PARENT-USER', email: 'lesson-parent@example.test', password_hash: 'integration-only',
    name: 'Parent User', role: 'parent', status: 'active',
  });
  await TeacherModel.create([
    { record_id: 'LESSON-TEACHER', user_id: teacherUser.record_id, name: 'Lesson Teacher', subject: 'Math', classes: ['Class 5'], status: 'Active' },
    { record_id: 'LESSON-OTHER', user_id: otherTeacherUser.record_id, name: 'Other Teacher', subject: 'Math', classes: ['Class 9'], status: 'Active' },
    { record_id: 'LESSON-LEGACY', email: 'lesson-legacy@example.test', name: 'Legacy Teacher', subject: 'Science', classes: ['Class 7'], status: 'Active' },
    { record_id: 'LESSON-CLASS-ONLY', user_id: 'LESSON-CLASS-ONLY-USER', name: 'Class Only Teacher', subject: 'Math', classes: ['Class 5'], status: 'Active' },
  ]);
  await TeacherAssignmentModel.create({
    teacher_id: 'LESSON-TEACHER', teacher_name: 'Lesson Teacher', class_name: 'Class 5',
    section: 'A', subject: 'Math', academic_session: '2026-2027', assigned_date: '2026-11-01',
  });
  await TeacherAssignmentModel.create({
    teacher_id: 'LESSON-LEGACY', teacher_name: 'Legacy Teacher', class_name: 'Class 7',
    section: 'A', subject: 'Science', academic_session: '2026-2027', assigned_date: '2026-11-01',
  });

  const teacherToken = token({ id: teacherUser.record_id!, email: teacherUser.email, role: 'teacher', name: teacherUser.name, linked_id: 'LESSON-TEACHER' });
  const staleTeacherToken = token({ id: teacherUser.record_id!, email: teacherUser.email, role: 'teacher', name: teacherUser.name, linked_id: 'LESSON-OTHER' });
  const otherTeacherToken = token({ id: otherTeacherUser.record_id!, email: otherTeacherUser.email, role: 'teacher', name: otherTeacherUser.name, linked_id: 'LESSON-OTHER' });
  const legacyTeacherToken = token({ id: legacyTeacherUser.record_id!, email: legacyTeacherUser.email, role: 'teacher', name: legacyTeacherUser.name });
  const classOnlyTeacherToken = token({ id: classOnlyTeacherUser.record_id!, email: classOnlyTeacherUser.email, role: 'teacher', name: classOnlyTeacherUser.name, linked_id: 'LESSON-CLASS-ONLY' });
  const parentToken = token({ id: parentUser.record_id!, email: parentUser.email, role: 'parent', name: parentUser.name });

  const future = new Date();
  future.setUTCDate(future.getUTCDate() + 10);
  const futureDate = future.toISOString().slice(0, 10);
  const past = new Date();
  past.setUTCDate(past.getUTCDate() - 1);
  const pastDate = past.toISOString().slice(0, 10);
  const payload = (lessonDate: string, topic: string, extra: Record<string, unknown> = {}) => ({
    class_name: 'Class 5', section: 'A', subject: 'Math', lesson_date: lessonDate,
    topic, duration_minutes: 40, ...extra,
  });

  const legacyPlan=await request('/teacher/lesson-plans',legacyTeacherToken,{method:'POST',body:{...payload(futureDate,'Legacy email-linked lesson',{class_name:'Class 7',subject:'Science'})}});
  assert.equal(legacyPlan.status,201,'Legacy email-linked teacher profiles should resolve using the selected live account email.');
  const parentBlocked = await request('/teacher/lesson-plans', parentToken);
  assert.equal(parentBlocked.status, 403);
  const invalidDuration = await request('/teacher/lesson-plans', teacherToken, { method: 'POST', body: payload(futureDate, 'Invalid duration', { duration_minutes: 241 }) });
  assert.equal(invalidDuration.status, 400);
  const wrongAssignment = await request('/teacher/lesson-plans', teacherToken, { method: 'POST', body: payload(futureDate, 'Wrong section', { section: 'B' }) });
  assert.equal(wrongAssignment.status, 403);
  const classOnlyPlan = await request('/teacher/lesson-plans', classOnlyTeacherToken, { method: 'POST', body: payload(futureDate, 'No explicit assignment') });
  assert.equal(classOnlyPlan.status, 403, 'A class-only teacher profile without a live section/subject assignment must not authorize lesson planning.');
  const wrongSubject = await request('/teacher/lesson-plans', teacherToken, { method: 'POST', body: payload(futureDate, 'Wrong subject', { subject: 'Physics' }) });
  assert.equal(wrongSubject.status, 403);
  const staleLinkWrongClass = await request('/teacher/lesson-plans', staleTeacherToken, { method: 'POST', body: payload(futureDate, 'Stale link wrong class', { class_name: 'Class 9', section: 'B' }) });
  assert.equal(staleLinkWrongClass.status, 403);

  const originalAuditCreate=(AuditLogModel as any).create;
  (AuditLogModel as any).create=async()=>{throw new Error('simulated lesson plan creation audit failure');};
  try{
    const failedCreate=await request('/teacher/lesson-plans',teacherToken,{method:'POST',body:payload(futureDate,'Audit rollback lesson')});
    assert.equal(failedCreate.status,500);
  }finally{(AuditLogModel as any).create=originalAuditCreate;}
  assert.equal(await LessonPlanModel.countDocuments({topic:'Audit rollback lesson'}),0,'Failed audit must roll back lesson creation.');

  const futurePlan = await request('/teacher/lesson-plans', staleTeacherToken, {
    method: 'POST',
    body: payload(futureDate, 'Future algebra lesson', { learning_objectives: 'Solve linear equations', activities: 'Guided practice', homework: 'Exercise 2' }),
  });
  assert.equal(futurePlan.status, 201, JSON.stringify(futurePlan.body));
  assert.equal(futurePlan.body.plan.status, 'Draft');

  const futureTaught = await request('/teacher/lesson-plans/' + futurePlan.body.plan.plan_id, teacherToken, { method: 'PATCH', body: { status: 'Taught' } });
  assert.equal(futureTaught.status, 400);
  const planned = await request('/teacher/lesson-plans/' + futurePlan.body.plan.plan_id, staleTeacherToken, { method: 'PATCH', body: { status: 'Planned' } });
  assert.equal(planned.status, 200, JSON.stringify(planned.body));
  assert.equal(planned.body.plan.status, 'Planned');

  const otherTeacherCannotUpdate = await request('/teacher/lesson-plans/' + futurePlan.body.plan.plan_id, otherTeacherToken, { method: 'PATCH', body: { status: 'Draft' } });
  assert.equal(otherTeacherCannotUpdate.status, 404);
  const ownPlans = await request('/teacher/lesson-plans', staleTeacherToken);
  assert.equal(ownPlans.status, 200);
  assert.match(ownPlans.cacheControl,/no-store/i);
  assert.ok(ownPlans.body.plans.every((plan: any) => plan.teacher_id === 'LESSON-TEACHER'));

  const pastPlan = await request('/teacher/lesson-plans', teacherToken, { method: 'POST', body: payload(pastDate, 'Completed history lesson') });
  assert.equal(pastPlan.status, 201, JSON.stringify(pastPlan.body));
  const pastPlanned = await request('/teacher/lesson-plans/' + pastPlan.body.plan.plan_id, teacherToken, { method: 'PATCH', body: { status: 'Planned' } });
  assert.equal(pastPlanned.status, 200, JSON.stringify(pastPlanned.body));
  const taught = await request('/teacher/lesson-plans/' + pastPlan.body.plan.plan_id, teacherToken, { method: 'PATCH', body: { status: 'Taught' } });
  assert.equal(taught.status, 200, JSON.stringify(taught.body));
  assert.equal(taught.body.plan.status, 'Taught');

  const reverseTransition = await request('/teacher/lesson-plans/' + futurePlan.body.plan.plan_id, teacherToken, { method: 'PATCH', body: { status: 'Draft' } });
  assert.equal(reverseTransition.status,409);

  const auditStatusPlan=await request('/teacher/lesson-plans',teacherToken,{method:'POST',body:payload(futureDate,'Audit rollback status')});
  assert.equal(auditStatusPlan.status,201);
  (AuditLogModel as any).create=async()=>{throw new Error('simulated lesson plan status audit failure');};
  try{
    const failedStatus=await request('/teacher/lesson-plans/'+auditStatusPlan.body.plan.plan_id,teacherToken,{method:'PATCH',body:{status:'Planned'}});
    assert.equal(failedStatus.status,500);
  }finally{(AuditLogModel as any).create=originalAuditCreate;}
  const unchangedPlan=await LessonPlanModel.findOne({plan_id:auditStatusPlan.body.plan.plan_id}).lean();
  assert.equal(unchangedPlan?.status,'Draft','Failed status audit must roll back the lesson transition.');

  // A change to the teacher's assigned classes must revoke further writes to an existing plan.
  await TeacherModel.updateOne({ record_id: 'LESSON-TEACHER' }, { $set: { classes: ['Class 6'] } });
  const revokedAssignmentUpdate = await request('/teacher/lesson-plans/' + futurePlan.body.plan.plan_id, staleTeacherToken, { method: 'PATCH', body: { status: 'Draft' } });
  assert.equal(revokedAssignmentUpdate.status, 403);

  const audits = await AuditLogModel.find({ target_type: 'LessonPlan' }).lean();
  assert.ok(audits.some(row => row.action === 'Created lesson plan'));
  assert.ok(audits.some(row => row.action === 'Updated lesson plan status' && row.target_id === futurePlan.body.plan.plan_id));
});
