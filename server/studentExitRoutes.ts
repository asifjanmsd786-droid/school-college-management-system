import express, { type Response } from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { UserModel, StudentModel, StudentExitRequestModel, AuditLogModel } from './models/index.ts';

export const studentExitRouter=express.Router();
studentExitRouter.use((_req,res,next)=>{res.set('Cache-Control','private, no-store');next();});

const clean=(v:unknown,n:number)=>String(v??'').trim().slice(0,n);
const types=['Transfer','Withdrawal'] as const;
const departments=['finance','library','transport','academic'] as const;
const schoolToday=()=>{const parts=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Karachi',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());const values=Object.fromEntries(parts.map(part=>[part.type,part.value]));return values.year+'-'+values.month+'-'+values.day;};
const validDate=(v:string)=>/^\d{4}-\d{2}-\d{2}$/.test(v)&&!Number.isNaN(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const ready=(res:Response)=>{if(mongoose.connection.readyState===1)return true;res.status(503).json({error:'Student withdrawal and clearance service is temporarily unavailable.'});return false;};
async function audit(req:AuthenticatedRequest,action:string,id:string,details:string){
  await AuditLogModel.create({user_id:req.user?.id||'unknown',user_name:req.user?.name||'User',user_role:req.user?.role||'unknown',action,target_type:'StudentExitRequest',target_id:id,details,timestamp:new Date().toISOString()});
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
async function findOwnedStudent(req:AuthenticatedRequest,studentId:string){
  let access:Record<string,unknown>[]=[];
  if(req.user!.role==='parent'){
    const liveFilters=await getLiveParentStudentFilters(req.user!.id);
    if(!liveFilters||!liveFilters.length)return null;
    access=liveFilters;
  }else{
    const ids=[req.user!.id,req.user!.linked_id].filter((v):v is string=>Boolean(v));
    for(const id of ids)access.push({user_id:id},{record_id:id},...(mongoose.Types.ObjectId.isValid(id)?[{_id:id}]:[]));
  }
  const identity:Record<string,unknown>[]=[{record_id:studentId},{admission_no:studentId}];
  if(mongoose.Types.ObjectId.isValid(studentId))identity.push({_id:studentId});
  if(!access.length)return null;
  return StudentModel.findOne({$and:[{$or:access},{$or:identity}]}).select('record_id full_name class_name section').lean();
}

studentExitRouter.get('/student/exit-requests',authenticateToken,requireExactRole(['student','parent']),async(req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  try{
    let ids:string[]=[];
    if(req.user!.role==='parent'){
      const liveFilters=await getLiveParentStudentFilters(req.user!.id);
      if(liveFilters===null)return res.status(403).json({error:'An active parent account is required.'});
      if(liveFilters.length){
        const children=await StudentModel.find({$or:liveFilters}).select('record_id').lean();
        ids=children.map(s=>String(s.record_id||(s as any)._id));
      }
    }else{
      const own=await findOwnedStudent(req,String(req.user!.linked_id||req.user!.id));
      if(!own)return res.status(403).json({error:'An active linked student profile is required.'});
      ids=[String(own.record_id||(own as any)._id)];
    }
    const rows=await StudentExitRequestModel.find({student_id:{$in:ids}}).sort({created_at:-1}).limit(100).lean();
    return res.json({requests:rows});
  }catch{return res.status(500).json({error:'Unable to load exit requests.'});}
});

studentExitRouter.post('/student/exit-requests',authenticateToken,requireExactRole(['student','parent']),async(req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  const studentId=clean(req.body?.student_id,100),type=clean(req.body?.exit_type,20),date=clean(req.body?.effective_date,10);
  const destination=clean(req.body?.destination_school,200),reason=clean(req.body?.reason,1200);
  if(!studentId||!types.includes(type as typeof types[number])||!validDate(date)||date<schoolToday()||reason.length<10)return res.status(400).json({error:'Choose a linked student, exit type, future effective date and provide a reason of at least 10 characters.'});
  try{
    const student=await findOwnedStudent(req,studentId);
    if(!student)return res.status(403).json({error:'You may only request transfer or withdrawal for your own profile or a verified linked child.'});
    const canonicalId=String(student.record_id||(student as any)._id);
    const duplicate=await StudentExitRequestModel.findOne({student_id:canonicalId,status:{$in:['PendingClearance','ReadyForApproval']}}).lean();
    if(duplicate)return res.status(409).json({error:'An active transfer or withdrawal request already exists for this student.'});
    const row=await StudentExitRequestModel.create({
      request_id:'exit_'+crypto.randomUUID(),student_id:canonicalId,student_name:String(student.full_name||''),
      class_name:String(student.class_name||''),section:String(student.section||''),
      requested_by_user_id:req.user!.id,requested_by_name:req.user!.name||'Student/Parent',
      requested_by_role:req.user!.role as 'student'|'parent',exit_type:type,effective_date:date,
      destination_school:destination,reason,status:'PendingClearance',
      clearances:{finance:{status:'Pending'},library:{status:'Pending'},transport:{status:'Pending'},academic:{status:'Pending'}},
    });
    await audit(req,'Submitted student exit request',row.request_id,type+' · '+row.student_name);
    return res.status(201).json({success:true,request:row});
  }catch(error:any){if(error?.code===11000)return res.status(409).json({error:'An active transfer or withdrawal request already exists for this student.'});return res.status(500).json({error:'Unable to submit exit request.'});}
});

studentExitRouter.patch('/student/exit-requests/:id/cancel',authenticateToken,requireExactRole(['student','parent']),async(req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  try{
    const row=await StudentExitRequestModel.findOne({request_id:clean(req.params.id,120),status:{$in:['PendingClearance','ReadyForApproval']}});
    if(!row)return res.status(404).json({error:'Active exit request not found.'});
    const student=await findOwnedStudent(req,row.student_id);
    if(!student)return res.status(403).json({error:'You no longer have access to this student record.'});
    const updated=await StudentExitRequestModel.findOneAndUpdate(
      {_id:row._id,status:{$in:['PendingClearance','ReadyForApproval']}},
      {$set:{status:'Cancelled'}},
      {new:true},
    );
    if(!updated)return res.status(409).json({error:'This exit request has already been finalized or cancelled.'});
    await audit(req,'Cancelled student exit request',updated.request_id,updated.exit_type);
    return res.json({success:true,request:updated});
  }catch{return res.status(500).json({error:'Unable to cancel exit request.'});}
});

studentExitRouter.get('/admin/student-exit-requests',authenticateToken,requireExactRole(['admin','super_admin']),async(_req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  try{const rows=await StudentExitRequestModel.find({}).sort({created_at:-1}).limit(1000).lean();return res.json({requests:rows});}
  catch{return res.status(500).json({error:'Unable to load student exit requests.'});}
});

studentExitRouter.patch('/admin/student-exit-requests/:id/clearance',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  const id=clean(req.params.id,120),department=clean(req.body?.department,20),status=clean(req.body?.status,20),note=clean(req.body?.note,500);
  if(!id||!departments.includes(department as typeof departments[number])||!['Cleared','Waived'].includes(status))return res.status(400).json({error:'Choose a valid department and mark it Cleared or Waived.'});
  if(status==='Waived'&&note.length<3)return res.status(400).json({error:'A reason is required when a department clearance is waived.'});
  try{
    const clearancePath='clearances.'+department;
    const updated=await StudentExitRequestModel.findOneAndUpdate(
      {request_id:id,status:{$in:['PendingClearance','ReadyForApproval']},[clearancePath+'.status']:'Pending'},
      {$set:{[clearancePath]:{status,note,updated_by_user_id:req.user!.id,updated_by_name:req.user!.name||'School Admin',updated_at:new Date()}}},
      {new:true},
    );
    if(!updated){
      const existing=await StudentExitRequestModel.findOne({request_id:id}).select('status').lean();
      if(!existing)return res.status(404).json({error:'Exit request not found.'});
      return res.status(409).json({error:'This department clearance is already complete or the request has been finalized.'});
    }
    const allComplete=departments.every(key=>updated.clearances[key].status!=='Pending');
    let finalRow=updated;
    if(allComplete){
      const completionFilter:Record<string,unknown>={request_id:id,status:{$in:['PendingClearance','ReadyForApproval']}};
      for(const key of departments)completionFilter['clearances.'+key+'.status']={$in:['Cleared','Waived']};
      finalRow=await StudentExitRequestModel.findOneAndUpdate(
        completionFilter,
        {$set:{status:'ReadyForApproval'}},
        {new:true},
      )||await StudentExitRequestModel.findOne({request_id:id})||updated;
    }
    await audit(req,'Updated student exit clearance',id,department+' · '+status);
    return res.json({success:true,request:finalRow});
  }catch{return res.status(500).json({error:'Unable to update clearance.'});}
});

studentExitRouter.patch('/admin/student-exit-requests/:id/decision',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  const id=clean(req.params.id,120),status=clean(req.body?.status,20),note=clean(req.body?.decision_note,1000);
  if(!id||!['Approved','Rejected'].includes(status))return res.status(400).json({error:'Choose Approve or Reject.'});
  if(status==='Rejected'&&note.length<3)return res.status(400).json({error:'A reason is required when rejecting.'});
  try{
    const allowedStatus=status==='Approved'?'ReadyForApproval':{$in:['PendingClearance','ReadyForApproval']};
    const updated=await StudentExitRequestModel.findOneAndUpdate(
      {request_id:id,status:allowedStatus},
      {$set:{status,decision_note:note,decided_by_user_id:req.user!.id,decided_by_name:req.user!.name||'School Admin',decided_at:new Date()}},
      {new:true},
    );
    if(!updated){
      const existing=await StudentExitRequestModel.findOne({request_id:id}).select('status').lean();
      if(!existing)return res.status(404).json({error:'Exit request not found.'});
      if(status==='Approved'&&existing.status!=='ReadyForApproval')return res.status(409).json({error:'All four department clearances must be completed before final approval.'});
      return res.status(409).json({error:'This request has already received a final decision.'});
    }
    await audit(req,'Finalized student exit request',id,status+' · '+updated.student_name);
    return res.json({success:true,request:updated});
  }catch{return res.status(500).json({error:'Unable to finalize exit request.'});}
});
