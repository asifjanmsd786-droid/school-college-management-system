import express, { type Response } from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { TeacherModel, LessonPlanModel, AuditLogModel } from './models/index.ts';
import { canAssignTeacherHomework } from './teacherHomeworkAccess.ts';

export const teacherLessonPlannerRouter = express.Router();
teacherLessonPlannerRouter.use(authenticateToken, requireExactRole(['teacher']));
const clean = (value: unknown, max: number) => String(value ?? '').trim().slice(0, max);
const validDate = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00.000Z');
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};
async function resolveTeacher(req: AuthenticatedRequest) {
  const ids = [req.user?.id, req.user?.linked_id].filter((v): v is string => Boolean(v));
  const clauses: Record<string, unknown>[] = ids.flatMap(id => [{ user_id: id }, { record_id: id }]);
  if (req.user?.linked_id && mongoose.Types.ObjectId.isValid(req.user.linked_id)) clauses.push({ _id: req.user.linked_id });
  if (!clauses.length) return null;
  const teacher = await TeacherModel.findOne({ $or: clauses, status: 'Active' }).lean();
  if (!teacher) return null;
  const id = String(teacher.record_id || teacher._id);
  return { id, name: String(teacher.name || ''), subject: String(teacher.subject || ''), classes: Array.isArray(teacher.classes) ? teacher.classes.map(String) : [] };
}
async function audit(req: AuthenticatedRequest, action: string, planId: string, details: string) {
  await AuditLogModel.create({ user_id: req.user?.id || 'unknown', user_name: req.user?.name || 'Teacher', user_role: 'teacher', action, target_type: 'LessonPlan', target_id: planId, details, timestamp: new Date().toISOString() });
}
function dbReady(res: Response) {
  if (mongoose.connection.readyState === 1) return true;
  res.status(503).json({ error: 'Lesson planner is temporarily unavailable because the database is offline.' });
  return false;
}

teacherLessonPlannerRouter.get('/', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  try {
    const teacher = await resolveTeacher(req);
    if (!teacher) return res.status(403).json({ error: 'An active linked teacher profile is required.' });
    const plans = await LessonPlanModel.find({ teacher_id: teacher.id }).sort({ lesson_date: -1, created_at: -1 }).limit(500).lean();
    return res.json({ plans });
  } catch { return res.status(500).json({ error: 'Unable to load lesson plans.' }); }
});

teacherLessonPlannerRouter.post('/', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  const className = clean(req.body?.class_name, 120), section = clean(req.body?.section, 60), subject = clean(req.body?.subject, 120);
  const lessonDate = clean(req.body?.lesson_date, 10), topic = clean(req.body?.topic, 180);
  const duration = Number(req.body?.duration_minutes ?? 40);
  const objectives = clean(req.body?.learning_objectives, 2000), materials = clean(req.body?.teaching_materials, 1000);
  const activities = clean(req.body?.activities, 3000), homework = clean(req.body?.homework, 1000);
  if (!className || !section || !subject || !validDate(lessonDate) || !topic || !Number.isSafeInteger(duration) || duration < 5 || duration > 240) {
    return res.status(400).json({ error: 'Class, section, subject, valid lesson date, topic and duration (5–240 minutes) are required.' });
  }
  try {
    const teacher = await resolveTeacher(req);
    if (!teacher) return res.status(403).json({ error: 'An active linked teacher profile is required.' });
    const teacherIds = Array.from(new Set([teacher.id, req.user?.id, req.user?.linked_id].filter((v): v is string => Boolean(v))));
    const allowed = await canAssignTeacherHomework(teacher, teacherIds, className, section, subject);
    if (!allowed) return res.status(403).json({ error: 'You may only plan lessons for your assigned class, section and subject.' });
    const plan = await LessonPlanModel.create({
      plan_id: 'lesson_' + crypto.randomUUID(), teacher_id: teacher.id, teacher_name: teacher.name,
      class_name: className, section, subject, lesson_date: lessonDate, topic,
      learning_objectives: objectives, teaching_materials: materials, activities, homework,
      duration_minutes: duration, status: 'Draft',
    });
    await audit(req, 'Created lesson plan', plan.plan_id, className + ' · ' + subject + ' · ' + topic);
    return res.status(201).json({ success: true, plan });
  } catch { return res.status(500).json({ error: 'Unable to create lesson plan.' }); }
});

teacherLessonPlannerRouter.patch('/:id', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  const planId = clean(req.params.id, 100), status = String(req.body?.status || '');
  if (!planId || !['Draft', 'Planned', 'Taught'].includes(status)) return res.status(400).json({ error: 'A valid lesson plan and status are required.' });
  try {
    const teacher = await resolveTeacher(req);
    if (!teacher) return res.status(403).json({ error: 'An active linked teacher profile is required.' });
    const plan = await LessonPlanModel.findOne({ plan_id: planId, teacher_id: teacher.id });
    if (!plan) return res.status(404).json({ error: 'Lesson plan not found.' });
    if (status === 'Taught' && plan.lesson_date > new Date().toISOString().slice(0, 10)) return res.status(400).json({ error: 'A future lesson cannot be marked as taught.' });
    const teacherIds = Array.from(new Set([teacher.id, req.user?.id, req.user?.linked_id].filter((v): v is string => Boolean(v))));
    if (!await canAssignTeacherHomework(teacher, teacherIds, plan.class_name, plan.section, plan.subject)) return res.status(403).json({ error: 'Your teaching assignment no longer permits this lesson plan.' });
    plan.status = status as 'Draft' | 'Planned' | 'Taught';
    await plan.save();
    await audit(req, 'Updated lesson plan status', plan.plan_id, plan.status);
    return res.json({ success: true, plan });
  } catch { return res.status(500).json({ error: 'Unable to update lesson plan.' }); }
});
