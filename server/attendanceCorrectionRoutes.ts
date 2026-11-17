import express, { type Response } from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { StudentModel, AttendanceModel, AttendanceCorrectionRequestModel, AuditLogModel } from './models/index.ts';

export const attendanceCorrectionRouter=express.Router();
const clean=(v:unknown,n:number)=>String(v??'').trim().slice(0,n);
const statuses=['Present','Absent','Late','Leave'] as const;
const validDate=(v:string)=>/^\d{4}-\d{2}-\d{2}$/.test(v)&&!Number.isNaN(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const ready=(res:Response)=>{if(mongoose.connection.readyState===1)return true;res.status(503).json({error:'Attendance correction service is temporarily unavailable.'});return false;};
async function audit(req:AuthenticatedRequest,action:string,id:string,details:string){
  await AuditLogModel.create({user_id:req.user?.id||'unknown',user_name:req.user?.name||'User',user_role:req.user?.role||'unknown',action,target_type:'AttendanceCorrectionRequest',target_id:id,details,timestamp:new Date().toISOString()});
}
async function findOwnedStudent(req:AuthenticatedRequest,studentId:string){
  const access:Record<string,unknown>[]=[];
  if(req.user!.role==='parent'){
    access.push({parent_user_id:req.user!.id});
    const linked=Array.isArray(req.user!.linked_student_ids)?req.user!.linked_student_ids!.map(String).slice(0,30):[];
    for(const id of linked)access.push({record_id:id},...(mongoose.Types.ObjectId.isValid(id)?[{_id:id}]:[]));
  }else{
    const ids=[req.user!.id,req.user!.linked_id].filter((v):v is string=>Boolean(v));
    for(const id of ids)access.push({user_id:id},{record_id:id},...(mongoose.Types.ObjectId.isValid(id)?[{_id:id}]:[]));
  }
  const identity:Record<string,unknown>[]=[{record_id:studentId},{admission_no:studentId}];
  if(mongoose.Types.ObjectId.isValid(studentId))identity.push({_id:studentId});
  if(!access.length)return null;
  return StudentModel.findOne({$and:[{$or:access},{$or:identity}]}).select('record_id full_name class_name section').lean();
}

attendanceCorrectionRouter.get('/student/attendance-corrections',authenticateToken,requireExactRole(['student','parent']),async(req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  try{
    let ids:string[]=[];
    if(req.user!.role==='parent'){
      ids=Array.isArray(req.user!.linked_student_ids)?req.user!.linked_student_ids!.map(String).slice(0,30):[];
      const children=await StudentModel.find({parent_user_id:req.user!.id}).select('record_id').lean();
      ids=Array.from(new Set([...ids,...children.map(s=>String(s.record_id||(s as any)._id))]));
    }else{
      const own=await findOwnedStudent(req,String(req.user!.linked_id||req.user!.id));
      if(!own)return res.status(403).json({error:'An active linked student profile is required.'});
      ids=[String(own.record_id||(own as any)._id)];
    }
    const rows=await AttendanceCorrectionRequestModel.find({student_id:{$in:ids},requested_by_user_id:req.user!.id}).sort({created_at:-1}).limit(100).lean();
    return res.json({requests:rows});
  }catch{return res.status(500).json({error:'Unable to load attendance correction requests.'});}
});

attendanceCorrectionRouter.post('/student/attendance-corrections',authenticateToken,requireExactRole(['student','parent']),async(req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  const studentId=clean(req.body?.student_id,100),date=clean(req.body?.date,10),requested=clean(req.body?.requested_status,20),reason=clean(req.body?.reason,1200);
  if(!studentId||!validDate(date)||date>new Date().toISOString().slice(0,10)||!statuses.includes(requested as typeof statuses[number])||reason.length<10)return res.status(400).json({error:'Choose a linked student, past or current date, valid attendance status and reason of at least 10 characters.'});
  const daysOld=Math.floor((Date.now()-Date.parse(date+'T00:00:00Z'))/86400000);
  if(daysOld>14)return res.status(400).json({error:'Attendance corrections can only be requested within 14 days of the attendance date.'});
  try{
    const student=await findOwnedStudent(req,studentId);
    if(!student)return res.status(403).json({error:'You may only request corrections for your own profile or a verified linked child.'});
    const canonicalId=String(student.record_id||(student as any)._id);
    const existing=await AttendanceModel.findOne({student_id:canonicalId,date}).lean();
    const currentStatus=String(existing?.status||'Missing');
    if(currentStatus===requested)return res.status(409).json({error:'The attendance record already has the requested status.'});
    const pending=await AttendanceCorrectionRequestModel.findOne({student_id:canonicalId,date,status:'Pending'}).lean();
    if(pending)return res.status(409).json({error:'A pending correction request already exists for this student and date.'});
    const row=await AttendanceCorrectionRequestModel.create({
      request_id:'attcorr_'+crypto.randomUUID(),student_id:canonicalId,student_name:String(student.full_name||''),
      class_name:String(student.class_name||''),section:String(student.section||''),date,current_status:currentStatus,
      requested_status:requested,reason,requested_by_user_id:req.user!.id,
      requested_by_name:req.user!.name||'Student/Parent',requested_by_role:req.user!.role as 'student'|'parent',status:'Pending',
    });
    await audit(req,'Submitted attendance correction request',row.request_id,date+' · '+currentStatus+' → '+requested);
    return res.status(201).json({success:true,request:row});
  }catch{return res.status(500).json({error:'Unable to submit attendance correction request.'});}
});

attendanceCorrectionRouter.patch('/student/attendance-corrections/:id/cancel',authenticateToken,requireExactRole(['student','parent']),async(req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  try{
    const row=await AttendanceCorrectionRequestModel.findOne({request_id:clean(req.params.id,120),requested_by_user_id:req.user!.id,status:'Pending'});
    if(!row)return res.status(404).json({error:'Pending correction request not found.'});
    const student=await findOwnedStudent(req,row.student_id);
    if(!student)return res.status(403).json({error:'You no longer have access to this student record.'});
    row.status='Withdrawn';await row.save();await audit(req,'Cancelled attendance correction request',row.request_id,row.date);
    return res.json({success:true,request:row});
  }catch{return res.status(500).json({error:'Unable to cancel correction request.'});}
});

attendanceCorrectionRouter.get('/admin/attendance-corrections',authenticateToken,requireExactRole(['admin','super_admin']),async(_req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  try{const rows=await AttendanceCorrectionRequestModel.find({}).sort({status:1,date:-1,created_at:-1}).limit(1000).lean();return res.json({requests:rows});}
  catch{return res.status(500).json({error:'Unable to load correction queue.'});}
});

attendanceCorrectionRouter.patch('/admin/attendance-corrections/:id/review',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  const id=clean(req.params.id,120),status=clean(req.body?.status,20),note=clean(req.body?.review_note,1000);
  if(!id||!['Approved','Rejected'].includes(status))return res.status(400).json({error:'Choose Approve or Reject.'});
  if(status==='Rejected'&&note.length<3)return res.status(400).json({error:'A reason is required when rejecting a correction request.'});
  try{
    const row=await AttendanceCorrectionRequestModel.findOne({request_id:id});
    if(!row)return res.status(404).json({error:'Correction request not found.'});
    if(row.status!=='Pending')return res.status(409).json({error:'Only pending correction requests can be reviewed.'});
    if(status==='Approved'){
      const studentClauses:Record<string,unknown>[]=[{record_id:row.student_id}];
      if(mongoose.Types.ObjectId.isValid(row.student_id))studentClauses.push({_id:row.student_id});
      const student=await StudentModel.findOne({$or:studentClauses}).select('record_id full_name class_name section').lean();
      if(!student)return res.status(409).json({error:'Student record no longer exists; correction cannot be applied.'});
      const latestAttendance=await AttendanceModel.findOne({student_id:row.student_id,date:row.date}).lean();
      const latestStatus=String(latestAttendance?.status||'Missing');
      if(latestStatus!==row.current_status)return res.status(409).json({error:'The attendance record changed after this request was submitted. Refresh and submit a new request if correction is still needed.'});
      if(latestStatus===row.requested_status)return res.status(409).json({error:'Attendance already has the requested status.'});
      await AttendanceModel.findOneAndUpdate(
        {student_id:row.student_id,date:row.date},
        {$set:{student_id:row.student_id,student_name:String(student.full_name||row.student_name),class_name:String(student.class_name||row.class_name),section:String(student.section||row.section),date:row.date,status:row.requested_status,remarks:'Approved attendance correction: '+row.reason,marked_by:'Admin Correction · '+(req.user!.name||'School Admin')}},
        {upsert:true,new:true,setDefaultsOnInsert:true},
      );
    }
    row.status=status as 'Approved'|'Rejected';row.review_note=note;
    row.reviewed_by_user_id=req.user!.id;row.reviewed_by_name=req.user!.name||'School Admin';row.reviewed_at=new Date();
    await row.save();await audit(req,'Reviewed attendance correction request',id,status+' · '+row.date);
    return res.json({success:true,request:row});
  }catch{return res.status(500).json({error:'Unable to review attendance correction request.'});}
});
