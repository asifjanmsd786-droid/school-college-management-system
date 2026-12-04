import express, { type Response } from 'express';
import mongoose, { type ClientSession } from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { UserModel, StudentModel, StudentSupportRequestModel, AuditLogModel } from './models/index.ts';

export const studentSupportRequestsRouter = express.Router();
studentSupportRequestsRouter.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); res.set('Vary', 'Cookie, Authorization'); next(); });
const clean = (value: unknown, max: number) => String(value ?? '').trim().slice(0, max);
const requestTypes = ['Scholarship', 'FeeConcession'] as const;
const validAcademicYear = (value: string) => /^20\d{2}-20\d{2}$/.test(value) && Number(value.slice(5)) === Number(value.slice(0, 4)) + 1;
const dbReady = (res: Response) => { if (mongoose.connection.readyState === 1) return true; res.status(503).json({ error: 'Student support request service is temporarily unavailable.' }); return false; };
class SupportRequestError extends Error { constructor(public status: number, message: string) { super(message); } }
function respondFailure(res: Response, error: any, fallback: string) {
  if (error instanceof SupportRequestError) return res.status(error.status).json({ error: error.message });
  if (error?.code === 11000) return res.status(409).json({ error: 'An active request of this type already exists for this student and academic year.' });
  return res.status(500).json({ error: fallback });
}
async function findLiveUser(userId: string, roles: string[], session?: ClientSession) {
  const identity: Record<string, unknown>[] = [{ record_id: userId }];
  if (mongoose.Types.ObjectId.isValid(userId) && /^[a-fA-F0-9]{24}$/.test(userId)) identity.push({ _id: new mongoose.Types.ObjectId(userId) });
  const query = UserModel.findOne({ $and: [{ $or: identity }, { role: { $in: roles } }, { status: 'active' }] });
  return (session ? query.session(session) : query).lean();
}
async function getLiveParentStudentFilter(userId: string, session?: ClientSession) {
  const parent = await findLiveUser(userId, ['parent'], session);
  if (!parent) return null;
  const parentIds = Array.from(new Set([userId, String(parent.record_id || ''), String(parent._id || '')].filter(Boolean)));
  const linkedIds = Array.from(new Set([...(Array.isArray(parent.linked_student_ids) ? parent.linked_student_ids.map(String) : []), String(parent.linked_id || '')].map(v => v.trim()).filter(Boolean)));
  if (!linkedIds.length) return [];
  const studentIdentity: Record<string, unknown>[] = [{ record_id: { $in: linkedIds } }, { admission_no: { $in: linkedIds } }];
  const objectIds = linkedIds.filter(id => mongoose.Types.ObjectId.isValid(id) && /^[a-fA-F0-9]{24}$/.test(id)).map(id => new mongoose.Types.ObjectId(id));
  if (objectIds.length) studentIdentity.push({ _id: { $in: objectIds } });
  return [{ $and: [{ parent_user_id: { $in: parentIds } }, { $or: studentIdentity }, { academic_status: 'Active' }] }];
}
async function findOwnedStudent(req: AuthenticatedRequest, studentId?: string, session?: ClientSession) {
  const idMatch = studentId ? [{ record_id: studentId }, { admission_no: studentId }, ...(mongoose.Types.ObjectId.isValid(studentId) && /^[a-fA-F0-9]{24}$/.test(studentId) ? [{ _id: new mongoose.Types.ObjectId(studentId) }] : [])] : null;
  if (req.user!.role === 'parent') {
    const filters = await getLiveParentStudentFilter(req.user!.id, session);
    if (!filters || !filters.length) return null;
    const query = StudentModel.findOne({ $and: [...filters, ...(idMatch ? [{ $or: idMatch }] : [])] }).select('record_id full_name class_name section user_id');
    return (session ? query.session(session) : query).lean();
  }
  const liveUser = await findLiveUser(req.user!.id, ['student'], session);
  if (!liveUser) return null;
  const userIds = Array.from(new Set([String(req.user!.id || ''), String(liveUser.record_id || ''), String(liveUser._id || '')].filter(Boolean)));
  const ownQuery = StudentModel.findOne({ user_id: { $in: userIds }, academic_status: 'Active', ...(idMatch ? { $or: idMatch } : {}) }).select('record_id full_name class_name section user_id');
  const own = await (session ? ownQuery.session(session) : ownQuery).lean();
  if (own) return own;
  const liveLinkedId = String(liveUser.linked_id || '').trim();
  if (!liveLinkedId) return null;
  const linkedIdentity: Record<string, unknown>[] = [{ record_id: liveLinkedId }, { admission_no: liveLinkedId }];
  if (mongoose.Types.ObjectId.isValid(liveLinkedId) && /^[a-fA-F0-9]{24}$/.test(liveLinkedId)) linkedIdentity.push({ _id: new mongoose.Types.ObjectId(liveLinkedId) });
  const linkedQuery = StudentModel.findOne({ $and: [{ $or: linkedIdentity }, { academic_status: 'Active' }] }).select('record_id admission_no full_name class_name section user_id');
  const linked = await (session ? linkedQuery.session(session) : linkedQuery).lean();
  if (!linked || (linked.user_id && !userIds.includes(String(linked.user_id)))) return null;
  if (studentId && ![String(linked.record_id || ''), String((linked as any)._id || ''), String((linked as any).admission_no || '')].includes(studentId)) return null;
  return linked;
}
async function liveRequesterIds(req: AuthenticatedRequest, session?: ClientSession) {
  const user = await findLiveUser(req.user!.id, [req.user!.role], session);
  return user ? Array.from(new Set([String(req.user!.id || ''), String(user.record_id || ''), String(user._id || '')].filter(Boolean))) : null;
}
async function audit(session: ClientSession, req: AuthenticatedRequest, action: string, id: string, details: string) {
  await AuditLogModel.create([{ user_id: req.user?.id || 'unknown', user_name: req.user?.name || 'User', user_role: req.user?.role || 'unknown', action, target_type: 'StudentSupportRequest', target_id: id, details, timestamp: new Date().toISOString() }], { session });
}

studentSupportRequestsRouter.get('/student/support-requests', authenticateToken, requireExactRole(['student', 'parent']), async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  try {
    let studentIds:string[]=[];
    if (req.user!.role === 'parent') {
      const filters = await getLiveParentStudentFilter(req.user!.id);
      if (filters === null) return res.status(403).json({ error: 'An active parent account is required.' });
      const children = filters.length ? await StudentModel.find({ $and: filters }).select('record_id').lean() : [];
      studentIds = children.map(row => String(row.record_id || (row as any)._id));
    } else {
      const activeStudent = await liveRequesterIds(req);
      if (!activeStudent) return res.status(403).json({ error: 'An active student account is required.' });
      const student = await findOwnedStudent(req);
      if (!student) return res.status(403).json({ error: 'An active linked student profile is required.' });
      // Include applications submitted by a linked parent as well as those submitted directly by the student.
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
    const [total,requests]=await Promise.all([
      StudentSupportRequestModel.countDocuments(filter),
      StudentSupportRequestModel.find(filter).sort({created_at:-1,request_id:1}).skip(offset).limit(limit).lean(),
    ]);
    return res.json({requests,page,limit,total,has_more:offset+requests.length<total});
  } catch { return res.status(500).json({ error: 'Unable to load your support requests.' }); }
});

studentSupportRequestsRouter.post('/student/support-requests', authenticateToken, requireExactRole(['student', 'parent']), async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  const studentId = clean(req.body?.student_id, 100), type = clean(req.body?.request_type, 20), year = clean(req.body?.academic_year, 9);
  const reason = clean(req.body?.reason, 1200), support = clean(req.body?.requested_support, 500);
  if (!studentId || !requestTypes.includes(type as typeof requestTypes[number]) || !validAcademicYear(year) || reason.length < 10) return res.status(400).json({ error: 'Select a valid linked student and request type, provide a valid academic year, and explain the need in at least 10 characters.' });
  const session = await mongoose.startSession();
  try {
    let row: any = null;
    await session.withTransaction(async () => {
      const requesterIds = await liveRequesterIds(req, session);
      if (!requesterIds) throw new SupportRequestError(403, 'An active student or parent account is required.');
      const student = await findOwnedStudent(req, studentId, session);
      if (!student) throw new SupportRequestError(403, 'You may only apply for your own profile or a verified linked child.');
      const canonicalId = String(student.record_id || (student as any)._id);
      const duplicate = await StudentSupportRequestModel.findOne({ student_id: canonicalId, academic_year: year, request_type: type, status: { $in: ['Pending', 'Approved'] } }).session(session).select('_id').lean();
      if (duplicate) throw new SupportRequestError(409, 'An active request of this type already exists for this student and academic year.');
      const created = await StudentSupportRequestModel.create([{
        request_id: 'support_' + crypto.randomUUID(), student_id: canonicalId, student_name: String(student.full_name || ''),
        class_name: String(student.class_name || ''), section: String(student.section || ''),
        requested_by_user_id: requesterIds[0], requested_by_name: req.user!.name || 'Student/Parent',
        requested_by_role: req.user!.role as 'student' | 'parent', request_type: type, academic_year: year,
        reason, requested_support: support, status: 'Pending',
      }], { session });
      row = created[0];
      await audit(session, req, 'Submitted student support request', row.request_id, type + ' · ' + year + ' · ' + row.student_name);
    });
    return res.status(201).json({ success: true, request: row });
  } catch (error: any) {
    if (error instanceof SupportRequestError || error?.code === 11000) return respondFailure(res, error, 'Unable to submit support request. No changes were committed.');
    return respondFailure(res, error, 'Unable to submit support request. No changes were committed.');
  } finally { await session.endSession(); }
});

studentSupportRequestsRouter.patch('/student/support-requests/:id/withdraw', authenticateToken, requireExactRole(['student', 'parent']), async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  const session = await mongoose.startSession();
  try {
    let row: any = null;
    await session.withTransaction(async () => {
      const requesterIds = await liveRequesterIds(req, session);
      if (!requesterIds) throw new SupportRequestError(403, 'An active student or parent account is required.');
      const current = await StudentSupportRequestModel.findOne({ request_id: clean(req.params.id, 120), requested_by_user_id: { $in: requesterIds }, status: 'Pending' }).session(session);
      if (!current) throw new SupportRequestError(404, 'Pending support request not found.');
      const student = await findOwnedStudent(req, current.student_id, session);
      if (!student) throw new SupportRequestError(403, 'You no longer have access to this student record.');
      row = await StudentSupportRequestModel.findOneAndUpdate({ request_id: current.request_id, requested_by_user_id: { $in: requesterIds }, status: 'Pending' }, { $set: { status: 'Withdrawn' } }, { new: true, session });
      if (!row) throw new SupportRequestError(409, 'This request has already changed.');
      await audit(session, req, 'Withdrew student support request', row.request_id, row.request_type + ' · ' + row.academic_year);
    });
    return res.json({ success: true, request: row });
  } catch (error: any) { return respondFailure(res, error, 'Unable to withdraw support request. No changes were committed.'); }
  finally { await session.endSession(); }
});

studentSupportRequestsRouter.get('/admin/support-requests', authenticateToken, requireExactRole(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  try {
    if (!await findLiveUser(req.user!.id, ['admin', 'super_admin'])) return res.status(403).json({ error: 'An active school administrator account is required.' });
    const requestedStatus=String(req.query.status??'All');
    if(!['All','Pending','Approved','Rejected','Withdrawn'].includes(requestedStatus)){
      return res.status(400).json({error:'Choose a valid scholarship/concession status filter.'});
    }
    const page=req.query.page===undefined?1:Number(req.query.page);
    const limit=req.query.limit===undefined?20:Number(req.query.limit);
    const offset=(page-1)*limit;
    if(!Number.isSafeInteger(page)||page<1||!Number.isSafeInteger(limit)||limit<1||limit>100||
       !Number.isSafeInteger(offset)||offset>Number.MAX_SAFE_INTEGER-limit){
      return res.status(400).json({error:'Page must be a positive whole number and limit must be between 1 and 100.'});
    }
    const filter:Record<string,unknown>=requestedStatus==='All'?{}:{status:requestedStatus};
    const [total,requests,statusRows]=await Promise.all([
      StudentSupportRequestModel.countDocuments(filter),
      StudentSupportRequestModel.find(filter).sort({created_at:-1,request_id:1}).skip(offset).limit(limit).lean(),
      StudentSupportRequestModel.aggregate([{ $group:{_id:'$status',count:{$sum:1}} }]),
    ]);
    const statusCounts:Record<string,number>={Pending:0,Approved:0,Rejected:0,Withdrawn:0};
    for(const item of statusRows)if(item._id in statusCounts)statusCounts[item._id]=item.count;
    return res.json({requests,page,limit,total,has_more:offset+requests.length<total,status_counts:statusCounts});
  } catch { return res.status(500).json({ error: 'Unable to load support requests.' }); }
});

studentSupportRequestsRouter.patch('/admin/support-requests/:id/review', authenticateToken, requireExactRole(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  const id = clean(req.params.id, 120), status = clean(req.body?.status, 20), note = clean(req.body?.review_note, 1000);
  if (!id || !['Approved', 'Rejected'].includes(status)) return res.status(400).json({ error: 'Choose Approve or Reject.' });
  if (note.length < 3) return res.status(400).json({ error: status === 'Approved' ? 'Record the approved scholarship or concession terms before approving.' : 'A reason is required when rejecting a request.' });
  const session = await mongoose.startSession();
  try {
    let row: any = null;
    await session.withTransaction(async () => {
      const admin = await findLiveUser(req.user!.id, ['admin', 'super_admin'], session);
      if (!admin) throw new SupportRequestError(403, 'An active school administrator account is required.');
      const current = await StudentSupportRequestModel.findOne({ request_id: id }).session(session);
      if (!current) throw new SupportRequestError(404, 'Support request not found.');
      if (current.status !== 'Pending') throw new SupportRequestError(409, 'Only pending requests can be reviewed.');
      row = await StudentSupportRequestModel.findOneAndUpdate({ request_id: id, status: 'Pending' }, { $set: {
        status, review_note: note, reviewed_by_user_id: String(admin.record_id || admin._id),
        reviewed_by_name: String(admin.name || req.user!.name || 'School Admin'), reviewed_at: new Date(),
      } }, { new: true, runValidators: true, session });
      if (!row) throw new SupportRequestError(409, 'This request has already been reviewed.');
      await audit(session, req, 'Reviewed student support request', id, status + ' · ' + row.request_type);
    });
    return res.json({ success: true, request: row });
  } catch (error: any) { return respondFailure(res, error, 'Unable to review support request. No changes were committed.'); }
  finally { await session.endSession(); }
});
