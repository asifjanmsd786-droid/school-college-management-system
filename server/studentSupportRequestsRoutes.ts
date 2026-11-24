import express, { type Response } from 'express';
import mongoose, { type ClientSession } from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { UserModel, StudentModel, StudentSupportRequestModel, AuditLogModel } from './models/index.ts';

export const studentSupportRequestsRouter = express.Router();
studentSupportRequestsRouter.use((_req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
const clean = (value: unknown, max: number) => String(value ?? '').trim().slice(0, max);
const types = ['Scholarship','FeeConcession'] as const;
const validAcademicYear = (value: string) => /^20\d{2}-20\d{2}$/.test(value) && Number(value.slice(5)) === Number(value.slice(0,4)) + 1;
const ready = (res: Response) => { if (mongoose.connection.readyState === 1) return true; res.status(503).json({ error: 'Student support request service is temporarily unavailable.' }); return false; };

class SupportRequestError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
async function audit(session: ClientSession, req: AuthenticatedRequest, action: string, id: string, details: string) {
  await AuditLogModel.create([{
    user_id:req.user?.id||'unknown', user_name:req.user?.name||'User', user_role:req.user?.role||'unknown',
    action, target_type:'StudentSupportRequest', target_id:id, details, timestamp:new Date().toISOString(),
  }], { session });
}
function failure(res: Response, error: any, fallback: string) {
  if (error instanceof SupportRequestError) return res.status(error.status).json({error:error.message});
  if (error?.code === 11000) return res.status(409).json({error:'An active request of this type already exists for this student and academic year.'});
  return res.status(500).json({error:fallback});
}
async function getLiveParentStudentFilters(userId:string,session?:ClientSession){
  const parentIdentity:Record<string,unknown>[]=[{record_id:userId}];
  if(mongoose.Types.ObjectId.isValid(userId))parentIdentity.push({_id:new mongoose.Types.ObjectId(userId)});
  let parentQuery=UserModel.findOne({$and:[{$or:parentIdentity},{role:'parent'}]}).select('record_id linked_id linked_student_ids');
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
  return [{$and:[{parent_user_id:{$in:parentIds}},{$or:studentIdentity}]}];
}
async function findOwnedStudent(req: AuthenticatedRequest, studentId: string, session?: ClientSession) {
  let access:Record<string,unknown>[]=[];
  if(req.user!.role==='parent'){
    const liveFilters=await getLiveParentStudentFilters(req.user!.id,session);
    if(!liveFilters||!liveFilters.length)return null;
    access=liveFilters;
  }else{
    const ownIds=[req.user!.id,req.user!.linked_id].filter((v):v is string=>Boolean(v));
    for(const id of ownIds)access.push({user_id:id},{record_id:id},...(mongoose.Types.ObjectId.isValid(id)?[{_id:id}]:[]));
  }
  const identity:Record<string,unknown>[]=[{record_id:studentId},{admission_no:studentId}];
  if(mongoose.Types.ObjectId.isValid(studentId))identity.push({_id:studentId});
  if(!access.length)return null;
  let query=StudentModel.findOne({$and:[{$or:access},{$or:identity}]}).select('record_id full_name class_name section');
  if(session)query=query.session(session);
  return query.lean();
}

studentSupportRequestsRouter.get('/student/support-requests', authenticateToken, requireExactRole(['student','parent']), async (req: AuthenticatedRequest,res: Response) => {
  if (!ready(res)) return;
  try {
    if (req.user!.role === 'parent') {
      const liveFilters=await getLiveParentStudentFilters(req.user!.id);
      if(liveFilters===null)return res.status(403).json({error:'An active parent account is required.'});
      let studentIds:string[]=[];
      if(liveFilters.length){
        const children=await StudentModel.find({$or:liveFilters}).select('record_id').lean();
        studentIds=children.map(s=>String(s.record_id||(s as any)._id));
      }
      const rows=await StudentSupportRequestModel.find({student_id:{$in:studentIds}}).sort({created_at:-1}).limit(100).lean();
      return res.json({requests:rows});
    }
    const student = await findOwnedStudent(req, String(req.user!.linked_id || req.user!.id));
    if (!student) return res.status(403).json({error:'An active linked student profile is required.'});
    const studentId = String(student.record_id || (student as any)._id);
    const rows = await StudentSupportRequestModel.find({student_id:studentId,requested_by_user_id:req.user!.id}).sort({created_at:-1}).limit(100).lean();
    return res.json({requests:rows});
  } catch { return res.status(500).json({error:'Unable to load your support requests.'}); }
});

studentSupportRequestsRouter.post('/student/support-requests', authenticateToken, requireExactRole(['student','parent']), async (req: AuthenticatedRequest,res: Response) => {
  if (!ready(res)) return;
  const studentId=clean(req.body?.student_id,100), type=clean(req.body?.request_type,20), year=clean(req.body?.academic_year,9);
  const reason=clean(req.body?.reason,1200), support=clean(req.body?.requested_support,500);
  if (!studentId || !types.includes(type as typeof types[number]) || !validAcademicYear(year) || reason.length<10) return res.status(400).json({error:'Select a valid linked student and request type, provide a valid academic year, and explain the need in at least 10 characters.'});
  const session = await mongoose.startSession();
  try {
    const requestId='support_'+crypto.randomUUID();
    let row: any = null;
    await session.withTransaction(async () => {
      const student=await findOwnedStudent(req,studentId,session);
      if (!student) throw new SupportRequestError(403,'You may only apply for your own profile or a verified linked child.');
      const canonicalId=String(student.record_id||(student as any)._id);
      const duplicate=await StudentSupportRequestModel.findOne({
        student_id:canonicalId,academic_year:year,request_type:type,status:{$in:['Pending','Approved']},
      }).session(session).select('_id').lean();
      if (duplicate) throw new SupportRequestError(409,'An active request of this type already exists for this student and academic year.');
      const created=await StudentSupportRequestModel.create([{
        request_id:requestId,student_id:canonicalId,student_name:String(student.full_name||''),
        class_name:String(student.class_name||''),section:String(student.section||''),
        requested_by_user_id:req.user!.id,requested_by_name:req.user!.name||'Student/Parent',
        requested_by_role:req.user!.role as 'student'|'parent',request_type:type,academic_year:year,
        reason,requested_support:support,status:'Pending',
      }],{session});
      row=created[0];
      await audit(session,req,'Submitted student support request',requestId,type+' · '+year+' · '+row.student_name);
    });
    return res.status(201).json({success:true,request:row});
  } catch (error: any) {
    return failure(res,error,'Unable to submit support request. No changes were committed.');
  } finally { await session.endSession(); }
});

studentSupportRequestsRouter.patch('/student/support-requests/:id/withdraw', authenticateToken, requireExactRole(['student','parent']), async (req: AuthenticatedRequest,res: Response) => {
  if (!ready(res)) return;
  const session = await mongoose.startSession();
  try {
    let row: any = null;
    await session.withTransaction(async () => {
      const requestId=clean(req.params.id,120);
      const current=await StudentSupportRequestModel.findOne({request_id:requestId,requested_by_user_id:req.user!.id,status:'Pending'}).session(session);
      if (!current) throw new SupportRequestError(404,'Pending support request not found.');
      const student=await findOwnedStudent(req,current.student_id,session);
      if (!student) throw new SupportRequestError(403,'You no longer have access to this student record.');
      row=await StudentSupportRequestModel.findOneAndUpdate(
        {request_id:requestId,requested_by_user_id:req.user!.id,status:'Pending'},
        {$set:{status:'Withdrawn'}},{new:true,session},
      );
      if (!row) throw new SupportRequestError(409,'This request has already changed.');
      await audit(session,req,'Withdrew student support request',row.request_id,row.request_type+' · '+row.academic_year);
    });
    return res.json({success:true,request:row});
  } catch (error: any) {
    return failure(res,error,'Unable to withdraw support request. No changes were committed.');
  } finally { await session.endSession(); }
});

studentSupportRequestsRouter.get('/admin/support-requests', authenticateToken, requireExactRole(['admin','super_admin']), async (_req: AuthenticatedRequest,res: Response) => {
  if (!ready(res)) return;
  try { const rows=await StudentSupportRequestModel.find({}).sort({created_at:-1}).limit(1000).lean(); return res.json({requests:rows}); }
  catch { return res.status(500).json({error:'Unable to load support requests.'}); }
});

studentSupportRequestsRouter.patch('/admin/support-requests/:id/review', authenticateToken, requireExactRole(['admin','super_admin']), async (req: AuthenticatedRequest,res: Response) => {
  if (!ready(res)) return;
  const id=clean(req.params.id,120), status=clean(req.body?.status,20), note=clean(req.body?.review_note,1000);
  if (!id || !['Approved','Rejected'].includes(status)) return res.status(400).json({error:'Choose Approve or Reject.'});
  if (status==='Rejected' && note.length<3) return res.status(400).json({error:'A reason is required when rejecting a request.'});
  const session = await mongoose.startSession();
  try {
    let row: any = null;
    await session.withTransaction(async () => {
      const current=await StudentSupportRequestModel.findOne({request_id:id}).session(session);
      if (!current) throw new SupportRequestError(404,'Support request not found.');
      if (current.status!=='Pending') throw new SupportRequestError(409,'Only pending requests can be reviewed.');
      row=await StudentSupportRequestModel.findOneAndUpdate(
        {request_id:id,status:'Pending'},
        {$set:{
          status,review_note:note,reviewed_by_user_id:req.user!.id,
          reviewed_by_name:req.user!.name||'School Admin',reviewed_at:new Date(),
        }},
        {returnDocument:'after',runValidators:true,session},
      );
      if (!row) throw new SupportRequestError(409,'This request has already been reviewed.');
      await audit(session,req,'Reviewed student support request',id,status+' · '+row.request_type);
    });
    return res.json({success:true,request:row});
  } catch (error: any) {
    return failure(res,error,'Unable to review support request. No changes were committed.');
  } finally { await session.endSession(); }
});
