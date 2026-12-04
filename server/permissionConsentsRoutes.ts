import express, { type Response } from 'express';
import mongoose, { type ClientSession } from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { UserModel, StudentModel, PermissionConsentModel, AuditLogModel } from './models/index.ts';

export const permissionConsentsRouter = express.Router();
permissionConsentsRouter.use((_req,res,next)=>{res.set('Cache-Control','private, no-store');res.set('Vary','Cookie, Authorization');next();});
const clean = (value: unknown, max: number) => String(value ?? '').trim().slice(0, max);
const types = ['Trip', 'Activity', 'Media', 'Medical', 'Other'] as const;
const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value + 'T00:00:00Z')) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
const pakistanToday = () => {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const values: Record<string, string> = {};
  for (const part of parts) if (part.type !== 'literal') values[part.type] = part.value;
  return `${values.year}-${values.month}-${values.day}`;
};
const ready = (res: Response) => {
  if (mongoose.connection.readyState === 1) return true;
  res.status(503).json({ error: 'Permission and consent service is temporarily unavailable.' });
  return false;
};

class ConsentOperationError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
async function audit(session: ClientSession, req: AuthenticatedRequest, action: string, id: string, details: string) {
  await AuditLogModel.create([{
    user_id: req.user?.id || 'unknown', user_name: req.user?.name || 'User',
    user_role: req.user?.role || 'unknown', action, target_type: 'PermissionConsent',
    target_id: id, details, timestamp: new Date().toISOString(),
  }], { session });
}
function failure(res: Response, error: any, fallback: string) {
  if (error instanceof ConsentOperationError) return res.status(error.status).json({ error: error.message });
  if (error?.code === 11000) return res.status(409).json({ error: 'An active consent request with this title already exists for this student and event date.' });
  return res.status(500).json({ error: fallback });
}

async function findLiveUserById(userId: string, allowedRoles: string[], session?: ClientSession) {
  const rawId = String(userId || '').trim();
  if (!rawId) return null;
  const identity: Record<string, unknown>[] = [{ record_id: rawId }];
  if (mongoose.Types.ObjectId.isValid(rawId) && /^[a-fA-F0-9]{24}$/.test(rawId)) identity.push({ _id: new mongoose.Types.ObjectId(rawId) });
  const query = UserModel.findOne({ $and: [{ $or: identity }, { role: { $in: allowedRoles } }, { status: 'active' }] });
  return (session ? query.session(session) : query).lean();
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
  const studentIdentity: Record<string, unknown>[] = [{ record_id: { $in: linkedIds } }, { admission_no: { $in: linkedIds } }];
  const objectIds = linkedIds.filter(id => mongoose.Types.ObjectId.isValid(id) && /^[a-fA-F0-9]{24}$/.test(id)).map(id => new mongoose.Types.ObjectId(id));
  if (objectIds.length) studentIdentity.push({ _id: { $in: objectIds } });
  return [{ $and: [{ parent_user_id: { $in: parentIds } }, { $or: studentIdentity }, { academic_status: 'Active' }] }];
}

async function resolveParentStudent(req: AuthenticatedRequest, studentId: string, session?: ClientSession) {
  const liveFilters = await getLiveParentStudentFilters(req.user!.id, session);
  if (!liveFilters || !liveFilters.length) return null;
  const identity: Record<string, unknown>[] = [{ record_id: studentId }, { admission_no: studentId }];
  if (mongoose.Types.ObjectId.isValid(studentId) && /^[a-fA-F0-9]{24}$/.test(studentId)) identity.push({ _id: new mongoose.Types.ObjectId(studentId) });
  const query = StudentModel.findOne({ $and: [{ $or: liveFilters }, { $or: identity }] })
    .select('record_id full_name class_name section parent_user_id academic_status');
  return (session ? query.session(session) : query).lean();
}

async function resolveStudentOwnProfile(req: AuthenticatedRequest, session?: ClientSession) {
  const liveUser = await findLiveUserById(req.user!.id, ['student'], session);
  if (!liveUser) return null;
  const userIds = Array.from(new Set([String(liveUser.record_id || ''), String(liveUser._id || ''), String(req.user!.id || '')].filter(Boolean)));
  const ownQuery = StudentModel.findOne({ user_id: { $in: userIds }, academic_status: 'Active' })
    .select('record_id full_name class_name section user_id academic_status');
  let student = await (session ? ownQuery.session(session) : ownQuery).lean();
  if (!student) {
    const linkedId = String(liveUser.linked_id || req.user!.id || '').trim();
    const identity: Record<string, unknown>[] = [{ record_id: linkedId }, { admission_no: linkedId }];
    if (mongoose.Types.ObjectId.isValid(linkedId) && /^[a-fA-F0-9]{24}$/.test(linkedId)) identity.push({ _id: new mongoose.Types.ObjectId(linkedId) });
    const linkedQuery = StudentModel.findOne({ $and: [{ $or: identity }, { academic_status: 'Active' }] })
      .select('record_id full_name class_name section user_id academic_status');
    const linkedStudent = await (session ? linkedQuery.session(session) : linkedQuery).lean();
    if (linkedStudent && (!linkedStudent.user_id || userIds.includes(String(linkedStudent.user_id)))) student = linkedStudent;
  }
  return student;
}

permissionConsentsRouter.get('/student/permission-consents', authenticateToken, requireExactRole(['student', 'parent']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  try {
    let studentIds:string[]=[];
    let projection='consent_id student_id student_name class_name section consent_type title description event_date due_date status responded_at created_at';
    if (req.user!.role === 'parent') {
      const liveFilters=await getLiveParentStudentFilters(req.user!.id);
      if(liveFilters===null)return res.status(403).json({error:'An active parent account is required.'});
      if(liveFilters.length){
        const children=await StudentModel.find({$and:[{$or:liveFilters},{academic_status:'Active'}]}).select('record_id').lean();
        studentIds=children.map(s=>String(s.record_id||(s as any)._id));
      }
      projection='consent_id student_id student_name class_name section consent_type title description event_date due_date status parent_user_id parent_name parent_response_note responded_at created_at';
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
    const filter={student_id:{$in:studentIds}};
    const [total,rows]=await Promise.all([
      PermissionConsentModel.countDocuments(filter),
      PermissionConsentModel.find(filter).select(projection).sort({event_date:1,created_at:-1,consent_id:1}).skip(offset).limit(limit).lean(),
    ]);
    return res.json({consents:rows,page,limit,total,has_more:offset+rows.length<total});
  } catch { return res.status(500).json({ error: 'Unable to load permission requests.' }); }
});

permissionConsentsRouter.post('/admin/permission-consents', authenticateToken, requireExactRole(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  const studentId = clean(req.body?.student_id, 100);
  const type = clean(req.body?.consent_type, 20);
  const title = clean(req.body?.title, 160);
  const description = clean(req.body?.description, 1200);
  const eventDate = clean(req.body?.event_date, 10);
  const dueDate = clean(req.body?.due_date, 10);
  const today = pakistanToday();
  if (!studentId || !types.includes(type as typeof types[number]) || title.length < 3 || !validDate(eventDate) || !validDate(dueDate) || dueDate < today || dueDate > eventDate || eventDate < today) {
    return res.status(400).json({ error: 'Select a student and valid consent type, enter a title, and choose a future response deadline on or before the event date.' });
  }
  const session = await mongoose.startSession();
  try {
    const consentId = 'consent_' + crypto.randomUUID();
    let row: any = null;
    await session.withTransaction(async () => {
      const admin = await findLiveUserById(req.user!.id, ['admin', 'super_admin'], session);
      if (!admin) throw new ConsentOperationError(403, 'An active school administrator account is required.');
      const identity: Record<string, unknown>[] = [{ record_id: studentId }, { admission_no: studentId }];
      if (mongoose.Types.ObjectId.isValid(studentId) && /^[a-fA-F0-9]{24}$/.test(studentId)) identity.push({ _id: new mongoose.Types.ObjectId(studentId) });
      const student = await StudentModel.findOne({ $and: [{ $or: identity }, { academic_status: 'Active' }] }).select('record_id full_name class_name section parent_user_id').session(session).lean();
      if (!student) throw new ConsentOperationError(404, 'Student record not found.');
      const canonicalId = String(student.record_id || (student as any)._id);
      const parentId = String(student.parent_user_id || '');
      const parent = parentId ? await findLiveUserById(parentId, ['parent'], session) : null;
      if (!parent) throw new ConsentOperationError(409, 'This student does not have an active linked parent account for consent.');
      const parentFilters = await getLiveParentStudentFilters(String(parent.record_id || parent._id), session);
      const canonicalIdentity: Record<string, unknown>[] = [{ record_id: canonicalId }, { admission_no: canonicalId }];
      if (mongoose.Types.ObjectId.isValid(canonicalId) && /^[a-fA-F0-9]{24}$/.test(canonicalId)) canonicalIdentity.push({ _id: new mongoose.Types.ObjectId(canonicalId) });
      const parentLinkedStudent = parentFilters?.length
        ? await StudentModel.findOne({ $and: [{ $or: parentFilters }, { $or: canonicalIdentity }, { academic_status: 'Active' }] }).session(session).select('_id').lean()
        : null;
      if (!parentLinkedStudent) throw new ConsentOperationError(403, 'The student is not linked to an active parent account.');
      const duplicate = await PermissionConsentModel.findOne({
        student_id: canonicalId, title, event_date: eventDate, status: { $in: ['Pending', 'Granted'] },
      }).session(session).select('_id').lean();
      if (duplicate) throw new ConsentOperationError(409, 'An active consent request with this title already exists for this student and event date.');
      const created = await PermissionConsentModel.create([{
        consent_id: consentId, student_id: canonicalId,
        student_name: String(student.full_name || ''), class_name: String(student.class_name || ''),
        section: String(student.section || ''), consent_type: type, title, description,
        event_date: eventDate, due_date: dueDate, status: 'Pending',
        parent_user_id: String(parent.record_id || parent._id), parent_name: String(parent.name || ''),
        parent_response_note: '', created_by_user_id: String(admin.record_id || admin._id), created_by_name: String(admin.name || 'School Admin'),
      }], { session });
      row = created[0];
      await audit(session, req, 'Created student permission consent', consentId, title + ' for ' + row.student_name);
    });
    return res.status(201).json({ success: true, consent: row });
  } catch (error: any) {
    return failure(res, error, 'Unable to create permission request. No changes were committed.');
  } finally { await session.endSession(); }
});

permissionConsentsRouter.post('/parent/permission-consents/:id/respond', authenticateToken, requireExactRole(['parent']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  const consentId = clean(req.params.id, 120);
  const response = clean(req.body?.response, 20);
  const note = clean(req.body?.note, 600);
  if (!consentId || !['Granted', 'Declined'].includes(response)) return res.status(400).json({ error: 'Choose Grant or Decline.' });
  const session = await mongoose.startSession();
  try {
    let row: any = null;
    await session.withTransaction(async () => {
      const parent = await findLiveUserById(req.user!.id, ['parent'], session);
      if (!parent) throw new ConsentOperationError(403, 'An active parent account is required.');
      const current = await PermissionConsentModel.findOne({ consent_id: consentId }).session(session);
      if (!current) throw new ConsentOperationError(404, 'Permission request not found.');
      const student = await resolveParentStudent(req, current.student_id, session);
      if (!student) throw new ConsentOperationError(403, 'You can only respond for a verified linked child.');
      const today = pakistanToday();
      if (current.status !== 'Pending') throw new ConsentOperationError(409, 'This permission request has already been answered or closed.');
      if (current.due_date < today) throw new ConsentOperationError(409, 'The response deadline has passed.');
      row = await PermissionConsentModel.findOneAndUpdate(
        { consent_id: consentId, status: 'Pending', due_date: { $gte: today } },
        { $set: {
          status: response, parent_user_id: String(parent.record_id || parent._id), parent_name: String(parent.name || 'Verified Parent'),
          parent_response_note: note, responded_at: new Date(),
        } },
        { new: true, runValidators: true, session },
      );
      if (!row) throw new ConsentOperationError(409, 'This permission request has already been answered or closed.');
      await audit(session, req, 'Parent responded to permission consent', consentId, response + ' for ' + row.student_name);
    });
    return res.json({ success: true, consent: row });
  } catch (error: any) {
    return failure(res, error, 'Unable to save parent response. No changes were committed.');
  } finally { await session.endSession(); }
});

permissionConsentsRouter.patch('/admin/permission-consents/:id/cancel', authenticateToken, requireExactRole(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  const session = await mongoose.startSession();
  try {
    let row: any = null;
    await session.withTransaction(async () => {
      const admin = await findLiveUserById(req.user!.id, ['admin', 'super_admin'], session);
      if (!admin) throw new ConsentOperationError(403, 'An active school administrator account is required.');
      const consentId = clean(req.params.id, 120);
      row = await PermissionConsentModel.findOneAndUpdate(
        { consent_id: consentId, status: 'Pending' }, { $set: { status: 'Cancelled' } }, { new: true, session },
      );
      if (!row) {
        const exists = await PermissionConsentModel.findOne({ consent_id: consentId }).session(session).select('_id').lean();
        throw new ConsentOperationError(exists ? 409 : 404, exists ? 'Only pending requests can be cancelled.' : 'Permission request not found.');
      }
      await audit(session, req, 'Cancelled student permission consent', row.consent_id, row.title);
    });
    return res.json({ success: true, consent: row });
  } catch (error: any) {
    return failure(res, error, 'Unable to cancel permission request. No changes were committed.');
  } finally { await session.endSession(); }
});

permissionConsentsRouter.get('/admin/permission-consents', authenticateToken, requireExactRole(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  try {
    const admin = await findLiveUserById(req.user!.id, ['admin', 'super_admin']);
    if (!admin) return res.status(403).json({ error: 'An active school administrator account is required.' });
    const requestedStatus=String(req.query.status??'All');
    if(!['All','Pending','Granted','Declined','Cancelled'].includes(requestedStatus)){
      return res.status(400).json({error:'Choose a valid consent status filter.'});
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
      PermissionConsentModel.countDocuments(filter),
      PermissionConsentModel.find(filter).sort({event_date:1,created_at:-1,consent_id:1}).skip(offset).limit(limit).lean(),
      PermissionConsentModel.aggregate([{ $group:{_id:'$status',count:{$sum:1}} }]),
    ]);
    const statusCounts:Record<string,number>={Pending:0,Granted:0,Declined:0,Cancelled:0};
    for(const item of statusRows)if(item._id in statusCounts)statusCounts[item._id]=item.count;
    return res.json({consents:rows,page,limit,total,has_more:offset+rows.length<total,status_counts:statusCounts});
  } catch { return res.status(500).json({ error: 'Unable to load consent requests.' }); }
});
