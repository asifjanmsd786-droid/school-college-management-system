import express, { type Response } from 'express';
import mongoose, { type ClientSession } from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { UserModel, StudentModel, StudentDocumentRequestModel, AuditLogModel } from './models/index.ts';

export const studentDocumentRequestsRouter = express.Router();
studentDocumentRequestsRouter.use((_req,res,next)=>{res.set('Cache-Control','private, no-store');res.set('Vary','Cookie, Authorization');next();});
const clean = (value: unknown, max: number) => String(value ?? '').trim().slice(0, max);
const allowedTypes = ['Bonafide Certificate', 'Character Certificate', 'Fee Certificate', 'Academic Transcript', 'Transfer Certificate', 'Other'] as const;
const allowedStatuses = ['Approved', 'Rejected', 'Ready', 'Issued'] as const;

class DocumentRequestError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

function dbReady(res: Response) {
  if (mongoose.connection.readyState === 1) return true;
  res.status(503).json({ error: 'Document request service is temporarily unavailable because the database is offline.' });
  return false;
}
async function audit(session: ClientSession, req: AuthenticatedRequest, action: string, requestId: string, details: string) {
  await AuditLogModel.create([{
    user_id: req.user?.id || 'unknown', user_name: req.user?.name || 'User',
    user_role: req.user?.role || 'unknown', action, target_type: 'StudentDocumentRequest',
    target_id: requestId, details, timestamp: new Date().toISOString(),
  }], { session });
}
function failure(res: Response, error: any, fallback: string) {
  if (error instanceof DocumentRequestError) return res.status(error.status).json({ error: error.message });
  if (error?.code === 11000) return res.status(409).json({ error: 'An active request for this document already exists.' });
  return res.status(500).json({ error: fallback });
}

async function findLiveUserById(userId: string, allowedRoles: string[], session?: ClientSession) {
  const rawId = String(userId || '').trim();
  if (!rawId) return null;
  const identity: Record<string, unknown>[] = [{ record_id: rawId }];
  if (mongoose.Types.ObjectId.isValid(rawId) && /^[a-fA-F0-9]{24}$/.test(rawId)) {
    identity.push({ _id: new mongoose.Types.ObjectId(rawId) });
  }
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
  const studentIdentity: Record<string, unknown>[] = [
    { record_id: { $in: linkedIds } },
    { admission_no: { $in: linkedIds } },
  ];
  const objectIds = linkedIds.filter(id => mongoose.Types.ObjectId.isValid(id) && /^[a-fA-F0-9]{24}$/.test(id)).map(id => new mongoose.Types.ObjectId(id));
  if (objectIds.length) studentIdentity.push({ _id: { $in: objectIds } });
  return [{ $and: [{ parent_user_id: { $in: parentIds } }, { $or: studentIdentity }, { academic_status: 'Active' }] }];
}

async function resolveOwnedStudent(req: AuthenticatedRequest, studentId?: string, session?: ClientSession) {
  const user = req.user;
  if (!user) return null;
  if (user.role === 'parent') {
    const liveFilters = await getLiveParentStudentFilters(user.id, session);
    if (!liveFilters || !liveFilters.length || !studentId) return null;
    const idClauses: Record<string, unknown>[] = [{ record_id: studentId }, { admission_no: studentId }];
    if (mongoose.Types.ObjectId.isValid(studentId) && /^[a-fA-F0-9]{24}$/.test(studentId)) idClauses.push({ _id: new mongoose.Types.ObjectId(studentId) });
    const query = StudentModel.findOne({ $and: [{ $or: liveFilters }, { $or: idClauses }] })
      .select('record_id full_name class_name section user_id parent_user_id academic_status');
    return (session ? query.session(session) : query).lean();
  }
  if (user.role !== 'student') return null;

  const liveUser = await findLiveUserById(user.id, ['student'], session);
  if (!liveUser) return null;
  const userIds = Array.from(new Set([String(liveUser.record_id || ''), String(liveUser._id || ''), String(user.id || '')].filter(Boolean)));
  const ownQuery = StudentModel.findOne({ user_id: { $in: userIds }, academic_status: 'Active' })
    .select('record_id admission_no full_name class_name section user_id parent_user_id academic_status');
  let ownStudent = await (session ? ownQuery.session(session) : ownQuery).lean();

  if (!ownStudent) {
    const liveLinkedId = String(liveUser.linked_id || user.id || '').trim();
    const linkedIdentity: Record<string, unknown>[] = [{ record_id: liveLinkedId }, { admission_no: liveLinkedId }];
    if (mongoose.Types.ObjectId.isValid(liveLinkedId) && /^[a-fA-F0-9]{24}$/.test(liveLinkedId)) linkedIdentity.push({ _id: new mongoose.Types.ObjectId(liveLinkedId) });
    const linkedQuery = StudentModel.findOne({ $and: [{ $or: linkedIdentity }, { academic_status: 'Active' }] })
      .select('record_id admission_no full_name class_name section user_id parent_user_id academic_status');
    const linkedStudent = await (session ? linkedQuery.session(session) : linkedQuery).lean();
    if (linkedStudent && (!linkedStudent.user_id || userIds.includes(String(linkedStudent.user_id)))) ownStudent = linkedStudent;
  }
  if (!ownStudent) return null;
  const requestedId = String(studentId || '').trim();
  const ownIds = [ownStudent.record_id, ownStudent._id, ownStudent.admission_no].filter(Boolean).map(String);
  if (requestedId && !ownIds.includes(requestedId)) return null;
  return ownStudent;
}

studentDocumentRequestsRouter.get('/student/document-requests', authenticateToken, requireExactRole(['student', 'parent']), async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  try {
    let studentIds:string[]=[];
    if(req.user!.role==='parent'){
      const liveFilters=await getLiveParentStudentFilters(req.user!.id);
      if(liveFilters===null)return res.status(403).json({error:'An active parent account is required.'});
      if(liveFilters.length){
        const children=await StudentModel.find({$and:[{$or:liveFilters},{academic_status:'Active'}]}).select('record_id').lean();
        studentIds=children.map(student=>String(student.record_id||(student as any)._id));
      }
    }else{
      const student=await resolveOwnedStudent(req);
      if(!student)return res.status(403).json({error:'An active linked student profile is required.'});
      studentIds=[String(student.record_id||(student as any)._id)];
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
      StudentDocumentRequestModel.countDocuments(filter),
      StudentDocumentRequestModel.find(filter).sort({created_at:-1,request_id:-1}).skip(offset).limit(limit).lean(),
    ]);
    return res.json({requests:rows,page,limit,total,has_more:offset+rows.length<total});
  } catch { return res.status(500).json({ error: 'Unable to load your document requests.' }); }
});

studentDocumentRequestsRouter.post('/student/document-requests', authenticateToken, requireExactRole(['student', 'parent']), async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  const studentId = clean(req.body?.student_id, 100);
  const documentType = clean(req.body?.document_type, 60);
  const purpose = clean(req.body?.purpose, 800);
  const copies = Number(req.body?.copies ?? 1);
  if (!studentId || !allowedTypes.includes(documentType as typeof allowedTypes[number]) || purpose.length < 5 || !Number.isInteger(copies) || copies < 1 || copies > 5) {
    return res.status(400).json({ error: 'Select a valid linked student and document type, explain the purpose (at least 5 characters), and request 1–5 copies.' });
  }
  const session = await mongoose.startSession();
  try {
    const requestId = 'docreq_' + crypto.randomUUID();
    let row: any = null;
    await session.withTransaction(async () => {
      const student = await resolveOwnedStudent(req, studentId, session);
      if (!student) throw new DocumentRequestError(403, 'You may only request documents for your own profile or a verified linked child.');
      const canonicalStudentId = String(student.record_id || student._id);
      const duplicate = await StudentDocumentRequestModel.findOne({
        student_id: canonicalStudentId,
        document_type: documentType, status: { $in: ['Pending', 'Approved', 'Ready'] },
      }).session(session).select('_id').lean();
      if (duplicate) throw new DocumentRequestError(409, 'An active request for this document already exists.');
      const requester = await findLiveUserById(req.user!.id, [req.user!.role], session);
      if (!requester) throw new DocumentRequestError(403, 'An active student or parent account is required.');
      const created = await StudentDocumentRequestModel.create([{
        request_id: requestId, student_id: canonicalStudentId,
        student_name: String(student.full_name || ''), class_name: String(student.class_name || ''),
        section: String(student.section || ''), requested_by_user_id: req.user!.id,
        requested_by_name: requester.name || 'Student/Parent', requested_by_role: requester.role,
        document_type: documentType, purpose, copies, status: 'Pending',
      }], { session });
      row = created[0];
      await audit(session, req, 'Created student document request', requestId, documentType + ' for ' + row.student_name);
    });
    return res.status(201).json({ success: true, request: row });
  } catch (error: any) {
    return failure(res, error, 'Unable to submit the document request. No changes were committed.');
  } finally { await session.endSession(); }
});

studentDocumentRequestsRouter.post('/student/document-requests/:id/cancel', authenticateToken, requireExactRole(['student', 'parent']), async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  const requestId=clean(req.params.id,100);
  if(!requestId)return res.status(400).json({error:'A valid document request ID is required.'});
  const session=await mongoose.startSession();
  try{
    let row:any=null;
    await session.withTransaction(async()=>{
      const current=await StudentDocumentRequestModel.findOne({request_id:requestId}).session(session);
      if(!current)throw new DocumentRequestError(404,'Document request not found.');
      const ownedStudent=await resolveOwnedStudent(req,current.student_id,session);
      if(!ownedStudent||String(ownedStudent.record_id||ownedStudent._id)!==current.student_id){
        throw new DocumentRequestError(403,'You may only cancel a request for your own profile or a currently linked child.');
      }
      const requester=await findLiveUserById(req.user!.id,[req.user!.role],session);
      if(!requester)throw new DocumentRequestError(403,'An active student or parent account is required.');
      if(current.status!=='Pending')throw new DocumentRequestError(409,'Only pending document requests can be cancelled.');
      const now=new Date();
      row=await StudentDocumentRequestModel.findOneAndUpdate(
        {request_id:requestId,status:'Pending'},
        {$set:{
          status:'Cancelled',
          cancelled_at:now,
          cancelled_by_user_id:String(requester.record_id||requester._id),
          cancelled_by_name:requester.name||'Student/Parent',
        }},
        {new:true,runValidators:true,session}
      );
      if(!row)throw new DocumentRequestError(409,'This request has already changed. Refresh and try again.');
      await audit(session,req,'Cancelled student document request',requestId,'Cancelled pending '+current.document_type+' request.');
    });
    return res.json({success:true,request:row});
  }catch(error:any){
    return failure(res,error,'Unable to cancel the document request. No changes were committed.');
  }finally{await session.endSession();}
});

studentDocumentRequestsRouter.get('/admin/document-requests', authenticateToken, requireExactRole(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  try {
    const admin = await findLiveUserById(req.user!.id, ['admin', 'super_admin']);
    if (!admin) return res.status(403).json({ error: 'An active school administrator account is required.' });
    const requestedStatus=String(req.query.status??'All');
    if(!['All','Pending','Approved','Rejected','Ready','Issued','Cancelled'].includes(requestedStatus)){
      return res.status(400).json({error:'Choose a valid document request status filter.'});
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
      StudentDocumentRequestModel.countDocuments(filter),
      StudentDocumentRequestModel.find(filter).sort({created_at:-1,request_id:-1}).skip(offset).limit(limit).lean(),
      StudentDocumentRequestModel.aggregate([{ $group:{_id:'$status',count:{$sum:1}} }]),
    ]);
    const statusCounts:Record<string,number>={Pending:0,Approved:0,Rejected:0,Ready:0,Issued:0,Cancelled:0};
    for(const item of statusRows)if(item._id in statusCounts)statusCounts[item._id]=item.count;
    return res.json({requests:rows,page,limit,total,has_more:offset+rows.length<total,status_counts:statusCounts});
  } catch { return res.status(500).json({ error: 'Unable to load document requests.' }); }
});

studentDocumentRequestsRouter.patch('/admin/document-requests/:id', authenticateToken, requireExactRole(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  const requestId = clean(req.params.id, 100);
  const status = clean(req.body?.status, 20);
  const note = clean(req.body?.admin_note, 1000);
  if (!requestId || !allowedStatuses.includes(status as typeof allowedStatuses[number])) {
    return res.status(400).json({ error: 'Choose a valid request status.' });
  }
  if (status === 'Rejected' && note.length < 3) return res.status(400).json({ error: 'A reason is required when rejecting a request.' });
  const session = await mongoose.startSession();
  try {
    let row: any = null;
    await session.withTransaction(async () => {
      const admin = await findLiveUserById(req.user!.id, ['admin', 'super_admin'], session);
      if (!admin) throw new DocumentRequestError(403, 'An active school administrator account is required.');
      const current = await StudentDocumentRequestModel.findOne({ request_id: requestId }).session(session);
      if (!current) throw new DocumentRequestError(404, 'Document request not found.');
      const transitions: Record<string, string[]> = {
        Pending: ['Approved', 'Rejected'], Approved: ['Ready', 'Rejected'], Ready: ['Issued', 'Rejected'],
      };
      if (!transitions[current.status]?.includes(status)) throw new DocumentRequestError(409, 'This status transition is not allowed or the request has already changed.');
      const now = new Date();
      row = await StudentDocumentRequestModel.findOneAndUpdate(
        { request_id: requestId, status: current.status },
        { $set: {
          status, admin_note: note, reviewed_by_user_id: String(admin.record_id || admin._id),
          reviewed_by_name: admin.name || 'School Admin', reviewed_at: now,
          ...(status === 'Issued' ? { issued_at: now } : {}),
        } },
        { new: true, runValidators: true, session },
      );
      if (!row) throw new DocumentRequestError(409, 'This request has already changed. Refresh and try again.');
      await audit(session, req, 'Updated student document request', requestId, status + (note ? ': ' + note : ''));
    });
    return res.json({ success: true, request: row });
  } catch (error: any) {
    return failure(res, error, 'Unable to update the document request. No changes were committed.');
  } finally { await session.endSession(); }
});
