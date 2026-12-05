import express, { type Response } from 'express';
import mongoose, { type ClientSession } from 'mongoose';
import crypto from 'node:crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { UserModel, StudentModel, StudentExitRequestModel, AuditLogModel } from './models/index.ts';

export const studentExitRouter = express.Router();
studentExitRouter.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

const clean = (value: unknown, max: number) => typeof value === 'string' ? value.replace(/\0/g, '').trim().slice(0, max) : '';
const types = ['Transfer', 'Withdrawal'] as const;
const departments = ['finance', 'library', 'transport', 'inventory', 'academic', 'documents'] as const;
const schoolToday = () => {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return values.year + '-' + values.month + '-' + values.day;
};
const validDate = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};
const ready = (res: Response) => {
  if (mongoose.connection.readyState === 1) return true;
  res.status(503).json({ error: 'Student withdrawal and clearance service is temporarily unavailable.' });
  return false;
};

class StudentExitError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

async function audit(session: ClientSession, req: AuthenticatedRequest, action: string, id: string, details: string, actor?: any) {
  await AuditLogModel.create([{
    user_id: String(actor?.record_id || actor?._id || req.user!.id),
    user_name: actor?.name || req.user!.name || 'User',
    user_role: req.user!.role,
    action,
    target_type: 'StudentExitRequest',
    target_id: id,
    details,
    timestamp: new Date().toISOString(),
  }], { session });
}
async function findLiveActor(userId:string,roles:string[],session?:ClientSession){
 const identity:Record<string,unknown>[]=[{record_id:userId}];
 if(mongoose.Types.ObjectId.isValid(userId)&&/^[a-fA-F0-9]{24}$/.test(userId))identity.push({_id:new mongoose.Types.ObjectId(userId)});
 let query=UserModel.findOne({$and:[{$or:identity},{role:{$in:roles}},{status:'active'}]});
 if(session)query=query.session(session);
 return query.lean();
}
const pagination=(req:AuthenticatedRequest,res:Response)=>{
 const page=req.query.page===undefined?1:Number(req.query.page),limit=req.query.limit===undefined?20:Number(req.query.limit),offset=(page-1)*limit;
 if(!Number.isSafeInteger(page)||page<1||!Number.isSafeInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(offset)||offset>Number.MAX_SAFE_INTEGER-limit){res.status(400).json({error:'Page must be a positive whole number and limit must be between 1 and 100.'});return null;}
 return{page,limit,offset};
};

async function getLiveParentStudentFilters(userId: string, session?: ClientSession) {
  const parentIdentity: Record<string, unknown>[] = [{ record_id: userId }];
  if (mongoose.Types.ObjectId.isValid(userId) && /^[a-fA-F0-9]{24}$/.test(userId)) {
    parentIdentity.push({ _id: new mongoose.Types.ObjectId(userId) });
  }
  let parentQuery = UserModel.findOne({
    $and: [{ $or: parentIdentity }, { role: 'parent' }, { status: 'active' }],
  }).select('record_id linked_id linked_student_ids');
  if (session) parentQuery = parentQuery.session(session);
  const parent = await parentQuery.lean();
  if (!parent) return null;
  // A transactional parent action writes the live parent document so a concurrent
  // unlink must serialize against this authorization check instead of racing it.
  if (session) {
    const locked = await UserModel.updateOne(
      { _id: (parent as any)._id, role: 'parent', status: 'active' },
      { $inc: { authorization_revision: 1 } },
      { session },
    );
    if (locked.matchedCount !== 1) return null;
  }

  const parentIds = Array.from(new Set([userId, String(parent.record_id || ''), String((parent as any)._id || '')].filter(Boolean)));
  const linkedIds = Array.from(new Set([
    ...(Array.isArray(parent.linked_student_ids) ? parent.linked_student_ids.map(String) : []),
    String(parent.linked_id || ''),
  ].map(value => value.trim()).filter(Boolean)));
  if (!linkedIds.length) return [];

  const studentIdentity: Record<string, unknown>[] = [{ record_id: { $in: linkedIds } }, { admission_no: { $in: linkedIds } }];
  const objectIds = linkedIds.filter(id => mongoose.Types.ObjectId.isValid(id) && /^[a-fA-F0-9]{24}$/.test(id))
    .map(id => new mongoose.Types.ObjectId(id));
  if (objectIds.length) studentIdentity.push({ _id: { $in: objectIds } });
  return [{ $and: [{ parent_user_id: { $in: parentIds } }, { $or: studentIdentity }] }];
}

async function findOwnedStudent(req: AuthenticatedRequest, studentId?: string, session?: ClientSession) {
  const identity: Record<string, unknown>[] = [];
  if (studentId) {
    identity.push({ record_id: studentId }, { admission_no: studentId });
    if (mongoose.Types.ObjectId.isValid(studentId) && /^[a-fA-F0-9]{24}$/.test(studentId)) {
      identity.push({ _id: new mongoose.Types.ObjectId(studentId) });
    }
  }

  if (req.user!.role === 'parent') {
    const filters = await getLiveParentStudentFilters(req.user!.id, session);
    if (!filters || !filters.length || !studentId) return null;
    let query = StudentModel.findOne({
      $and: [{ $or: filters }, { $or: identity }, { academic_status: 'Active' }],
    }).select('record_id admission_no full_name class_name section academic_status');
    if (session) query = query.session(session);
    return query.lean();
  }

  const userIdentity: Record<string, unknown>[] = [{ record_id: req.user!.id }];
  if (mongoose.Types.ObjectId.isValid(req.user!.id) && /^[a-fA-F0-9]{24}$/.test(req.user!.id)) {
    userIdentity.push({ _id: new mongoose.Types.ObjectId(req.user!.id) });
  }
  let userQuery = UserModel.findOne({
    $and: [{ $or: userIdentity }, { role: 'student' }, { status: 'active' }],
  }).select('record_id linked_id');
  if (session) userQuery = userQuery.session(session);
  const liveUser = await userQuery.lean();
  if (!liveUser) return null;
  const userIds = Array.from(new Set([
    req.user!.id, String(liveUser.record_id || ''), String((liveUser as any)._id || ''),
  ].filter(Boolean)));

  let ownQuery = StudentModel.findOne({ user_id: { $in: userIds }, academic_status: 'Active' })
    .select('record_id admission_no full_name class_name section academic_status user_id');
  if (session) ownQuery = ownQuery.session(session);
  let student = await ownQuery.lean();

  if (!student) {
    const liveLinkedId = String(liveUser.linked_id || '').trim();
    if (!liveLinkedId) return null;
    const linkedIdentity: Record<string, unknown>[] = [{ record_id: liveLinkedId }, { admission_no: liveLinkedId }];
    if (mongoose.Types.ObjectId.isValid(liveLinkedId) && /^[a-fA-F0-9]{24}$/.test(liveLinkedId)) {
      linkedIdentity.push({ _id: new mongoose.Types.ObjectId(liveLinkedId) });
    }
    let linkedQuery = StudentModel.findOne({
      $and: [
        { $or: linkedIdentity },
        { $or: [{ user_id: { $exists: false } }, { user_id: null }, { user_id: { $in: userIds } }] },
        { academic_status: 'Active' },
      ],
    }).select('record_id admission_no full_name class_name section academic_status user_id');
    if (session) linkedQuery = linkedQuery.session(session);
    student = await linkedQuery.lean();
  }

  if (!student) return null;
  if (studentId) {
    const ownedIds = [student.record_id, (student as any)._id, student.admission_no].filter(Boolean).map(String);
    if (!ownedIds.includes(studentId)) return null;
  }
  return student;
}

studentExitRouter.get('/student/exit-requests', authenticateToken, requireExactRole(['student', 'parent']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  try {
    let ids: string[] = [];
    if (req.user!.role === 'parent') {
      const filters = await getLiveParentStudentFilters(req.user!.id);
      if (filters === null) return res.status(403).json({ error: 'An active parent account is required.' });
      const children = filters.length
        ? await StudentModel.find({ $and: [{ $or: filters }, { academic_status: 'Active' }] }).select('record_id').lean()
        : [];
      ids = children.map(student => String(student.record_id || (student as any)._id));
    } else {
      const own = await findOwnedStudent(req);
      if (!own) return res.status(403).json({ error: 'An active linked student profile is required.' });
      ids = [String(own.record_id || (own as any)._id)];
    }
    const paging=pagination(req,res);if(!paging)return;
    const filter={student_id:{$in:ids}};
    const[total,rows]=await Promise.all([
      StudentExitRequestModel.countDocuments(filter),
      StudentExitRequestModel.find(filter).sort({created_at:-1,request_id:1}).skip(paging.offset).limit(paging.limit).lean(),
    ]);
    return res.json({requests:rows,page:paging.page,limit:paging.limit,total,has_more:paging.offset+rows.length<total});
  } catch {
    return res.status(500).json({ error: 'Unable to load exit requests.' });
  }
});

studentExitRouter.post('/student/exit-requests', authenticateToken, requireExactRole(['student', 'parent']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  const studentId = clean(req.body?.student_id, 100);
  const type = clean(req.body?.exit_type, 20);
  const date = clean(req.body?.effective_date, 10);
  const destination = clean(req.body?.destination_school, 200);
  const reason = clean(req.body?.reason, 1200);
  if (!studentId || !types.includes(type as typeof types[number]) || !validDate(date) || date < schoolToday() || reason.length < 10) {
    return res.status(400).json({ error: 'Choose a linked student and exit type, select today or a future effective date, and provide a reason of at least 10 characters.' });
  }

  const session = await mongoose.startSession();
  try {
    let created: any = null;
    await session.withTransaction(async () => {
      const student = await findOwnedStudent(req, studentId, session);
      if (!student) throw new StudentExitError(403, 'You may only request transfer or withdrawal for your own active profile or a verified linked child.');
      const canonicalId = String(student.record_id || (student as any)._id);
      const duplicate = await StudentExitRequestModel.findOne({
        student_id: canonicalId, status: { $in: ['PendingClearance', 'ReadyForApproval'] },
      }).session(session).lean();
      if (duplicate) throw new StudentExitError(409, 'An active transfer or withdrawal request already exists for this student.');

      const rows = await StudentExitRequestModel.create([{
        request_id: 'exit_' + crypto.randomUUID(),
        student_id: canonicalId,
        student_name: String(student.full_name || ''),
        class_name: String(student.class_name || ''),
        section: String(student.section || ''),
        requested_by_user_id: req.user!.id,
        requested_by_name: req.user!.name || 'Student/Parent',
        requested_by_role: req.user!.role as 'student' | 'parent',
        exit_type: type,
        effective_date: date,
        destination_school: destination,
        reason,
        status: 'PendingClearance',
        clearances: {
          finance: { status: 'Pending' },
          library: { status: 'Pending' },
          transport: { status: 'Pending' },
          inventory: { status: 'Pending' },
          academic: { status: 'Pending' },
          documents: { status: 'Pending' },
        },
      }], { session });
      created = rows[0];
      await audit(session, req, 'Submitted student exit request', created.request_id, type + ' · ' + created.student_name);
    });
    return res.status(201).json({ success: true, request: created });
  } catch (error: any) {
    if (error instanceof StudentExitError) return res.status(error.status).json({ error: error.message });
    if (error?.code === 11000) return res.status(409).json({ error: 'An active transfer or withdrawal request already exists for this student.' });
    return res.status(500).json({ error: 'Unable to submit exit request. No changes were committed.' });
  } finally {
    await session.endSession();
  }
});

studentExitRouter.patch('/student/exit-requests/:id/cancel', authenticateToken, requireExactRole(['student', 'parent']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  const session = await mongoose.startSession();
  try {
    let cancelled: any = null;
    await session.withTransaction(async () => {
      const row = await StudentExitRequestModel.findOne({
        request_id: clean(req.params.id, 120), status: { $in: ['PendingClearance', 'ReadyForApproval'] },
      }).session(session);
      if (!row) throw new StudentExitError(404, 'Active exit request not found.');
      const requester=await findLiveActor(req.user!.id,[req.user!.role],session);
      if(!requester)throw new StudentExitError(403,'An active student or parent account is required.');
      const requesterIds=[String(req.user!.id||''),String(requester.record_id||''),String(requester._id||'')];
      if(!requesterIds.includes(row.requested_by_user_id))throw new StudentExitError(403,'Only the original requester may cancel this exit request.');
      const student = await findOwnedStudent(req, row.student_id, session);
      if (!student) throw new StudentExitError(403, 'You no longer have access to this active student record.');
      cancelled = await StudentExitRequestModel.findOneAndUpdate(
        { _id: row._id, status: { $in: ['PendingClearance', 'ReadyForApproval'] } },
        { $set: { status: 'Cancelled' } },
        { new: true, session, runValidators: true },
      );
      if (!cancelled) throw new StudentExitError(409, 'This exit request has already been finalized or cancelled.');
      await audit(session, req, 'Cancelled student exit request', cancelled.request_id, cancelled.exit_type, requester);
    });
    return res.json({ success: true, request: cancelled });
  } catch (error: any) {
    if (error instanceof StudentExitError) return res.status(error.status).json({ error: error.message });
    return res.status(500).json({ error: 'Unable to cancel exit request. No changes were committed.' });
  } finally {
    await session.endSession();
  }
});

studentExitRouter.get('/admin/student-exit-requests', authenticateToken, requireExactRole(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  try {
    const admin=await findLiveActor(req.user!.id,['admin','super_admin']);
    if(!admin)return res.status(403).json({error:'An active administrator account is required.'});
    const status=String(req.query.status??'All');
    const allowed:string[]=['All','PendingClearance','ReadyForApproval','Approved','Rejected','Cancelled'];
    if(!allowed.includes(status))return res.status(400).json({error:'Choose a valid exit request status.'});
    const paging=pagination(req,res);if(!paging)return;
    const filter:Record<string,unknown>=status==='All'?{}:{status};
    const[total,rows,statusRows]=await Promise.all([
      StudentExitRequestModel.countDocuments(filter),
      StudentExitRequestModel.find(filter).sort({created_at:-1,request_id:1}).skip(paging.offset).limit(paging.limit).lean(),
      StudentExitRequestModel.aggregate([{$group:{_id:'$status',count:{$sum:1}}}]),
    ]);
    const statusCounts:Record<string,number>={PendingClearance:0,ReadyForApproval:0,Approved:0,Rejected:0,Cancelled:0};
    for(const item of statusRows)if(item._id in statusCounts)statusCounts[item._id]=item.count;
    return res.json({requests:rows,page:paging.page,limit:paging.limit,total,has_more:paging.offset+rows.length<total,status_counts:statusCounts});
  } catch {
    return res.status(500).json({ error: 'Unable to load student exit requests.' });
  }
});

studentExitRouter.patch('/admin/student-exit-requests/:id/clearance', authenticateToken, requireExactRole(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  const id = clean(req.params.id, 120);
  const department = clean(req.body?.department, 20);
  const status = clean(req.body?.status, 20);
  const note = clean(req.body?.note, 500);
  if (!id || !departments.includes(department as typeof departments[number]) || !['Cleared', 'Waived'].includes(status)) {
    return res.status(400).json({ error: 'Choose a valid department and mark it Cleared or Waived.' });
  }
  if (status === 'Waived' && note.length < 3) return res.status(400).json({ error: 'A reason is required when a department clearance is waived.' });

  const session = await mongoose.startSession();
  try {
    let finalRow: any = null;
    await session.withTransaction(async () => {
      const admin=await findLiveActor(req.user!.id,['admin','super_admin'],session);
      if(!admin)throw new StudentExitError(403,'An active administrator account is required.');
      const clearancePath = 'clearances.' + department;
      const clearanceFilter:any={request_id:id,status:{$in:['PendingClearance','ReadyForApproval']},$or:[
        {[clearancePath+'.status']:'Pending'},
        {[clearancePath]:{$exists:false}},
        {[clearancePath+'.status']:{$exists:false}},
      ]};
      const updated = await StudentExitRequestModel.findOneAndUpdate(
        clearanceFilter,
        { $set: { [clearancePath]: { status, note, updated_by_user_id: String(admin.record_id||admin._id), updated_by_name: admin.name || 'School Admin', updated_at: new Date() } } },
        { new: true, session, runValidators: true },
      );
      if (!updated) {
        const existing = await StudentExitRequestModel.findOne({ request_id: id }).session(session).select('status').lean();
        if (!existing) throw new StudentExitError(404, 'Exit request not found.');
        throw new StudentExitError(409, 'This department clearance is already complete or the request has been finalized.');
      }

      let current = await StudentExitRequestModel.findOne({ request_id: id }).session(session);
      if (!current) throw new StudentExitError(404, 'Exit request not found.');
      const allComplete = departments.every(key => ['Cleared','Waived'].includes((current!.clearances as any)?.[key]?.status));
      if (allComplete) {
        const promoted = await StudentExitRequestModel.findOneAndUpdate(
          { request_id: id, status: { $in: ['PendingClearance', 'ReadyForApproval'] } },
          { $set: { status: 'ReadyForApproval' } },
          { new: true, session, runValidators: true },
        );
        if (!promoted) throw new StudentExitError(409, 'The request changed while completing department clearances.');
        current = promoted;
      }
      finalRow = current;
      await audit(session, req, 'Updated student exit clearance', id, department + ' · ' + status, admin);
    });
    return res.json({ success: true, request: finalRow });
  } catch (error: any) {
    if (error instanceof StudentExitError) return res.status(error.status).json({ error: error.message });
    return res.status(500).json({ error: 'Unable to update clearance. No changes were committed.' });
  } finally {
    await session.endSession();
  }
});

studentExitRouter.patch('/admin/student-exit-requests/:id/decision', authenticateToken, requireExactRole(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  const id = clean(req.params.id, 120);
  const status = clean(req.body?.status, 20);
  const note = clean(req.body?.decision_note, 1000);
  if (!id || !['Approved', 'Rejected'].includes(status)) return res.status(400).json({ error: 'Choose Approve or Reject.' });
  if (status === 'Rejected' && note.length < 3) return res.status(400).json({ error: 'A reason is required when rejecting.' });

  const session = await mongoose.startSession();
  try {
    let decided: any = null;
    await session.withTransaction(async () => {
      const admin=await findLiveActor(req.user!.id,['admin','super_admin'],session);
      if(!admin)throw new StudentExitError(403,'An active administrator account is required.');
      if(status==='Approved'){
        const current=await StudentExitRequestModel.findOne({request_id:id}).session(session);
        if(!current)throw new StudentExitError(404,'Exit request not found.');
        const complete=departments.every(key=>['Cleared','Waived'].includes((current.clearances as any)?.[key]?.status));
        if(!complete)throw new StudentExitError(409,'All six department clearances must be Cleared or Waived before final approval.');
      }
      const allowedStatus = status === 'Approved' ? 'ReadyForApproval' : { $in: ['PendingClearance', 'ReadyForApproval'] };
      decided = await StudentExitRequestModel.findOneAndUpdate(
        { request_id: id, status: allowedStatus },
        { $set: { status, decision_note: note, decided_by_user_id: String(admin.record_id||admin._id), decided_by_name: admin.name || 'School Admin', decided_at: new Date() } },
        { new: true, session, runValidators: true },
      );
      if (!decided) {
        const existing = await StudentExitRequestModel.findOne({ request_id: id }).session(session).select('status').lean();
        if (!existing) throw new StudentExitError(404, 'Exit request not found.');
        if (status === 'Approved' && existing.status !== 'ReadyForApproval') {
          throw new StudentExitError(409, 'All six department clearances must be completed before final approval.');
        }
        throw new StudentExitError(409, 'This request has already received a final decision.');
      }
      await audit(session, req, 'Finalized student exit request', id, status + ' · ' + decided.student_name, admin);
    });
    return res.json({ success: true, request: decided });
  } catch (error: any) {
    if (error instanceof StudentExitError) return res.status(error.status).json({ error: error.message });
    return res.status(500).json({ error: 'Unable to finalize exit request. No changes were committed.' });
  } finally {
    await session.endSession();
  }
});
