import express, { type Response } from 'express';
import mongoose, { type ClientSession } from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { UserModel, StudentModel, TeacherModel, TeacherAssignmentModel, ParentTeacherMeetingModel, AuditLogModel } from './models/index.ts';
import { getTeacherAssignmentScopes } from './teacherHomeworkAccess.ts';
import { isClassAssignedToTeacher } from './classAccess.ts';

export const parentTeacherMeetingsRouter = express.Router();
parentTeacherMeetingsRouter.use((_req,res,next)=>{res.set('Cache-Control','private, no-store');res.set('Vary','Cookie, Authorization');next();});
const clean = (v: unknown, n: number) => String(v ?? '').trim().slice(0, n);
const validDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v + 'T00:00:00Z')) && new Date(v + 'T00:00:00Z').toISOString().slice(0,10) === v;
const validTime = (v: string) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v);
const ready = (res: Response) => { if (mongoose.connection.readyState === 1) return true; res.status(503).json({error:'Meeting scheduler is temporarily unavailable.'}); return false; };

class MeetingOperationError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

async function audit(session: ClientSession, req: AuthenticatedRequest, action: string, id: string, details: string) {
  await AuditLogModel.create([{
    user_id:req.user?.id || 'unknown', user_name:req.user?.name || 'User',
    user_role:req.user?.role || 'unknown', action, target_type:'ParentTeacherMeeting',
    target_id:id, details, timestamp:new Date().toISOString(),
  }], { session });
}

function failure(res: Response, error: any, fallback: string) {
  if (error instanceof MeetingOperationError) return res.status(error.status).json({error:error.message});
  if (error?.code === 11000) return res.status(409).json({error:'This meeting slot is already requested or approved.'});
  return res.status(500).json({error:fallback});
}

async function liveParentStudentFilters(userId:string,session?:ClientSession){
  const parentIdentity:Record<string,unknown>[]=[{record_id:userId}];
  if(mongoose.Types.ObjectId.isValid(userId)&&/^[a-fA-F0-9]{24}$/.test(userId))parentIdentity.push({_id:new mongoose.Types.ObjectId(userId)});
  let parentQuery=UserModel.findOne({$and:[{$or:parentIdentity},{role:'parent',status:'active'}]}).select('record_id linked_id linked_student_ids');
  if(session)parentQuery=parentQuery.session(session);
  const parent=await parentQuery.lean();
  if(!parent)return null;
  const parentIds=Array.from(new Set([userId,String(parent.record_id||''),String(parent._id||'')].filter(Boolean)));
  const linkedIds=Array.from(new Set([
    ...(Array.isArray(parent.linked_student_ids)?parent.linked_student_ids.map(String):[]),
    String(parent.linked_id||''),
  ].map(value=>value.trim()).filter(Boolean)));
  if(!linkedIds.length)return [];
  const studentIdentity:Record<string,unknown>[]=[{record_id:{$in:linkedIds}}];
  const objectIds=linkedIds.filter(id=>mongoose.Types.ObjectId.isValid(id)).map(id=>new mongoose.Types.ObjectId(id));
  if(objectIds.length)studentIdentity.push({_id:{$in:objectIds}});
  return [{$and:[{parent_user_id:{$in:parentIds}},{$or:studentIdentity},{academic_status:'Active'}]}];
}
async function parentStudent(req:AuthenticatedRequest,studentId:string,session?:ClientSession){
  const filters=await liveParentStudentFilters(req.user!.id,session);
  if(!filters||!filters.length)return null;
  const identity:Record<string,unknown>[]=[{record_id:studentId}];
  if(mongoose.Types.ObjectId.isValid(studentId)&&/^[a-fA-F0-9]{24}$/.test(studentId))identity.push({_id:new mongoose.Types.ObjectId(studentId)});
  let query=StudentModel.findOne({$and:[{$or:filters},{$or:identity}]});
  if(session)query=query.session(session);
  return query.lean();
}

async function hasExplicitMeetingAssignment(teacher: { classes: string[] }, teacherIds: string[], className: string, section: string, subject: string, session?: ClientSession) {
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

async function hasActiveTeacherAccount(teacher: any, session?: ClientSession): Promise<boolean> {
  const teacherIds=Array.from(new Set([String(teacher?.record_id||''),String(teacher?._id||'')].filter(Boolean)));
  const userIdentity:Record<string,unknown>[]=[];
  const linkedUserId=String(teacher?.user_id||'').trim();
  if(linkedUserId){
    userIdentity.push({record_id:linkedUserId});
    if(mongoose.Types.ObjectId.isValid(linkedUserId)&&/^[a-fA-F0-9]{24}$/.test(linkedUserId))userIdentity.push({_id:new mongoose.Types.ObjectId(linkedUserId)});
  }
  if(teacherIds.length)userIdentity.push({linked_id:{$in:teacherIds}});
  if(!userIdentity.length)return false;
  let query=UserModel.findOne({$and:[{$or:userIdentity},{role:'teacher'},{status:'active'}]}).select('_id');
  if(session)query=query.session(session);
  return Boolean(await query.lean());
}

async function resolveTeacher(req: AuthenticatedRequest, session?: ClientSession) {
  const rawId = String(req.user?.id || '').trim();
  if (!rawId) return null;
  const userIdentity: Record<string, unknown>[] = [{ record_id: rawId }];
  if (mongoose.Types.ObjectId.isValid(rawId) && /^[a-fA-F0-9]{24}$/.test(rawId)) {
    userIdentity.push({ _id: new mongoose.Types.ObjectId(rawId) });
  }
  const userQuery = UserModel.findOne({ $or: userIdentity, role: 'teacher', status: 'active' });
  const liveUser = await (session ? userQuery.session(session) : userQuery).lean();
  if (!liveUser) return null;

  const userIds = Array.from(new Set([String(liveUser.record_id || ''), String(liveUser._id || '')].filter(Boolean)));
  let teacherQuery = userIds.length ? TeacherModel.findOne({ user_id: { $in: userIds }, status: 'Active' }) : null;
  let doc = teacherQuery ? await (session ? teacherQuery.session(session) : teacherQuery).lean() : null;

  const liveLinkedId = String(liveUser.linked_id || '').trim();
  if (!doc && liveLinkedId) {
    const linkedIdentity: Record<string, unknown>[] = [{ record_id: liveLinkedId }];
    if (mongoose.Types.ObjectId.isValid(liveLinkedId) && /^[a-fA-F0-9]{24}$/.test(liveLinkedId)) {
      linkedIdentity.push({ _id: new mongoose.Types.ObjectId(liveLinkedId) });
    }
    const linkedQuery = TeacherModel.findOne({ $or: linkedIdentity, status: 'Active' });
    const linkedTeacher = await (session ? linkedQuery.session(session) : linkedQuery).lean();
    if (linkedTeacher && (!linkedTeacher.user_id || userIds.includes(String(linkedTeacher.user_id)))) doc = linkedTeacher;
  }
  if (!doc && liveUser.email) {
    const emailQuery = TeacherModel.findOne({ email: String(liveUser.email).trim().toLowerCase(), status: 'Active' });
    const emailTeacher = await (session ? emailQuery.session(session) : emailQuery).lean();
    if (emailTeacher && (!emailTeacher.user_id || userIds.includes(String(emailTeacher.user_id)))) doc = emailTeacher;
  }
  if (!doc) return null;
  const id = String(doc.record_id || doc._id);
  const ids = Array.from(new Set([id, String(doc._id || ''), ...userIds].filter(Boolean)));
  return { id, ids, name: String(doc.name || ''), subject: String(doc.subject || ''), classes: Array.isArray(doc.classes) ? doc.classes.map(String) : [] };
}

parentTeacherMeetingsRouter.get('/parent/teachers', authenticateToken, requireExactRole(['parent']), async (req: AuthenticatedRequest,res: Response) => {
  if (!ready(res)) return;
  const studentId = clean(req.query.student_id,100);
  if (!studentId) return res.status(400).json({error:'A linked student is required.'});
  try {
    const student = await parentStudent(req,studentId);
    if (!student) return res.status(404).json({error:'Linked student not found.'});
    const assignments = await TeacherAssignmentModel.find({class_name:student.class_name,section:student.section}).select('teacher_id subject').lean();
    const ids = Array.from(new Set(assignments.map(a=>String(a.teacher_id)).filter(Boolean)));
    const teachers = await TeacherModel.find({status:'Active', $or: ids.flatMap(id=>[{record_id:id},{user_id:id},...(mongoose.Types.ObjectId.isValid(id)&&/^[a-fA-F0-9]{24}$/.test(id)?[{_id:new mongoose.Types.ObjectId(id)}]:[])])}).select('record_id name subject user_id _id').limit(100).lean();
    const activeTeachers=await Promise.all(teachers.map(async teacher=>await hasActiveTeacherAccount(teacher)?teacher:null));
    const result = activeTeachers.filter(Boolean).flatMap((t:any) => {
      const canonicalId=String(t.record_id || t._id);
      const teacherAliases=[canonicalId,String(t.user_id||''),String(t._id||'')].filter(Boolean);
      const subjects=Array.from(new Set(assignments.filter(a=>teacherAliases.includes(String(a.teacher_id))).map(a=>String(a.subject||t.subject||'')).filter(Boolean)));
      return subjects.map(subject=>({id:canonicalId,name:String(t.name||''),subject}));
    });
    return res.json({teachers:result});
  } catch { return res.status(500).json({error:'Unable to load assigned teachers.'}); }
});

parentTeacherMeetingsRouter.get('/parent/meetings', authenticateToken, requireExactRole(['parent']), async (req: AuthenticatedRequest,res: Response) => {
  if (!ready(res)) return;
  try {
    const filters=await liveParentStudentFilters(req.user!.id);
    if(filters===null)return res.status(403).json({error:'An active parent account is required.'});
    let ids:string[]=[];
    if(filters.length){
      const children=await StudentModel.find({$or:filters}).select('record_id').lean();
      ids=children.map(student=>String(student.record_id||(student as any)._id));
    }
    const rows=await ParentTeacherMeetingModel.find({student_id:{$in:ids},parent_user_id:req.user!.id})
      .sort({meeting_date:-1,meeting_time:-1}).limit(200).lean();
    return res.json({meetings:rows});
  } catch { return res.status(500).json({error:'Unable to load meeting requests.'}); }
});

parentTeacherMeetingsRouter.post('/parent/meetings', authenticateToken, requireExactRole(['parent']), async (req: AuthenticatedRequest,res: Response) => {
  if (!ready(res)) return;
  const studentId=clean(req.body?.student_id,100), teacherId=clean(req.body?.teacher_id,100), subject=clean(req.body?.subject,100);
  const date=clean(req.body?.meeting_date,10), time=clean(req.body?.meeting_time,5), topic=clean(req.body?.topic,160), message=clean(req.body?.parent_message,1200);
  if (!studentId || !teacherId || !subject || !validDate(date) || !validTime(time) || !topic) return res.status(400).json({error:'Student, assigned teacher, valid future date/time and meeting topic are required.'});
  const pakistanParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date());
  const pakistanNow: Record<string, string> = {};
  for (const part of pakistanParts) if (part.type !== 'literal') pakistanNow[part.type] = part.value;
  const today = `${pakistanNow.year}-${pakistanNow.month}-${pakistanNow.day}`;
  const currentTime = `${pakistanNow.hour}:${pakistanNow.minute}`;
  if (date < today || (date === today && time <= currentTime)) return res.status(400).json({error:'Please choose a future meeting time.'});
  const session = await mongoose.startSession();
  try {
    const meetingId='meeting_'+crypto.randomUUID();
    let meeting: any = null;
    await session.withTransaction(async () => {
      const student=await parentStudent(req,studentId,session);
      if (!student) throw new MeetingOperationError(403,'You can only request meetings for your linked children.');
      const teacherDoc=await TeacherModel.findOne({$or:[{record_id:teacherId},...(mongoose.Types.ObjectId.isValid(teacherId)?[{_id:teacherId}]:[])],status:'Active'}).session(session).lean();
      if (!teacherDoc) throw new MeetingOperationError(404,'Assigned teacher not found.');
      if (!await hasActiveTeacherAccount(teacherDoc,session)) throw new MeetingOperationError(404,'An active linked teacher account is required for meeting requests.');
      const resolvedId=String(teacherDoc.record_id || teacherDoc._id);
      const allowed=await hasExplicitMeetingAssignment({classes:Array.isArray(teacherDoc.classes)?teacherDoc.classes.map(String):[]},Array.from(new Set([resolvedId,String(teacherDoc._id||''),String(teacherDoc.user_id||'')].filter(Boolean))),String(student.class_name),String(student.section),subject,session);
      if (!allowed) throw new MeetingOperationError(403,'Selected teacher is not assigned to this child and subject.');
      const conflict=await ParentTeacherMeetingModel.findOne({teacher_id:resolvedId,meeting_date:date,meeting_time:time,status:'Approved'}).session(session).select('_id').lean();
      if (conflict) throw new MeetingOperationError(409,'This teacher already has an approved meeting at that time. Please choose another slot.');
      const canonicalStudentId=String(student.record_id||student._id);
      const duplicate=await ParentTeacherMeetingModel.findOne({parent_user_id:req.user!.id,student_id:canonicalStudentId,meeting_date:date,meeting_time:time,status:{$in:['Requested','Approved']}}).session(session).select('_id').lean();
      if (duplicate) throw new MeetingOperationError(409,'A meeting request already exists for this child at that time.');
      const created=await ParentTeacherMeetingModel.create([{
        meeting_id:meetingId,student_id:canonicalStudentId,student_name:String(student.full_name),
        class_name:String(student.class_name),section:String(student.section),parent_user_id:req.user!.id,
        parent_name:req.user!.name,teacher_id:resolvedId,teacher_name:String(teacherDoc.name||''),
        subject,meeting_date:date,meeting_time:time,topic,parent_message:message,status:'Requested',
      }],{session});
      meeting=created[0];
      await audit(session,req,'Requested parent-teacher meeting',meetingId,String(student.full_name)+' · '+date+' '+time);
    });
    return res.status(201).json({success:true,meeting});
  } catch (error: any) {
    return failure(res,error,'Unable to create meeting request. No changes were committed.');
  } finally { await session.endSession(); }
});

parentTeacherMeetingsRouter.patch('/parent/meetings/:id/cancel', authenticateToken, requireExactRole(['parent']), async (req: AuthenticatedRequest,res: Response) => {
  if (!ready(res)) return;
  const session = await mongoose.startSession();
  try {
    let row: any = null;
    await session.withTransaction(async () => {
      const current=await ParentTeacherMeetingModel.findOne({meeting_id:clean(req.params.id,120),parent_user_id:req.user!.id,status:'Requested'}).session(session);
      if(!current)throw new MeetingOperationError(409,'Only a pending meeting request can be cancelled.');
      const student=await parentStudent(req,current.student_id,session);
      if(!student)throw new MeetingOperationError(403,'You no longer have access to this student record.');
      row=await ParentTeacherMeetingModel.findOneAndUpdate(
        {meeting_id:current.meeting_id,parent_user_id:req.user!.id,status:'Requested'},
        {$set:{status:'Cancelled'}},{new:true,session},
      );
      if(!row)throw new MeetingOperationError(409,'This meeting request has already changed.');
      await audit(session,req,'Cancelled parent-teacher meeting',row.meeting_id,'Parent cancelled request');
    });
    return res.json({success:true,meeting:row});
  } catch (error: any) {
    return failure(res,error,'Unable to cancel meeting request. No changes were committed.');
  } finally { await session.endSession(); }
});

parentTeacherMeetingsRouter.get('/teacher/meetings', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest,res: Response) => {
  if (!ready(res)) return;
  try {
    const teacher=await resolveTeacher(req);
    if (!teacher) return res.status(403).json({error:'An active linked teacher profile is required.'});
    const candidates=await ParentTeacherMeetingModel.find({teacher_id:teacher.id}).sort({meeting_date:1,meeting_time:1}).limit(300).lean();
    const teacherIds = teacher.ids;
    const rows=[];
    for (const row of candidates) {
      if (await hasExplicitMeetingAssignment(teacher,teacherIds,row.class_name,row.section,row.subject)) rows.push(row);
    }
    return res.json({meetings:rows});
  } catch { return res.status(500).json({error:'Unable to load meeting requests.'}); }
});

parentTeacherMeetingsRouter.patch('/teacher/meetings/:id', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest,res: Response) => {
  if (!ready(res)) return;
  const status=clean(req.body?.status,20), response=clean(req.body?.teacher_response,1000);
  if (!['Approved','Rejected','Completed'].includes(status)) return res.status(400).json({error:'Invalid meeting status.'});
  const session = await mongoose.startSession();
  try {
    let row: any = null;
    await session.withTransaction(async () => {
      const teacher=await resolveTeacher(req,session);
      if (!teacher) throw new MeetingOperationError(403,'An active linked teacher profile is required.');
      const current=await ParentTeacherMeetingModel.findOne({meeting_id:clean(req.params.id,120),teacher_id:teacher.id}).session(session);
      if (!current) throw new MeetingOperationError(404,'Meeting request not found.');
      const teacherIds = teacher.ids;
      if (!await hasExplicitMeetingAssignment(teacher,teacherIds,current.class_name,current.section,current.subject,session)) throw new MeetingOperationError(403,'Your teaching assignment no longer permits this meeting.');
      const expectedStatus=status==='Completed'?'Approved':'Requested';
      if (current.status!==expectedStatus) throw new MeetingOperationError(409,'This request has already been changed and can no longer be updated.');
      if (status==='Approved') {
        const conflict=await ParentTeacherMeetingModel.findOne({meeting_id:{$ne:current.meeting_id},teacher_id:teacher.id,meeting_date:current.meeting_date,meeting_time:current.meeting_time,status:'Approved'}).session(session).select('_id').lean();
        if (conflict) throw new MeetingOperationError(409,'Another meeting is already approved for this time.');
      }
      row=await ParentTeacherMeetingModel.findOneAndUpdate(
        {meeting_id:current.meeting_id,teacher_id:teacher.id,status:expectedStatus},
        {$set:{status,teacher_response:response}},
        {new:true,session},
      );
      if (!row) throw new MeetingOperationError(409,'This request has already been changed.');
      await audit(session,req,'Updated parent-teacher meeting',row.meeting_id,status+(response?' · '+response:''));
    });
    return res.json({success:true,meeting:row});
  } catch (error: any) {
    return failure(res,error,'Unable to update meeting request. No changes were committed.');
  } finally { await session.endSession(); }
});
