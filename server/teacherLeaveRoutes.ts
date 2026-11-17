import express, { type Response } from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { TeacherModel, TeacherLeaveRequestModel, AuditLogModel } from './models/index.ts';

export const teacherLeaveRouter = express.Router();
const clean = (value: unknown, max: number) => String(value ?? '').trim().slice(0, max);
const leaveTypes = ['Sick','Casual','Emergency','Other'] as const;
const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value+'T00:00:00Z')) && new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
const ready = (res: Response) => { if(mongoose.connection.readyState===1)return true;res.status(503).json({error:'Teacher leave service is temporarily unavailable.'});return false; };
async function audit(req:AuthenticatedRequest,action:string,id:string,details:string){
  await AuditLogModel.create({user_id:req.user?.id||'unknown',user_name:req.user?.name||'User',user_role:req.user?.role||'unknown',action,target_type:'TeacherLeaveRequest',target_id:id,details,timestamp:new Date().toISOString()});
}
async function resolveTeacher(req:AuthenticatedRequest){
  const ids=[req.user?.id,req.user?.linked_id].filter((v):v is string=>Boolean(v));
  const clauses:Record<string,unknown>[]=ids.flatMap(id=>[{user_id:id},{record_id:id}]);
  if(req.user?.linked_id&&mongoose.Types.ObjectId.isValid(req.user.linked_id))clauses.push({_id:req.user.linked_id});
  const teacher=clauses.length?await TeacherModel.findOne({$or:clauses,status:'Active'}).lean():null;
  if(!teacher)return null;
  return {id:String(teacher.record_id||teacher._id),name:String(teacher.name||'')};
}

teacherLeaveRouter.get('/teacher/leave-requests',authenticateToken,requireExactRole(['teacher']),async(req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  try{const teacher=await resolveTeacher(req);if(!teacher)return res.status(403).json({error:'An active linked teacher profile is required.'});
    const rows=await TeacherLeaveRequestModel.find({teacher_id:teacher.id}).sort({from_date:-1,created_at:-1}).limit(200).lean();
    return res.json({requests:rows});
  }catch{return res.status(500).json({error:'Unable to load your leave requests.'});}
});

teacherLeaveRouter.post('/teacher/leave-requests',authenticateToken,requireExactRole(['teacher']),async(req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  const type=clean(req.body?.leave_type,20),from=clean(req.body?.from_date,10),to=clean(req.body?.to_date,10),reason=clean(req.body?.reason,1200);
  if(!leaveTypes.includes(type as typeof leaveTypes[number])||!validDate(from)||!validDate(to)||to<from||reason.length<10)return res.status(400).json({error:'Choose a leave type, valid date range, and provide a reason of at least 10 characters.'});
  const days=Math.floor((Date.parse(to+'T00:00:00Z')-Date.parse(from+'T00:00:00Z'))/86400000)+1;
  if(days>30)return res.status(400).json({error:'A single leave request cannot exceed 30 calendar days.'});
  if(from<new Date().toISOString().slice(0,10))return res.status(400).json({error:'Leave start date cannot be in the past.'});
  try{
    const teacher=await resolveTeacher(req);if(!teacher)return res.status(403).json({error:'An active linked teacher profile is required.'});
    const overlap=await TeacherLeaveRequestModel.findOne({teacher_id:teacher.id,status:{$in:['Pending','Approved']},from_date:{$lte:to},to_date:{$gte:from}}).lean();
    if(overlap)return res.status(409).json({error:'A pending or approved leave request already overlaps these dates.'});
    const id='tleave_'+crypto.randomUUID();
    const row=await TeacherLeaveRequestModel.create({request_id:id,teacher_id:teacher.id,teacher_name:teacher.name,teacher_user_id:req.user!.id,leave_type:type,from_date:from,to_date:to,total_days:days,reason,status:'Pending'});
    await audit(req,'Submitted teacher leave request',id,type+' · '+from+' to '+to);
    return res.status(201).json({success:true,request:row});
  }catch{return res.status(500).json({error:'Unable to submit leave request.'});}
});

teacherLeaveRouter.patch('/teacher/leave-requests/:id/cancel',authenticateToken,requireExactRole(['teacher']),async(req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  try{const teacher=await resolveTeacher(req);if(!teacher)return res.status(403).json({error:'An active linked teacher profile is required.'});
    const row=await TeacherLeaveRequestModel.findOne({request_id:clean(req.params.id,120),teacher_id:teacher.id,status:'Pending'});
    if(!row)return res.status(404).json({error:'Pending leave request not found.'});
    row.status='Cancelled';await row.save();await audit(req,'Cancelled teacher leave request',row.request_id,row.from_date+' to '+row.to_date);
    return res.json({success:true,request:row});
  }catch{return res.status(500).json({error:'Unable to cancel leave request.'});}
});

teacherLeaveRouter.get('/admin/teacher-leave-requests',authenticateToken,requireExactRole(['admin','super_admin']),async(_req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  try{const rows=await TeacherLeaveRequestModel.find({}).sort({status:1,from_date:1,created_at:-1}).limit(1000).lean();return res.json({requests:rows});}
  catch{return res.status(500).json({error:'Unable to load teacher leave requests.'});}
});

teacherLeaveRouter.patch('/admin/teacher-leave-requests/:id/review',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  const id=clean(req.params.id,120),status=clean(req.body?.status,20),note=clean(req.body?.review_note,1000);
  if(!id||!['Approved','Rejected'].includes(status))return res.status(400).json({error:'Choose Approve or Reject.'});
  if(status==='Rejected'&&note.length<3)return res.status(400).json({error:'A reason is required when rejecting a leave request.'});
  try{const row=await TeacherLeaveRequestModel.findOne({request_id:id});if(!row)return res.status(404).json({error:'Leave request not found.'});
    if(row.status!=='Pending')return res.status(409).json({error:'Only pending leave requests can be reviewed.'});
    row.status=status as 'Approved'|'Rejected';row.review_note=note;row.reviewed_by_user_id=req.user!.id;row.reviewed_by_name=req.user!.name||'School Admin';row.reviewed_at=new Date();await row.save();
    await audit(req,'Reviewed teacher leave request',id,status+' · '+row.teacher_name);
    return res.json({success:true,request:row});
  }catch{return res.status(500).json({error:'Unable to review teacher leave request.'});}
});
