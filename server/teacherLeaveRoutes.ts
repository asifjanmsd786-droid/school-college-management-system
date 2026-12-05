import express, { type Response } from 'express';
import mongoose, { type ClientSession } from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { UserModel, TeacherModel, TeacherLeaveRequestModel, AuditLogModel } from './models/index.ts';

export const teacherLeaveRouter = express.Router();
teacherLeaveRouter.use((_req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
const clean = (value: unknown, max: number) => String(value ?? '').trim().slice(0, max);
const leaveTypes = ['Sick','Casual','Emergency','Other'] as const;
const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value+'T00:00:00Z')) && new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
const pakistanToday = () => new Intl.DateTimeFormat('en-CA', { timeZone:'Asia/Karachi', year:'numeric', month:'2-digit', day:'2-digit' }).format(new Date());
const dayKeys = (from: string, to: string) => {
  const result: string[] = [];
  for (let time = Date.parse(from+'T00:00:00Z'); time <= Date.parse(to+'T00:00:00Z'); time += 86400000) result.push(new Date(time).toISOString().slice(0,10));
  return result;
};
const ready = (res: Response) => { if(mongoose.connection.readyState===1)return true;res.status(503).json({error:'Teacher leave service is temporarily unavailable.'});return false; };

class LeaveOperationError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
async function audit(session: ClientSession, req: AuthenticatedRequest, action: string, id: string, details: string) {
  await AuditLogModel.create([{
    user_id:req.user?.id||'unknown', user_name:req.user?.name||'User', user_role:req.user?.role||'unknown',
    action, target_type:'TeacherLeaveRequest', target_id:id, details, timestamp:new Date().toISOString(),
  }], { session });
}
function failure(res: Response, error: any, fallback: string) {
  if (error instanceof LeaveOperationError) return res.status(error.status).json({error:error.message});
  if (error?.code === 11000) return res.status(409).json({error:'A pending or approved leave request already overlaps these dates.'});
  return res.status(500).json({error:fallback});
}
async function findLiveUser(userId: string, roles: string[], session?: ClientSession) {
  const identity: Record<string, unknown>[] = [{ record_id: userId }];
  if (mongoose.Types.ObjectId.isValid(userId) && /^[a-fA-F0-9]{24}$/.test(userId)) identity.push({ _id: new mongoose.Types.ObjectId(userId) });
  const query = UserModel.findOne({ $and: [{ $or: identity }, { role: { $in: roles } }, { status: 'active' }] });
  return (session ? query.session(session) : query).lean();
}
async function resolveTeacher(req: AuthenticatedRequest, session?: ClientSession) {
  const liveUser = await findLiveUser(req.user!.id, ['teacher'], session);
  if (!liveUser) return null;
  const userIds = Array.from(new Set([String(req.user!.id || ''), String(liveUser.record_id || ''), String(liveUser._id || '')].filter(Boolean)));
  let teacherQuery = userIds.length ? TeacherModel.findOne({ user_id: { $in: userIds }, status: 'Active' }) : null;
  let teacher = teacherQuery ? await (session ? teacherQuery.session(session) : teacherQuery).lean() : null;
  const liveLinkedId = String(liveUser.linked_id || '').trim();
  if (!teacher && liveLinkedId) {
    const identity: Record<string, unknown>[] = [{ record_id: liveLinkedId }];
    if (mongoose.Types.ObjectId.isValid(liveLinkedId) && /^[a-fA-F0-9]{24}$/.test(liveLinkedId)) identity.push({ _id: new mongoose.Types.ObjectId(liveLinkedId) });
    const linkedQuery = TeacherModel.findOne({ $or: identity, status: 'Active' });
    const linked = await (session ? linkedQuery.session(session) : linkedQuery).lean();
    if (linked && (!linked.user_id || userIds.includes(String(linked.user_id)))) teacher = linked;
  }
  if (!teacher) return null;
  return { id: String(teacher.record_id || teacher._id), name: String(teacher.name || ''), userId: String(liveUser.record_id || liveUser._id) };
}

teacherLeaveRouter.get('/teacher/my-leave-requests',authenticateToken,requireExactRole(['teacher']),async(req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  try{const teacher=await resolveTeacher(req);if(!teacher)return res.status(403).json({error:'An active linked teacher profile is required.'});
    const page=req.query.page===undefined?1:Number(req.query.page);
    const limit=req.query.limit===undefined?20:Number(req.query.limit);
    const offset=(page-1)*limit;
    if(!Number.isSafeInteger(page)||page<1||!Number.isSafeInteger(limit)||limit<1||limit>100||
       !Number.isSafeInteger(offset)||offset>Number.MAX_SAFE_INTEGER-limit){
      return res.status(400).json({error:'Page must be a positive whole number and limit must be between 1 and 100.'});
    }
    const filter={teacher_id:teacher.id};
    const [total,rows,statusRows]=await Promise.all([
      TeacherLeaveRequestModel.countDocuments(filter),
      TeacherLeaveRequestModel.find(filter).sort({from_date:-1,created_at:-1,request_id:1}).skip(offset).limit(limit).lean(),
      TeacherLeaveRequestModel.aggregate([{ $match: filter }, { $group: { _id: '$status', count: { $sum: 1 } } }]),
    ]);
    const statusCounts:Record<string,number>={Pending:0,Approved:0,Rejected:0,Cancelled:0};
    for(const item of statusRows)if(item._id in statusCounts)statusCounts[item._id]=item.count;
    return res.json({requests:rows,page,limit,total,has_more:offset+rows.length<total,status_counts:statusCounts});
  }catch{return res.status(500).json({error:'Unable to load your leave requests.'});}
});

teacherLeaveRouter.post('/teacher/my-leave-requests',authenticateToken,requireExactRole(['teacher']),async(req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  const type=clean(req.body?.leave_type,20),from=clean(req.body?.from_date,10),to=clean(req.body?.to_date,10),reason=clean(req.body?.reason,1200);
  if(!leaveTypes.includes(type as typeof leaveTypes[number])||!validDate(from)||!validDate(to)||to<from||reason.length<10)return res.status(400).json({error:'Choose a leave type, valid date range, and provide a reason of at least 10 characters.'});
  const days=dayKeys(from,to);
  if(days.length>30)return res.status(400).json({error:'A single leave request cannot exceed 30 calendar days.'});
  if(from<pakistanToday())return res.status(400).json({error:'Leave start date cannot be in the past.'});
  const session=await mongoose.startSession();
  try{
    const id='tleave_'+crypto.randomUUID();
    let row:any=null;
    await session.withTransaction(async()=>{
      const teacher=await resolveTeacher(req,session);
      if(!teacher)throw new LeaveOperationError(403,'An active linked teacher profile is required.');
      const overlap=await TeacherLeaveRequestModel.findOne({teacher_id:teacher.id,status:{$in:['Pending','Approved']},day_keys:{$in:days}}).session(session).select('_id').lean();
      if(overlap)throw new LeaveOperationError(409,'A pending or approved leave request already overlaps these dates.');
      const created=await TeacherLeaveRequestModel.create([{
        request_id:id,teacher_id:teacher.id,teacher_name:teacher.name,teacher_user_id:teacher.userId,
        leave_type:type,from_date:from,to_date:to,total_days:days.length,day_keys:days,reason,status:'Pending',
      }],{session});
      row=created[0];
      await audit(session,req,'Submitted teacher leave request',id,type+' · '+from+' to '+to);
    });
    return res.status(201).json({success:true,request:row});
  }catch(error:any){return failure(res,error,'Unable to submit leave request. No changes were committed.');}
  finally{await session.endSession();}
});

teacherLeaveRouter.patch('/teacher/my-leave-requests/:id/cancel',authenticateToken,requireExactRole(['teacher']),async(req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  const session=await mongoose.startSession();
  try{
    let row:any=null;
    await session.withTransaction(async()=>{
      const teacher=await resolveTeacher(req,session);
      if(!teacher)throw new LeaveOperationError(403,'An active linked teacher profile is required.');
      row=await TeacherLeaveRequestModel.findOneAndUpdate(
        {request_id:clean(req.params.id,120),teacher_id:teacher.id,status:'Pending'},
        {$set:{status:'Cancelled'}},{new:true,session},
      );
      if(!row)throw new LeaveOperationError(409,'Only a pending leave request can be cancelled.');
      await audit(session,req,'Cancelled teacher leave request',row.request_id,row.from_date+' to '+row.to_date);
    });
    return res.json({success:true,request:row});
  }catch(error:any){return failure(res,error,'Unable to cancel leave request. No changes were committed.');}
  finally{await session.endSession();}
});

teacherLeaveRouter.get('/admin/teacher-leave-requests',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  try{
    const admin=await findLiveUser(req.user!.id,['admin','super_admin']);
    if(!admin)return res.status(403).json({error:'An active school administrator account is required.'});
    const requestedStatus=String(req.query.status??'All');
    if(!['All','Pending','Approved','Rejected','Cancelled'].includes(requestedStatus))return res.status(400).json({error:'Choose a valid teacher leave status filter.'});
    const page=req.query.page===undefined?1:Number(req.query.page);
    const limit=req.query.limit===undefined?20:Number(req.query.limit);
    const offset=(page-1)*limit;
    if(!Number.isSafeInteger(page)||page<1||!Number.isSafeInteger(limit)||limit<1||limit>100||
       !Number.isSafeInteger(offset)||offset>Number.MAX_SAFE_INTEGER-limit)return res.status(400).json({error:'Page must be a positive whole number and limit must be between 1 and 100.'});
    const filter:Record<string,unknown>=requestedStatus==='All'?{}:{status:requestedStatus};
    const [total,rows,statusRows]=await Promise.all([
      TeacherLeaveRequestModel.countDocuments(filter),
      TeacherLeaveRequestModel.find(filter).sort({status:1,from_date:1,created_at:-1,request_id:1}).skip(offset).limit(limit).lean(),
      TeacherLeaveRequestModel.aggregate([{ $group:{_id:'$status',count:{$sum:1}} }]),
    ]);
    const statusCounts:Record<string,number>={Pending:0,Approved:0,Rejected:0,Cancelled:0};
    for(const item of statusRows)if(item._id in statusCounts)statusCounts[item._id]=item.count;
    return res.json({requests:rows,page,limit,total,has_more:offset+rows.length<total,status_counts:statusCounts});
  }catch{return res.status(500).json({error:'Unable to load teacher leave requests.'});}
});

teacherLeaveRouter.patch('/admin/teacher-leave-requests/:id/review',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  const id=clean(req.params.id,120),status=clean(req.body?.status,20),note=clean(req.body?.review_note,1000);
  if(!id||!['Approved','Rejected'].includes(status))return res.status(400).json({error:'Choose Approve or Reject.'});
  if(status==='Rejected'&&note.length<3)return res.status(400).json({error:'A reason is required when rejecting a leave request.'});
  const session=await mongoose.startSession();
  try{
    let row:any=null;
    await session.withTransaction(async()=>{
      const admin=await findLiveUser(req.user!.id,['admin','super_admin'],session);
      if(!admin)throw new LeaveOperationError(403,'An active school administrator account is required.');
      const current=await TeacherLeaveRequestModel.findOne({request_id:id}).session(session);
      if(!current)throw new LeaveOperationError(404,'Leave request not found.');
      if(current.status!=='Pending')throw new LeaveOperationError(409,'Only pending leave requests can be reviewed.');
      row=await TeacherLeaveRequestModel.findOneAndUpdate(
        {request_id:id,status:'Pending'},
        {$set:{status,review_note:note,reviewed_by_user_id:String(admin.record_id||admin._id),reviewed_by_name:String(admin.name||req.user!.name||'School Admin'),reviewed_at:new Date()}},
        {returnDocument:'after',runValidators:true,session},
      );
      if(!row)throw new LeaveOperationError(409,'This leave request has already been reviewed.');
      await audit(session,req,'Reviewed teacher leave request',id,status+' · '+row.teacher_name);
    });
    return res.json({success:true,request:row});
  }catch(error:any){return failure(res,error,'Unable to review teacher leave request. No changes were committed.');}
  finally{await session.endSession();}
});
