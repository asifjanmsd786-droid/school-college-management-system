import express, { type Response } from 'express';
import mongoose, { type ClientSession } from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { UserModel, TeacherModel, LessonPlanModel, AuditLogModel } from './models/index.ts';
import { getTeacherAssignmentScopes } from './teacherHomeworkAccess.ts';
import { isClassAssignedToTeacher } from './classAccess.ts';

export const teacherLessonPlannerRouter = express.Router();
teacherLessonPlannerRouter.use((_req,res,next)=>{res.set('Cache-Control','private, no-store');res.set('Vary','Cookie, Authorization');next();});
teacherLessonPlannerRouter.use(authenticateToken, requireExactRole(['teacher']));
const clean = (value: unknown, max: number) => String(value ?? '').trim().slice(0, max);
const validDate = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00.000Z');
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};
async function hasExplicitLessonAssignment(teacher: { classes: string[] }, teacherIds: string[], className: string, section: string, subject: string, session?: ClientSession) {
  const targetSection = String(section || '').trim().replace(/^section\s+/i, '').toLowerCase();
  const targetSubject = String(subject || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!targetSection || !targetSubject || !isClassAssignedToTeacher(teacher.classes || [], className)) return false;
  const scopes = await getTeacherAssignmentScopes(teacherIds, session);
  return scopes.some(scope => {
    const assignedSection = String(scope.section || '').trim().replace(/^section\s+/i, '').toLowerCase();
    const assignedSubject = String(scope.subject || '').trim().toLowerCase().replace(/\s+/g, ' ');
    return isClassAssignedToTeacher([scope.class_name], className) &&
      assignedSection === targetSection && assignedSubject === targetSubject;
  });
}

async function resolveTeacher(req: AuthenticatedRequest, session?: ClientSession) {
  const rawId = String(req.user?.id || '').trim();
  if (!rawId) return null;
  const userClauses: Record<string, unknown>[] = [{ record_id: rawId }];
  if (mongoose.Types.ObjectId.isValid(rawId) && /^[a-fA-F0-9]{24}$/.test(rawId)) {
    userClauses.push({ _id: new mongoose.Types.ObjectId(rawId) });
  }
  const userQuery = UserModel.findOne(userClauses.length === 1 ? userClauses[0] : { $or: userClauses }).select('record_id linked_id email role status');
  const liveUser = await (session ? userQuery.session(session) : userQuery).lean();
  if (!liveUser || liveUser.role !== 'teacher' || liveUser.status !== 'active') return null;

  const userIds = Array.from(new Set([rawId, String(liveUser.record_id || ''), String(liveUser._id || '')].filter(Boolean)));
  let teacherQuery = userIds.length
    ? TeacherModel.findOne({ user_id: { $in: userIds }, status: 'Active' })
    : null;
  let teacher = teacherQuery
    ? await (session ? teacherQuery.session(session) : teacherQuery).lean()
    : null;

  // Fall back to the live account link only for legacy profiles without user_id.
  const liveLinkedId = String(liveUser.linked_id || '').trim();
  if (!teacher && liveLinkedId) {
    const linkedClauses: Record<string, unknown>[] = [{ record_id: liveLinkedId }];
    if (mongoose.Types.ObjectId.isValid(liveLinkedId) && /^[a-fA-F0-9]{24}$/.test(liveLinkedId)) {
      linkedClauses.push({ _id: new mongoose.Types.ObjectId(liveLinkedId) });
    }
    const linkedQuery = TeacherModel.findOne({ $or: linkedClauses, status: 'Active' });
    const linkedTeacher = await (session ? linkedQuery.session(session) : linkedQuery).lean();
    if (linkedTeacher && (!linkedTeacher.user_id || userIds.includes(String(linkedTeacher.user_id)))) {
      teacher = linkedTeacher;
    }
  }

  if (!teacher && liveUser.email) {
    const emailQuery = TeacherModel.findOne({ email: String(liveUser.email).trim().toLowerCase(), status: 'Active' });
    const emailTeacher = await (session ? emailQuery.session(session) : emailQuery).lean();
    if (emailTeacher && (!emailTeacher.user_id || userIds.includes(String(emailTeacher.user_id)))) {
      teacher = emailTeacher;
    }
  }
  if (!teacher) return null;

  const id = String(teacher.record_id || teacher._id);
  const ids = Array.from(new Set([id, String(teacher._id || ''), ...userIds].filter(Boolean)));
  return {
    id,
    ids,
    name: String(teacher.name || ''),
    subject: String(teacher.subject || ''),
    classes: Array.isArray(teacher.classes) ? teacher.classes.map(String) : [],
  };
}
async function audit(session:ClientSession,req:AuthenticatedRequest,action:string,planId:string,details:string){
  await AuditLogModel.create([{user_id:req.user?.id||'unknown',user_name:req.user?.name||'Teacher',user_role:'teacher',action,target_type:'LessonPlan',target_id:planId,details,timestamp:new Date().toISOString()}],{session});
}
const pakistanToday=()=>{
  const parts=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Karachi',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
  const values=Object.fromEntries(parts.map(part=>[part.type,part.value]));
  return values.year+'-'+values.month+'-'+values.day;
};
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
  const session=await mongoose.startSession();
  try{
    let plan:any=null;
    await session.withTransaction(async()=>{
      const teacher=await resolveTeacher(req,session);
      if(!teacher)throw Object.assign(new Error('An active linked teacher profile is required.'),{status:403});
      const teacherIds = teacher.ids;
      const allowed=await hasExplicitLessonAssignment(teacher,teacherIds,className,section,subject,session);
      if(!allowed)throw Object.assign(new Error('You may only plan lessons for your assigned class, section and subject.'),{status:403});
      const created=await LessonPlanModel.create([{
        plan_id:'lesson_'+crypto.randomUUID(),teacher_id:teacher.id,teacher_name:teacher.name,
        class_name:className,section,subject,lesson_date:lessonDate,topic,
        learning_objectives:objectives,teaching_materials:materials,activities,homework,
        duration_minutes:duration,status:'Draft',
      }],{session});
      plan=created[0];
      await audit(session,req,'Created lesson plan',plan.plan_id,className+' · '+subject+' · '+topic);
    });
    return res.status(201).json({success:true,plan});
  }catch(error:any){
    if(error?.status)return res.status(error.status).json({error:error.message});
    if(error?.code===11000)return res.status(409).json({error:'A matching lesson plan already exists.'});
    return res.status(500).json({error:'Unable to create lesson plan. No changes were committed.'});
  }finally{await session.endSession();}
});

teacherLessonPlannerRouter.patch('/:id', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  const planId = clean(req.params.id, 100), status = String(req.body?.status || '');
  if (!planId || !['Draft', 'Planned', 'Taught'].includes(status)) return res.status(400).json({ error: 'A valid lesson plan and status are required.' });
  const session=await mongoose.startSession();
  try{
    let updated:any=null;
    await session.withTransaction(async()=>{
      const teacher=await resolveTeacher(req,session);
      if(!teacher)throw Object.assign(new Error('An active linked teacher profile is required.'),{status:403});
      const current=await LessonPlanModel.findOne({plan_id:planId,teacher_id:teacher.id}).session(session);
      if(!current)throw Object.assign(new Error('Lesson plan not found.'),{status:404});
      const teacherIds = teacher.ids;
      if(!await hasExplicitLessonAssignment(teacher,teacherIds,current.class_name,current.section,current.subject,session))throw Object.assign(new Error('Your teaching assignment no longer permits this lesson plan.'),{status:403});
      if(status==='Taught'&&current.lesson_date>pakistanToday())throw Object.assign(new Error('A future lesson cannot be marked as taught.'),{status:400});
      const transitions:Record<string,string[]>={Draft:['Planned'],Planned:['Taught'],Taught:[]};
      if(!transitions[current.status]?.includes(status))throw Object.assign(new Error('This lesson status transition is not allowed.'),{status:409});
      updated=await LessonPlanModel.findOneAndUpdate(
        {plan_id:planId,teacher_id:teacher.id,status:current.status},
        {$set:{status}},
        {new:true,session},
      );
      if(!updated)throw Object.assign(new Error('This lesson plan has already changed. Refresh and try again.'),{status:409});
      await audit(session,req,'Updated lesson plan status',updated.plan_id,updated.status);
    });
    return res.json({success:true,plan:updated});
  }catch(error:any){
    if(error?.status)return res.status(error.status).json({error:error.message});
    return res.status(500).json({error:'Unable to update lesson plan. No changes were committed.'});
  }finally{await session.endSession();}
});
