import express, { type Response } from 'express';
import mongoose, { type ClientSession } from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { UserModel, StudentModel, TeacherModel, StudentBehaviorRecordModel, AuditLogModel } from './models/index.ts';
import { getTeacherAssignmentScopes, isTeacherAssignedToClassSection } from './teacherHomeworkAccess.ts';

export const studentBehaviorRouter = express.Router();
studentBehaviorRouter.use((_req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
const clean = (value: unknown, max: number) => String(value ?? '').trim().slice(0, max);
const categories = ['Merit', 'Discipline'] as const;
const types = ['Achievement','Leadership','GoodConduct','Improvement','Warning','Misconduct','Bullying','Other'] as const;
const severities = ['Low','Medium','High'] as const;
const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value + 'T00:00:00Z')) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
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
  if (mongoose.Types.ObjectId.isValid(rawId)) clauses.push({ _id: rawId });
  let query = StudentModel.findOne({ $or: clauses }).select('record_id full_name class_name section user_id parent_user_id');
  if (session) query = query.session(session);
  return query.lean();
}
async function resolveTeacher(req: AuthenticatedRequest, session?: ClientSession) {
  const ids = [req.user?.id, req.user?.linked_id].filter((v): v is string => Boolean(v));
  const clauses: Record<string, unknown>[] = ids.flatMap(id => [{ user_id: id }, { record_id: id }]);
  if (req.user?.linked_id && mongoose.Types.ObjectId.isValid(req.user.linked_id)) clauses.push({ _id: req.user.linked_id });
  let query = clauses.length ? TeacherModel.findOne({ $or: clauses, status: 'Active' }) : null;
  if (query && session) query = query.session(session);
  const teacher = query ? await query.lean() : null;
  if (!teacher) return null;
  return { id: String(teacher.record_id || teacher._id), name: String(teacher.name || ''), classes: Array.isArray(teacher.classes) ? teacher.classes.map(String) : [] };
}
async function teacherCanAccessStudent(req: AuthenticatedRequest, teacher: { id: string; name: string; classes: string[] }, student: any, session?: ClientSession) {
  const ids = Array.from(new Set([teacher.id, req.user?.id, req.user?.linked_id].filter((v): v is string => Boolean(v))));
  const scopes = await getTeacherAssignmentScopes(ids, session);
  return isTeacherAssignedToClassSection(teacher.classes, scopes, String(student.class_name || ''), String(student.section || ''));
}
async function getLiveParentStudentFilters(userId:string){
  const parentIdentity:Record<string,unknown>[]=[{record_id:userId}];
  if(mongoose.Types.ObjectId.isValid(userId))parentIdentity.push({_id:new mongoose.Types.ObjectId(userId)});
  const parent=await UserModel.findOne({$and:[{$or:parentIdentity},{role:'parent'}]})
    .select('record_id linked_id linked_student_ids').lean();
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
  return [{$and:[{parent_user_id:{$in:parentIds}},{$or:studentIdentity}]}];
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
      if (!await teacherCanAccessStudent(req, teacher, student, session)) throw new BehaviorOperationError(403, 'You may only record behavior for students in your assigned class and section.');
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
    const rows = await StudentBehaviorRecordModel.find({ teacher_id: teacher.id }).sort({ created_at: -1 }).limit(500).lean();
    return res.json({ records: rows });
  } catch { return res.status(500).json({ error: 'Unable to load your behavior records.' }); }
});

studentBehaviorRouter.get('/admin/behavior-records', authenticateToken, requireExactRole(['admin','super_admin']), async (_req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  try {
    const rows = await StudentBehaviorRecordModel.find({}).sort({ created_at: -1 }).limit(1000).lean();
    return res.json({ records: rows });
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
      const current = await StudentBehaviorRecordModel.findOne({ record_id: id }).session(session);
      if (!current) throw new BehaviorOperationError(404, 'Behavior record not found.');
      if (current.status !== 'PendingReview') throw new BehaviorOperationError(409, 'This record has already been reviewed.');
      row = await StudentBehaviorRecordModel.findOneAndUpdate(
        { record_id: id, status: 'PendingReview' },
        { $set: {
          status, reviewer_note: note, reviewed_by_user_id: req.user!.id,
          reviewed_by_name: req.user!.name || 'School Admin', reviewed_at: new Date(),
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
    if (req.user!.role === 'parent') {
      const liveFilters=await getLiveParentStudentFilters(req.user!.id);
      if(liveFilters===null)return res.status(403).json({error:'An active parent account is required.'});
      let ids:string[]=[];
      if(liveFilters.length){
        const childRows=await StudentModel.find({$or:liveFilters}).select('record_id').lean();
        ids=childRows.map(s=>String(s.record_id||(s as any)._id));
      }
      const rows=ids.length?await StudentBehaviorRecordModel.find({student_id:{$in:ids},status:'Approved'})
        .select('record_id student_id student_name class_name section category record_type severity title description record_date teacher_name status reviewer_note reviewed_at created_at')
        .sort({record_date:-1,created_at:-1}).limit(300).lean():[];
      return res.json({records:rows});
    }
    const ids = [req.user!.id, req.user!.linked_id].filter((v): v is string => Boolean(v));
    const clauses: Record<string, unknown>[] = ids.flatMap(id => [{ user_id: id }, { record_id: id }]);
    if (req.user?.linked_id && mongoose.Types.ObjectId.isValid(req.user.linked_id)) clauses.push({ _id: req.user.linked_id });
    const student = clauses.length ? await StudentModel.findOne({ $or: clauses }).select('record_id').lean() : null;
    if (!student) return res.status(403).json({ error: 'An active linked student profile is required.' });
    const studentId = String(student.record_id || (student as any)._id);
    const rows = await StudentBehaviorRecordModel.find({ student_id: studentId, status: 'Approved' })
      .select('record_id student_id student_name class_name section category record_type severity title description record_date teacher_name status reviewer_note reviewed_at created_at')
      .sort({ record_date: -1, created_at: -1 }).limit(200).lean();
    return res.json({ records: rows });
  } catch { return res.status(500).json({ error: 'Unable to load approved behavior records.' }); }
});
