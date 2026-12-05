import express, { type Response } from 'express';
import mongoose, { type ClientSession } from 'mongoose';
import crypto from 'node:crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { UserModel, StudentModel, StudentPickupContactModel, AuditLogModel } from './models/index.ts';

export const studentPickupRouter = express.Router();
studentPickupRouter.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); res.set('Vary','Cookie, Authorization'); next(); });

const clean = (value: unknown, max: number) =>
  typeof value === 'string' ? value.replace(/\0/g, '').trim().slice(0, max) : '';

class PickupRouteError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

const ready = (res: Response) => {
  if (mongoose.connection.readyState === 1) return true;
  res.status(503).json({ error: 'Authorized pickup contact service is temporarily unavailable.' });
  return false;
};

async function audit(session: ClientSession, req: AuthenticatedRequest, action: string, id: string, details: string, actor?: any) {
  await AuditLogModel.create([{
    user_id: String(actor?.record_id || actor?._id || req.user!.id),
    user_name: actor?.name || req.user!.name || 'User',
    user_role: req.user!.role,
    action,
    target_type: 'StudentPickupContact',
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
    let query = StudentModel.findOne({ $and: [{ $or: filters }, { $or: identity }] })
      .select('record_id admission_no full_name class_name section academic_status');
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
  let ownQuery = StudentModel.findOne({ user_id: { $in: userIds } })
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

studentPickupRouter.get('/student/pickup-contacts', authenticateToken, requireExactRole(['student', 'parent']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  try {
    if (req.user!.role === 'parent') {
      const filters = await getLiveParentStudentFilters(req.user!.id);
      if (filters === null) return res.status(403).json({ error: 'An active parent account is required.' });
      const children = filters.length
        ? await StudentModel.find({ $and: [{ $or: filters }, { academic_status: 'Active' }] }).select('record_id').lean()
        : [];
      const ids = children.map(student => String(student.record_id || (student as any)._id));
      const paging=pagination(req,res);if(!paging)return;
      const filter={student_id:{$in:ids},created_by_user_id:req.user!.id};
      const[total,rows]=await Promise.all([
        StudentPickupContactModel.countDocuments(filter),
        StudentPickupContactModel.find(filter).select('contact_id student_id student_name class_name section contact_name relationship phone note status review_note created_at')
          .sort({created_at:-1,contact_id:1}).skip(paging.offset).limit(paging.limit).lean(),
      ]);
      return res.json({contacts:rows,page:paging.page,limit:paging.limit,total,has_more:paging.offset+rows.length<total});
    }

    const own = await findOwnedStudent(req);
    if (!own || own.academic_status !== 'Active') return res.status(403).json({ error: 'An active linked student profile is required.' });
    const studentId = String(own.record_id || (own as any)._id);
    const paging=pagination(req,res);if(!paging)return;
    const filter={student_id:studentId,status:'Approved'};
    const[total,rows]=await Promise.all([
      StudentPickupContactModel.countDocuments(filter),
      StudentPickupContactModel.find(filter).select('contact_id student_id student_name class_name section contact_name relationship phone status created_at')
        .sort({created_at:-1,contact_id:1}).skip(paging.offset).limit(paging.limit).lean(),
    ]);
    return res.json({contacts:rows,page:paging.page,limit:paging.limit,total,has_more:paging.offset+rows.length<total});
  } catch {
    return res.status(500).json({ error: 'Unable to load pickup contacts.' });
  }
});

studentPickupRouter.post('/parent/pickup-contacts', authenticateToken, requireExactRole(['parent']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  const studentId = clean(req.body?.student_id, 100);
  const name = clean(req.body?.contact_name, 120);
  const relationship = clean(req.body?.relationship, 60);
  const submittedPhone = clean(req.body?.phone, 32).replace(/[\s()-]/g, '');
  const phone = submittedPhone.startsWith('03') ? '+92' + submittedPhone.slice(1) : submittedPhone;
  const note = clean(req.body?.note, 300);
  if (!studentId || name.length < 2 || relationship.length < 2 || !/^\+923\d{9}$/.test(phone)) {
    return res.status(400).json({ error: 'Choose a linked child and provide a contact name, relationship and valid Pakistani mobile number.' });
  }

  const session = await mongoose.startSession();
  try {
    let createdRow: any = null;
    await session.withTransaction(async () => {
      const student = await findOwnedStudent(req, studentId, session);
      if (!student || student.academic_status !== 'Active') {
        throw new PickupRouteError(403, 'You may only add pickup contacts for a verified active linked child.');
      }
      const canonicalId = String(student.record_id || (student as any)._id);
      const duplicate = await StudentPickupContactModel.findOne({
        student_id: canonicalId, phone, status: { $in: ['Pending', 'Approved'] },
      }).session(session).lean();
      if (duplicate) throw new PickupRouteError(409, 'This mobile number already has an active pickup contact record for this student.');

      const rows = await StudentPickupContactModel.create([{
        contact_id: 'pickup_' + crypto.randomUUID(),
        student_id: canonicalId,
        student_name: String(student.full_name || ''),
        class_name: String(student.class_name || ''),
        section: String(student.section || ''),
        contact_name: name,
        relationship,
        phone,
        note,
        status: 'Pending',
        created_by_user_id: req.user!.id,
        created_by_name: req.user!.name || 'Verified Parent',
      }], { session });
      createdRow = rows[0];
      await audit(session, req, 'Submitted authorized pickup contact', createdRow.contact_id, createdRow.contact_name + ' · ' + createdRow.student_name);
    });
    return res.status(201).json({ success: true, contact: createdRow });
  } catch (error: any) {
    if (error instanceof PickupRouteError) return res.status(error.status).json({ error: error.message });
    if (error?.code === 11000) return res.status(409).json({ error: 'This mobile number already has an active pickup contact record for this student.' });
    return res.status(500).json({ error: 'Unable to add pickup contact. No changes were committed.' });
  } finally {
    await session.endSession();
  }
});

studentPickupRouter.patch('/parent/pickup-contacts/:id/revoke', authenticateToken, requireExactRole(['parent']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  const session = await mongoose.startSession();
  try {
    let revoked: any = null;
    await session.withTransaction(async () => {
      const row = await StudentPickupContactModel.findOne({
        contact_id: clean(req.params.id, 120),
        created_by_user_id: req.user!.id,
        status: { $in: ['Pending', 'Approved'] },
      }).session(session);
      if (!row) throw new PickupRouteError(404, 'Active pickup contact not found.');
      const student = await findOwnedStudent(req, row.student_id, session);
      if (!student || student.academic_status !== 'Active') throw new PickupRouteError(403, 'You no longer have access to this active student record.');
      revoked = await StudentPickupContactModel.findOneAndUpdate(
        { _id: row._id, created_by_user_id: req.user!.id, status: { $in: ['Pending', 'Approved'] } },
        { $set: { status: 'Revoked', revoked_at: new Date() } },
        { new: true, runValidators: true, session },
      );
      if (!revoked) throw new PickupRouteError(409, 'This pickup contact has already changed.');
      await audit(session, req, 'Revoked authorized pickup contact', revoked.contact_id, revoked.contact_name);
    });
    return res.json({ success: true, contact: revoked });
  } catch (error: any) {
    if (error instanceof PickupRouteError) return res.status(error.status).json({ error: error.message });
    return res.status(500).json({ error: 'Unable to revoke pickup contact. No changes were committed.' });
  } finally {
    await session.endSession();
  }
});

studentPickupRouter.get('/admin/pickup-contacts', authenticateToken, requireExactRole(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  try {
    const admin=await findLiveActor(req.user!.id,['admin','super_admin']);
    if(!admin)return res.status(403).json({error:'An active administrator account is required.'});
    const status=String(req.query.status??'All'),allowed:string[]=['All','Pending','Approved','Rejected','Revoked'];
    if(!allowed.includes(status))return res.status(400).json({error:'Choose a valid pickup contact status.'});
    const paging=pagination(req,res);if(!paging)return;
    const filter:Record<string,unknown>=status==='All'?{}:{status};
    const[total,rows,statusRows]=await Promise.all([
      StudentPickupContactModel.countDocuments(filter),
      StudentPickupContactModel.find(filter).sort({created_at:-1,contact_id:1}).skip(paging.offset).limit(paging.limit).lean(),
      StudentPickupContactModel.aggregate([{$group:{_id:'$status',count:{$sum:1}}}]),
    ]);
    const statusCounts:Record<string,number>={Pending:0,Approved:0,Rejected:0,Revoked:0};
    for(const item of statusRows)if(item._id in statusCounts)statusCounts[item._id]=item.count;
    return res.json({contacts:rows,page:paging.page,limit:paging.limit,total,has_more:paging.offset+rows.length<total,status_counts:statusCounts});
  } catch {
    return res.status(500).json({ error: 'Unable to load pickup contact queue.' });
  }
});

studentPickupRouter.patch('/admin/pickup-contacts/:id/review', authenticateToken, requireExactRole(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  const id = clean(req.params.id, 120);
  const status = clean(req.body?.status, 20);
  const note = clean(req.body?.review_note, 500);
  if (!id || !['Approved', 'Rejected'].includes(status)) return res.status(400).json({ error: 'Choose Approve or Reject.' });
  if (status === 'Rejected' && note.length < 3) return res.status(400).json({ error: 'A reason is required when rejecting a pickup contact.' });

  const session = await mongoose.startSession();
  try {
    let reviewed: any = null;
    await session.withTransaction(async () => {
      const admin=await findLiveActor(req.user!.id,['admin','super_admin'],session);
      if(!admin)throw new PickupRouteError(403,'An active administrator account is required.');
      const row = await StudentPickupContactModel.findOne({ contact_id: id, status: 'Pending' }).session(session);
      if (!row) throw new PickupRouteError(404, 'Pending pickup contact not found.');
      if (status === 'Approved') {
        const studentIdentity: Record<string, unknown>[] = [{ record_id: row.student_id }];
        if (mongoose.Types.ObjectId.isValid(row.student_id) && /^[a-fA-F0-9]{24}$/.test(row.student_id)) studentIdentity.push({ _id: new mongoose.Types.ObjectId(row.student_id) });
        const student = await StudentModel.findOne({ $and: [{ $or: studentIdentity }, { academic_status: 'Active' }] }).session(session).select('record_id').lean();
        if (!student) throw new PickupRouteError(409, 'Student record is no longer active; this pickup contact cannot be approved.');
      }
      reviewed = await StudentPickupContactModel.findOneAndUpdate(
        { _id: row._id, status: 'Pending' },
        { $set: {
          status,
          review_note: note,
          reviewed_by_user_id: String(admin.record_id||admin._id),
          reviewed_by_name: admin.name || 'School Admin',
          reviewed_at: new Date(),
        } },
        { new: true, runValidators: true, session },
      );
      if (!reviewed) throw new PickupRouteError(409, 'This pickup contact has already been reviewed.');
      await audit(session, req, 'Reviewed authorized pickup contact', id, status + ' · ' + reviewed.student_name, admin);
    });
    return res.json({ success: true, contact: reviewed });
  } catch (error: any) {
    if (error instanceof PickupRouteError) return res.status(error.status).json({ error: error.message });
    if (error?.code === 11000) return res.status(409).json({ error: 'This mobile number already has an active pickup contact record for this student.' });
    return res.status(500).json({ error: 'Unable to review pickup contact. No changes were committed.' });
  } finally {
    await session.endSession();
  }
});
