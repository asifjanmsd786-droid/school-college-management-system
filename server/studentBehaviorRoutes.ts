import express, { type Response } from 'express';
import mongoose, { type ClientSession } from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { UserModel, StudentModel, TeacherModel, StudentBehaviorRecordModel, AuditLogModel } from './models/index.ts';
import { getTeacherAssignmentScopes, isTeacherAssignedToClassSection } from './teacherHomeworkAccess.ts';

export const studentBehaviorRouter = express.Router();
studentBehaviorRouter.use((_req,res,next)=>{res.set('Cache-Control','private, no-store');res.set('Vary','Cookie, Authorization');next();});
const clean = (value: unknown, max: number) => String(value ?? '').trim().slice(0, max);
const categories = ['Merit', 'Discipline'] as const;
const types = ['Achievement','Leadership','GoodConduct','Improvement','Warning','Misconduct','Bullying','Other'] as const;
const severities = ['Low','Medium','High'] as const;
const schoolToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value + 'T00:00:00Z')) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value && value <= schoolToday();
const dbReady = (res: Response) => { if (mongoose.connection.readyState === 1) return true; res.status(503).json({ error: 'Student behavior records are temporarily unavailable.' }); return false; };

class BehaviorOperationError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
async function audit(session: ClientSession, req: AuthenticatedRequest, action: string, id: string, details: string) {
  await AuditLogModel.create([{
    user_id: req.user?.id || 'unknown', user_name: req.user?.name || 'User',
    user_role: req.user?.role || 'unknown', action, target_type: 'StudentBehaviorRecord',
    target_id: id, details, timestamp: new Date().toISOString(),
  }], { session });
}
function failure(res: Response, error: any, fallback: string) {
  if (error instanceof BehaviorOperationError) return res.status(error.status).json({ error: error.message });
  return res.status(500).json({ error: fallback });
}
async function findStudent(rawId: string, session?: ClientSession) {
  const clauses: Record<string, unknown>[] = [{ record_id: rawId }, { admission_no: rawId }];
  if (mongoose.Types.ObjectId.isValid(rawId) && /^[a-fA-F0-9]{24}$/.test(rawId)) clauses.push({ _id: new mongoose.Types.ObjectId(rawId) });
  let query = StudentModel.findOne({ $and: [{ $or: clauses }, { academic_status: 'Active' }] }).select('record_id full_name class_name section user_id parent_user_id');
  if (session) query = query.session(session);
  return query.lean();
}
async function findLiveUserById(userId: string, allowedRoles: string[], session?: ClientSession) {
  const rawId = String(userId || '').trim();
  if (!rawId) return null;
  const identity: Record<string, unknown>[] = [{ record_id: rawId }];
  if (mongoose.Types.ObjectId.isValid(rawId) && /^[a-fA-F0-9]{24}$/.test(rawId)) identity.push({ _id: new mongoose.Types.ObjectId(rawId) });
  const query = UserModel.findOne({ $and: [{ $or: identity }, { role: { $in: allowedRoles } }, { status: 'active' }] });
  return (session ? query.session(session) : query).lean();
}

async function resolveTeacher(req: AuthenticatedRequest, session?: ClientSession) {
  const liveUser = await findLiveUserById(req.user!.id, ['teacher'], session);
  if (!liveUser) return null;
  const userIds = Array.from(new Set([String(liveUser.record_id || ''), String(liveUser._id || '')].filter(Boolean)));
  let teacherQuery = userIds.length ? TeacherModel.findOne({ user_id: { $in: userIds }, status: 'Active' }) : null;
  let teacher = teacherQuery ? await (session ? teacherQuery.session(session) : teacherQuery).lean() : null;
  const liveLinkedId = String(liveUser.linked_id || '').trim();
  if (!teacher && liveLinkedId) {
    const identity: Record<string, unknown>[] = [{ record_id: liveLinkedId }];
    if (mongoose.Types.ObjectId.isValid(liveLinkedId) && /^[a-fA-F0-9]{24}$/.test(liveLinkedId)) identity.push({ _id: new mongoose.Types.ObjectId(liveLinkedId) });
    const linkedQuery = TeacherModel.findOne({ $or: identity, status: 'Active' });
    const linkedTeacher = await (session ? linkedQuery.session(session) : linkedQuery).lean();
    if (linkedTeacher && (!linkedTeacher.user_id || userIds.includes(String(linkedTeacher.user_id)))) teacher = linkedTeacher;
  }
  if (!teacher) return null;
  const id = String(teacher.record_id || teacher._id);
  const ids = Array.from(new Set([id, String(teacher._id || ''), ...userIds].filter(Boolean)));
  return { id, ids, name: String(teacher.name || ''), classes: Array.isArray(teacher.classes) ? teacher.classes.map(String) : [] };
}
async function teacherCanAccessStudent(teacher: { id: string; ids: string[]; name: string; classes: string[] }, student: any, session?: ClientSession) {
  const scopes = await getTeacherAssignmentScopes(teacher.ids, session);
  return isTeacherAssignedToClassSection(teacher.classes, scopes, String(student.class_name || ''), String(student.section || ''));
}
async function getLiveParentStudentFilters(userId: string, session?: ClientSession) {
  const parent = await findLiveUserById(userId, ['parent'], session);
  if (!parent) return null;
  const parentIds = Array.from(new Set([userId, String(parent.record_id || ''), String(parent._id || '')].filter(Boolean)));
  const linkedIds = Array.from(new Set([
    ...(Array.isArray(parent.linked_student_ids) ? parent.linked_student_ids.map(String) : []),
    String(parent.linked_id || ''),
  ].map(value => value.trim()).filter(Boolean)));
  if (!linkedIds.length) return [];
  const identity: Record<string, unknown>[] = [{ record_id: { $in: linkedIds } }, { admission_no: { $in: linkedIds } }];
  const objectIds = linkedIds.filter(id => mongoose.Types.ObjectId.isValid(id) && /^[a-fA-F0-9]{24}$/.test(id)).map(id => new mongoose.Types.ObjectId(id));
  if (objectIds.length) identity.push({ _id: { $in: objectIds } });
  return [{ $and: [{ parent_user_id: { $in: parentIds } }, { $or: identity }, { academic_status: 'Active' }] }];
}
async function resolveStudentOwnProfile(req: AuthenticatedRequest) {
  const liveUser = await findLiveUserById(req.user!.id, ['student']);
  if (!liveUser) return null;
  const userIds = Array.from(new Set([String(liveUser.record_id || ''), String(liveUser._id || ''), String(req.user!.id || '')].filter(Boolean)));
  const ownQuery = StudentModel.findOne({ user_id: { $in: userIds }, academic_status: 'Active' }).select('record_id');
  let student = await ownQuery.lean();
  if (!student) {
    const linkedId = String(liveUser.linked_id || req.user!.id || '').trim();
    const identity: Record<string, unknown>[] = [{ record_id: linkedId }, { admission_no: linkedId }];
    if (mongoose.Types.ObjectId.isValid(linkedId) && /^[a-fA-F0-9]{24}$/.test(linkedId)) identity.push({ _id: new mongoose.Types.ObjectId(linkedId) });
    const linkedStudent = await StudentModel.findOne({ $and: [{ $or: identity }, { academic_status: 'Active' }] }).select('record_id user_id').lean();
    if (linkedStudent && (!linkedStudent.user_id || userIds.includes(String(linkedStudent.user_id)))) student = linkedStudent;
  }
  return student;
}

studentBehaviorRouter.post('/teacher/behavior-records', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  const studentId = clean(req.body?.student_id, 100), category = clean(req.body?.category, 20), type = clean(req.body?.record_type, 30);
  const severity = clean(req.body?.severity, 10), title = clean(req.body?.title, 160), description = clean(req.body?.description, 1600), date = clean(req.body?.record_date, 10);
  if (!studentId || !categories.includes(category as typeof categories[number]) || !types.includes(type as typeof types[number]) || !severities.includes(severity as typeof severities[number]) || title.length < 3 || description.length < 5 || !validDate(date)) {
    return res.status(400).json({ error: 'Student, valid category/type/severity, title, description and record date are required.' });
  }
  if ((category === 'Merit' && ['Warning','Misconduct','Bullying'].includes(type)) || (category === 'Discipline' && ['Achievement','Leadership','GoodConduct','Improvement'].includes(type))) {
    return res.status(400).json({ error: 'The selected record type does not match the chosen category.' });
  }
  const session = await mongoose.startSession();
  try {
    const id = 'behavior_' + crypto.randomUUID();
    let row: any = null;
    await session.withTransaction(async () => {
      const teacher = await resolveTeacher(req, session);
      if (!teacher) throw new BehaviorOperationError(403, 'An active linked teacher profile is required.');
      const student = await findStudent(studentId, session);
      if (!student) throw new BehaviorOperationError(404, 'Student not found.');
      if (!await teacherCanAccessStudent(teacher, student, session)) throw new BehaviorOperationError(403, 'You may only record behavior for students in your assigned class and section.');
      const created = await StudentBehaviorRecordModel.create([{
        record_id: id, student_id: String(student.record_id || (student as any)._id),
        student_name: String(student.full_name || ''), class_name: String(student.class_name || ''),
        section: String(student.section || ''), category, record_type: type, severity, title, description,
        record_date: date, teacher_id: teacher.id, teacher_name: teacher.name,
        created_by_user_id: req.user!.id, created_by_name: req.user!.name || teacher.name,
        status: 'PendingReview',
      }], { session });
      row = created[0];
      await audit(session, req, 'Created student behavior record', id, category + ' · ' + title + ' · ' + row.student_name);
    });
    return res.status(201).json({ success: true, record: row });
  } catch (error: any) {
    return failure(res, error, 'Unable to create behavior record. No changes were committed.');
  } finally { await session.endSession(); }
});

studentBehaviorRouter.get('/teacher/behavior-records', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  try {
    const teacher = await resolveTeacher(req);
    if (!teacher) return res.status(403).json({ error: 'An active linked teacher profile is required.' });
    const page=req.query.page===undefined?1:Number(req.query.page);
    const limit=req.query.limit===undefined?20:Number(req.query.limit);
    const offset=(page-1)*limit;
    if(!Number.isSafeInteger(page)||page<1||!Number.isSafeInteger(limit)||limit<1||limit>100||
       !Number.isSafeInteger(offset)||offset>Number.MAX_SAFE_INTEGER-limit){
      return res.status(400).json({error:'Page must be a positive whole number and limit must be between 1 and 100.'});
    }
    const filter={teacher_id:teacher.id};
    const [total,rows]=await Promise.all([
      StudentBehaviorRecordModel.countDocuments(filter),
      StudentBehaviorRecordModel.find(filter).sort({created_at:-1,record_id:1}).skip(offset).limit(limit).lean(),
    ]);
    return res.json({records:rows,page,limit,total,has_more:offset+rows.length<total});
  } catch { return res.status(500).json({ error: 'Unable to load your behavior records.' }); }
});

studentBehaviorRouter.get('/admin/behavior-records', authenticateToken, requireExactRole(['admin','super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  try {
    const admin = await findLiveUserById(req.user!.id, ['admin', 'super_admin']);
    if (!admin) return res.status(403).json({ error: 'An active school administrator account is required.' });
    const requestedStatus=String(req.query.status??'All');
    if(!['All','PendingReview','Approved','Dismissed'].includes(requestedStatus)){
      return res.status(400).json({error:'Choose a valid behavior record status filter.'});
    }
    const page=req.query.page===undefined?1:Number(req.query.page);
    const limit=req.query.limit===undefined?20:Number(req.query.limit);
    const offset=(page-1)*limit;
    if(!Number.isSafeInteger(page)||page<1||!Number.isSafeInteger(limit)||limit<1||limit>100||
       !Number.isSafeInteger(offset)||offset>Number.MAX_SAFE_INTEGER-limit){
      return res.status(400).json({error:'Page must be a positive whole number and limit must be between 1 and 100.'});
    }
    const filter:Record<string,unknown>=requestedStatus==='All'?{}:{status:requestedStatus};
    const [total,rows,statusRows]=await Promise.all([
      StudentBehaviorRecordModel.countDocuments(filter),
      StudentBehaviorRecordModel.find(filter).sort({created_at:-1,record_id:1}).skip(offset).limit(limit).lean(),
      StudentBehaviorRecordModel.aggregate([{ $group:{_id:'$status',count:{$sum:1}} }]),
    ]);
    const statusCounts:Record<string,number>={PendingReview:0,Approved:0,Dismissed:0};
    for(const item of statusRows)if(item._id in statusCounts)statusCounts[item._id]=item.count;
    return res.json({records:rows,page,limit,total,has_more:offset+rows.length<total,status_counts:statusCounts});
  } catch { return res.status(500).json({ error: 'Unable to load behavior records.' }); }
});

studentBehaviorRouter.patch('/admin/behavior-records/:id/review', authenticateToken, requireExactRole(['admin','super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  const id = clean(req.params.id, 120), status = clean(req.body?.status, 20), note = clean(req.body?.reviewer_note, 800);
  if (!id || !['Approved','Dismissed'].includes(status)) return res.status(400).json({ error: 'Choose Approve or Dismiss.' });
  if (status === 'Dismissed' && note.length < 3) return res.status(400).json({ error: 'A reason is required when dismissing a record.' });
  const session = await mongoose.startSession();
  try {
    let row: any = null;
    await session.withTransaction(async () => {
      const admin = await findLiveUserById(req.user!.id, ['admin', 'super_admin'], session);
      if (!admin) throw new BehaviorOperationError(403, 'An active school administrator account is required.');
      const current = await StudentBehaviorRecordModel.findOne({ record_id: id }).session(session);
      if (!current) throw new BehaviorOperationError(404, 'Behavior record not found.');
      if (current.status !== 'PendingReview') throw new BehaviorOperationError(409, 'This record has already been reviewed.');
      row = await StudentBehaviorRecordModel.findOneAndUpdate(
        { record_id: id, status: 'PendingReview' },
        { $set: {
          status, reviewer_note: note, reviewed_by_user_id: String(admin.record_id || admin._id),
          reviewed_by_name: String(admin.name || 'School Admin'), reviewed_at: new Date(),
        } },
        { returnDocument: 'after', runValidators: true, session },
      );
      if (!row) throw new BehaviorOperationError(409, 'This record has already been reviewed.');
      await audit(session, req, 'Reviewed student behavior record', id, status + ' · ' + row.title);
    });
    return res.json({ success: true, record: row });
  } catch (error: any) {
    return failure(res, error, 'Unable to review behavior record. No changes were committed.');
  } finally { await session.endSession(); }
});

studentBehaviorRouter.get('/student/behavior-records', authenticateToken, requireExactRole(['student','parent']), async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  try {
    let studentIds:string[]=[];
    if (req.user!.role === 'parent') {
      const liveFilters=await getLiveParentStudentFilters(req.user!.id);
      if(liveFilters===null)return res.status(403).json({error:'An active parent account is required.'});
      if(liveFilters.length){
        const childRows=await StudentModel.find({$and:[{$or:liveFilters},{academic_status:'Active'}]}).select('record_id').lean();
        studentIds=childRows.map(s=>String(s.record_id||(s as any)._id));
      }
    }else{
      const student = await resolveStudentOwnProfile(req);
      if (!student) return res.status(403).json({ error: 'An active linked student profile is required.' });
      studentIds=[String(student.record_id || (student as any)._id)];
    }
    const page=req.query.page===undefined?1:Number(req.query.page);
    const limit=req.query.limit===undefined?20:Number(req.query.limit);
    const offset=(page-1)*limit;
    if(!Number.isSafeInteger(page)||page<1||!Number.isSafeInteger(limit)||limit<1||limit>100||
       !Number.isSafeInteger(offset)||offset>Number.MAX_SAFE_INTEGER-limit){
      return res.status(400).json({error:'Page must be a positive whole number and limit must be between 1 and 100.'});
    }
    const filter={student_id:{$in:studentIds},status:'Approved'};
    const projection='record_id student_id student_name class_name section category record_type severity title description record_date teacher_name status reviewed_at created_at';
    const [total,rows]=await Promise.all([
      StudentBehaviorRecordModel.countDocuments(filter),
      StudentBehaviorRecordModel.find(filter).select(projection).sort({record_date:-1,created_at:-1,record_id:1}).skip(offset).limit(limit).lean(),
    ]);
    return res.json({records:rows,page,limit,total,has_more:offset+rows.length<total});
  } catch { return res.status(500).json({ error: 'Unable to load approved behavior records.' }); }
});
