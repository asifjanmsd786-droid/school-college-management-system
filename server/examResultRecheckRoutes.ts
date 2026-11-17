import express, { type Response } from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { StudentModel, ResultModel, ExamResultRecheckRequestModel, AuditLogModel } from './models/index.ts';

export const examResultRecheckRouter=express.Router();
const clean=(v:unknown,n:number)=>String(v??'').trim().slice(0,n);
const ready=(res:Response)=>{if(mongoose.connection.readyState===1)return true;res.status(503).json({error:'Exam result recheck service is temporarily unavailable.'});return false;};
async function audit(req:AuthenticatedRequest,action:string,id:string,details:string){
  await AuditLogModel.create({user_id:req.user?.id||'unknown',user_name:req.user?.name||'User',user_role:req.user?.role||'unknown',action,target_type:'ExamResultRecheckRequest',target_id:id,details,timestamp:new Date().toISOString()});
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
async function findPublishedResult(resultId:string,studentId:string){
  const identity:Record<string,unknown>[]=[{record_id:resultId}];
  if(mongoose.Types.ObjectId.isValid(resultId))identity.push({_id:resultId});
  const studentIds=[studentId];
  if(mongoose.Types.ObjectId.isValid(studentId))studentIds.push(studentId);
  return ResultModel.findOne({$and:[{$or:identity},{student_id:{$in:studentIds}},{published:{$ne:false}}]});
}
function subjectGrade(obtained:number,total:number){
  const pct=total>0?(obtained/total)*100:0;
  if(pct>=80)return 'A1';if(pct>=70)return 'A';if(pct>=60)return 'B';if(pct>=50)return 'C';if(pct>=40)return 'D';return 'F';
}
function overallGrade(pct:number){
  if(pct>=80)return 'A1 (Distinction)';if(pct>=70)return 'A (Excellent)';if(pct>=60)return 'B (Good)';if(pct>=50)return 'C (Satisfactory)';if(pct>=40)return 'D (Pass)';return 'F';
}

examResultRecheckRouter.get('/student/result-rechecks',authenticateToken,requireExactRole(['student','parent']),async(req:AuthenticatedRequest,res:Response)=>{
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
    const rows=await ExamResultRecheckRequestModel.find({student_id:{$in:ids}}).sort({created_at:-1}).limit(100).lean();
    return res.json({requests:rows});
  }catch{return res.status(500).json({error:'Unable to load result recheck requests.'});}
});

examResultRecheckRouter.post('/student/result-rechecks',authenticateToken,requireExactRole(['student','parent']),async(req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  const studentId=clean(req.body?.student_id,100),resultId=clean(req.body?.result_id,100),subjectName=clean(req.body?.subject_name,120),reason=clean(req.body?.reason,1200);
  if(!studentId||!resultId||!subjectName||reason.length<10)return res.status(400).json({error:'Choose a linked student and result subject, and provide a reason of at least 10 characters.'});
  try{
    const student=await findOwnedStudent(req,studentId);
    if(!student)return res.status(403).json({error:'You may only request a recheck for your own profile or a verified linked child.'});
    const canonicalId=String(student.record_id||(student as any)._id);
    const result=await findPublishedResult(resultId,canonicalId);
    if(!result)return res.status(404).json({error:'Published exam result not found for this student.'});
    const subject=result.subjects.find((s: { subject_name: string; total_marks: number; obtained_marks: number; grade: string })=>String(s.subject_name).toLowerCase()===subjectName.toLowerCase());
    if(!subject)return res.status(404).json({error:'Subject not found in this published result.'});
    const duplicate=await ExamResultRecheckRequestModel.findOne({result_id:String(result.record_id||result._id),subject_name:subject.subject_name,status:'Pending'}).lean();
    if(duplicate)return res.status(409).json({error:'A pending recheck request already exists for this subject.'});
    const row=await ExamResultRecheckRequestModel.create({
      request_id:'recheck_'+crypto.randomUUID(),result_id:String(result.record_id||result._id),exam_id:result.exam_id,
      exam_title:result.exam_title,student_id:canonicalId,student_name:String(student.full_name||result.student_name),
      class_name:String(student.class_name||result.class_name),section:String(student.section||result.section||'A'),
      subject_name:String(subject.subject_name),original_marks:Number(subject.obtained_marks),total_marks:Number(subject.total_marks),
      reason,requested_by_user_id:req.user!.id,requested_by_name:req.user!.name||'Student/Parent',
      requested_by_role:req.user!.role as 'student'|'parent',status:'Pending',
    });
    await audit(req,'Submitted exam result recheck',row.request_id,row.exam_title+' · '+row.subject_name);
    return res.status(201).json({success:true,request:row});
  }catch{return res.status(500).json({error:'Unable to submit result recheck request.'});}
});

examResultRecheckRouter.patch('/student/result-rechecks/:id/cancel',authenticateToken,requireExactRole(['student','parent']),async(req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  try{
    const row=await ExamResultRecheckRequestModel.findOne({request_id:clean(req.params.id,120),status:'Pending'});
    if(!row)return res.status(404).json({error:'Pending recheck request not found.'});
    const student=await findOwnedStudent(req,row.student_id);
    if(!student)return res.status(403).json({error:'You no longer have access to this student record.'});
    row.status='Withdrawn';await row.save();await audit(req,'Cancelled exam result recheck',row.request_id,row.subject_name);
    return res.json({success:true,request:row});
  }catch{return res.status(500).json({error:'Unable to cancel recheck request.'});}
});

examResultRecheckRouter.get('/admin/result-rechecks',authenticateToken,requireExactRole(['admin','super_admin']),async(_req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  try{const rows=await ExamResultRecheckRequestModel.find({}).sort({created_at:-1}).limit(1000).lean();return res.json({requests:rows});}
  catch{return res.status(500).json({error:'Unable to load recheck queue.'});}
});

examResultRecheckRouter.patch('/admin/result-rechecks/:id/review',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  const id=clean(req.params.id,120),status=clean(req.body?.status,20),note=clean(req.body?.review_note,1000);
  const correctedRaw=req.body?.corrected_marks;
  if(!id||!['Reviewed','Corrected','Rejected'].includes(status))return res.status(400).json({error:'Choose Reviewed, Corrected or Rejected.'});
  if(status==='Rejected'&&note.length<3)return res.status(400).json({error:'A reason is required when rejecting a recheck request.'});
  if(status==='Corrected'&&note.length<3)return res.status(400).json({error:'A review note is required when changing marks.'});
  if(status==='Corrected'&&(correctedRaw===undefined||!Number.isFinite(Number(correctedRaw))))return res.status(400).json({error:'Enter a valid corrected mark value.'});
  try{
    const row=await ExamResultRecheckRequestModel.findOne({request_id:id});
    if(!row)return res.status(404).json({error:'Recheck request not found.'});
    if(row.status!=='Pending')return res.status(409).json({error:'Only pending recheck requests can be reviewed.'});
    if(status==='Corrected'){
      const corrected=Number(correctedRaw);
      if(corrected<0||corrected>row.total_marks)return res.status(400).json({error:'Corrected marks must be between 0 and the subject total marks.'});
      if(corrected===row.original_marks)return res.status(400).json({error:'Corrected marks must differ from the original marks. Choose Reviewed if no change is needed.'});
      const result=await findPublishedResult(row.result_id,row.student_id);
      if(!result)return res.status(409).json({error:'The published result is no longer available.'});
      const subject=result.subjects.find((s: { subject_name: string; total_marks: number; obtained_marks: number; grade: string })=>String(s.subject_name).toLowerCase()===row.subject_name.toLowerCase());
      if(!subject)return res.status(409).json({error:'The requested subject no longer exists in this result.'});
      if(Number(subject.obtained_marks)!==row.original_marks)return res.status(409).json({error:'Marks changed after this recheck request was submitted. A fresh request is required.'});
      subject.obtained_marks=corrected;subject.grade=subjectGrade(corrected,Number(subject.total_marks));
      const totalMarks=result.subjects.reduce((sum: number,s: { total_marks: number })=>sum+Number(s.total_marks),0);
      const obtainedMarks=result.subjects.reduce((sum: number,s: { obtained_marks: number })=>sum+Number(s.obtained_marks),0);
      const percentage=totalMarks>0?Number(((obtainedMarks/totalMarks)*100).toFixed(1)):0;
      result.total_marks=totalMarks;result.obtained_marks=obtainedMarks;result.percentage=percentage;result.overall_grade=overallGrade(percentage);
      await result.save();row.corrected_marks=corrected;
    }
    row.status=status as 'Reviewed'|'Corrected'|'Rejected';row.review_note=note;
    row.reviewed_by_user_id=req.user!.id;row.reviewed_by_name=req.user!.name||'School Admin';row.reviewed_at=new Date();
    await row.save();await audit(req,'Reviewed exam result recheck',id,status+' · '+row.subject_name);
    return res.json({success:true,request:row});
  }catch{return res.status(500).json({error:'Unable to review result recheck request.'});}
});
