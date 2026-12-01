import express, { type Response } from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { UserModel, StudentModel, ResultModel, ExamResultRecheckRequestModel, AuditLogModel } from './models/index.ts';

export const examResultRecheckRouter=express.Router();
examResultRecheckRouter.use((_req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
const clean=(v:unknown,n:number)=>String(v??'').trim().slice(0,n);
const ready=(res:Response)=>{if(mongoose.connection.readyState===1)return true;res.status(503).json({error:'Exam result recheck service is temporarily unavailable.'});return false;};
let cachedTransactionsSupported:boolean|null=null;
async function transactionsAvailable():Promise<boolean>{
  if(mongoose.connection.readyState!==1||!mongoose.connection.db)return false;
  if(cachedTransactionsSupported!==null)return cachedTransactionsSupported;
  try{
    const hello=await mongoose.connection.db.admin().command({hello:1});
    const topologyType=(mongoose.connection.getClient() as any).topology?.description?.type;
    cachedTransactionsSupported=Boolean(
      hello?.setName ||
      hello?.msg==='isdbgrid' ||
      topologyType==='ReplicaSetWithPrimary' ||
      topologyType==='ReplicaSetNoPrimary' ||
      topologyType==='Sharded'
    );
    return cachedTransactionsSupported;
  }catch{
    const topologyType=(mongoose.connection.getClient() as any).topology?.description?.type;
    cachedTransactionsSupported=topologyType==='ReplicaSetWithPrimary'||topologyType==='Sharded';
    return cachedTransactionsSupported;
  }
}
const requireTransactions=async(res:Response)=>{if(await transactionsAvailable())return true;res.status(503).json({error:'This operation requires MongoDB replica-set or sharded-cluster transaction support.'});return false;};
async function audit(session:mongoose.ClientSession,req:AuthenticatedRequest,action:string,id:string,details:string){
  await AuditLogModel.create([{user_id:req.user?.id||'unknown',user_name:req.user?.name||'User',user_role:req.user?.role||'unknown',action,target_type:'ExamResultRecheckRequest',target_id:id,details,timestamp:new Date().toISOString()}],{session});
}
async function liveParentFilters(userId:string,session?:mongoose.ClientSession){
  const parentIdentity:Record<string,unknown>[]=[{record_id:userId}];
  if(mongoose.Types.ObjectId.isValid(userId))parentIdentity.push({_id:new mongoose.Types.ObjectId(userId)});
  let query=UserModel.findOne({$and:[{$or:parentIdentity},{role:'parent'},{status:'active'}]}).select('record_id linked_id linked_student_ids');
  if(session)query=query.session(session);
  const parent=await query.lean();if(!parent)return null;
  const parentIds=Array.from(new Set([userId,String(parent.record_id||''),String(parent._id||'')].filter(Boolean)));
  const linked=Array.from(new Set([...(Array.isArray(parent.linked_student_ids)?parent.linked_student_ids.map(String):[]),String(parent.linked_id||'')].map(v=>v.trim()).filter(Boolean)));
  if(!linked.length)return [];
  const identity:Record<string,unknown>[]=[{record_id:{$in:linked}}];
  const objectIds=linked.filter(v=>mongoose.Types.ObjectId.isValid(v)).map(v=>new mongoose.Types.ObjectId(v));
  if(objectIds.length)identity.push({_id:{$in:objectIds}});
  return [{$and:[{parent_user_id:{$in:parentIds}},{$or:identity}]}];
}
async function findOwnedStudent(req:AuthenticatedRequest,studentId?:string,session?:mongoose.ClientSession){
 const identity:Record<string,unknown>[]=[];
 if(studentId){
  identity.push({record_id:studentId},{admission_no:studentId});
  if(mongoose.Types.ObjectId.isValid(studentId)&&/^[a-fA-F0-9]{24}$/.test(studentId))identity.push({_id:new mongoose.Types.ObjectId(studentId)});
 }
 if(req.user!.role==='parent'){
  const filters=await liveParentFilters(req.user!.id,session);
  if(!filters||!filters.length||!studentId)return null;
  let query=StudentModel.findOne({$and:[{$or:filters},{$or:identity}]})
   .select('record_id admission_no full_name class_name section academic_status');
  if(session)query=query.session(session);
  return query.lean();
 }

 const userIdentity:Record<string,unknown>[]=[{record_id:req.user!.id}];
 if(mongoose.Types.ObjectId.isValid(req.user!.id)&&/^[a-fA-F0-9]{24}$/.test(req.user!.id))userIdentity.push({_id:new mongoose.Types.ObjectId(req.user!.id)});
 let userQuery=UserModel.findOne({$and:[{$or:userIdentity},{role:'student'},{status:'active'}]}).select('record_id linked_id');
 if(session)userQuery=userQuery.session(session);
 const liveUser=await userQuery.lean();
 if(!liveUser)return null;
 const userIds=Array.from(new Set([req.user!.id,String(liveUser.record_id||''),String((liveUser as any)._id||'')].filter(Boolean)));

 let ownQuery=StudentModel.findOne({user_id:{$in:userIds}})
  .select('record_id admission_no full_name class_name section academic_status user_id');
 if(session)ownQuery=ownQuery.session(session);
 let student=await ownQuery.lean();
 if(!student){
  const liveLinkedId=String(liveUser.linked_id||'').trim();
  if(!liveLinkedId)return null;
  const linkedIdentity:Record<string,unknown>[]=[{record_id:liveLinkedId},{admission_no:liveLinkedId}];
  if(mongoose.Types.ObjectId.isValid(liveLinkedId)&&/^[a-fA-F0-9]{24}$/.test(liveLinkedId))linkedIdentity.push({_id:new mongoose.Types.ObjectId(liveLinkedId)});
  let linkedQuery=StudentModel.findOne({$and:[
   {$or:linkedIdentity},
   {$or:[{user_id:{$exists:false}},{user_id:null},{user_id:{$in:userIds}}]},
  ]}).select('record_id admission_no full_name class_name section academic_status user_id');
  if(session)linkedQuery=linkedQuery.session(session);
  student=await linkedQuery.lean();
 }
 if(!student)return null;
 if(studentId){
  const ownedIds=[student.record_id,(student as any)._id,student.admission_no].filter(Boolean).map(String);
  if(!ownedIds.includes(studentId))return null;
 }
 return student;
}
async function findPublishedResult(resultId:string,studentId:string,session?:mongoose.ClientSession){
  const identity:Record<string,unknown>[]=[{record_id:resultId}];
  if(mongoose.Types.ObjectId.isValid(resultId))identity.push({_id:resultId});
  const studentIds=[studentId];
  if(mongoose.Types.ObjectId.isValid(studentId))studentIds.push(studentId);
  let query=ResultModel.findOne({$and:[{$or:identity},{student_id:{$in:studentIds}},{published:{$ne:false}}]});
  if(session)query=query.session(session);
  return query;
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
      const filters=await liveParentFilters(req.user!.id);
      if(filters===null)return res.status(403).json({error:'An active parent account is required.'});
      if(filters.length){const children=await StudentModel.find({$and:[{$or:filters},{academic_status:'Active'}]}).select('record_id').lean();ids=children.map(s=>String(s.record_id||(s as any)._id));}
    }else{
      const own=await findOwnedStudent(req);
      if(!own||own.academic_status!=='Active')return res.status(403).json({error:'An active linked student profile is required.'});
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
  // Enforce live ownership before returning infrastructure capability details; repeat it inside the transaction to prevent TOCTOU.
  try{
    const preflightStudent=await findOwnedStudent(req,studentId);
    if(!preflightStudent||preflightStudent.academic_status!=='Active')return res.status(403).json({error:'You may only request a recheck for your own active profile or a verified linked child.'});
  }catch{return res.status(500).json({error:'Unable to verify the active student profile.'});}
  if(!await requireTransactions(res))return;
  const session=await mongoose.startSession();
  try{
    let row:any=null;
    await session.withTransaction(async()=>{
      const student=await findOwnedStudent(req,studentId,session);
      if(!student||student.academic_status!=='Active')throw Object.assign(new Error('You may only request a recheck for your own active profile or a verified linked child.'),{status:403});
      const canonicalId=String(student.record_id||(student as any)._id);
      const result=await findPublishedResult(resultId,canonicalId,session);
      if(!result)throw Object.assign(new Error('Published exam result not found for this student.'),{status:404});
      const subject=result.subjects.find((s:{subject_name:string;total_marks:number;obtained_marks:number;grade:string})=>String(s.subject_name).toLowerCase()===subjectName.toLowerCase());
      if(!subject)throw Object.assign(new Error('Subject not found in this published result.'),{status:404});
      const duplicate=await ExamResultRecheckRequestModel.findOne({result_id:String(result.record_id||result._id),subject_name:subject.subject_name,status:'Pending'}).session(session).lean();
      if(duplicate)throw Object.assign(new Error('A pending recheck request already exists for this subject.'),{status:409});
      const created=await ExamResultRecheckRequestModel.create([{
        request_id:'recheck_'+crypto.randomUUID(),result_id:String(result.record_id||result._id),exam_id:result.exam_id,
        exam_title:result.exam_title,student_id:canonicalId,student_name:String(student.full_name||result.student_name),
        class_name:String(student.class_name||result.class_name),section:String(student.section||result.section||'A'),
        subject_name:String(subject.subject_name),original_marks:Number(subject.obtained_marks),total_marks:Number(subject.total_marks),
        reason,requested_by_user_id:req.user!.id,requested_by_name:req.user!.name||'Student/Parent',
        requested_by_role:req.user!.role as 'student'|'parent',status:'Pending',
      }],{session});
      row=created[0];
      await audit(session,req,'Submitted exam result recheck',row.request_id,row.exam_title+' · '+row.subject_name);
    });
    return res.status(201).json({success:true,request:row});
  }catch(error:any){
    if(error?.status)return res.status(error.status).json({error:error.message});
    if(error?.code===11000)return res.status(409).json({error:'A pending recheck request already exists for this subject.'});
    return res.status(500).json({error:'Unable to submit result recheck request. No changes were committed.'});
  }finally{await session.endSession();}
});

examResultRecheckRouter.patch('/student/result-rechecks/:id/cancel',authenticateToken,requireExactRole(['student','parent']),async(req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  if(!await requireTransactions(res))return;
  const session=await mongoose.startSession();
  try{
    let updated:any=null;
    await session.withTransaction(async()=>{
      const row=await ExamResultRecheckRequestModel.findOne({request_id:clean(req.params.id,120),status:'Pending'}).session(session);
      if(!row)throw Object.assign(new Error('Pending recheck request not found.'),{status:404});
      const student=await findOwnedStudent(req,row.student_id,session);
      if(!student||student.academic_status!=='Active')throw Object.assign(new Error('You no longer have access to this active student record.'),{status:403});
      updated=await ExamResultRecheckRequestModel.findOneAndUpdate({request_id:row.request_id,status:'Pending'},{$set:{status:'Withdrawn'}},{new:true,session});
      if(!updated)throw Object.assign(new Error('This recheck request has already changed.'),{status:409});
      await audit(session,req,'Cancelled exam result recheck',updated.request_id,updated.subject_name);
    });
    return res.json({success:true,request:updated});
  }catch(error:any){if(error?.status)return res.status(error.status).json({error:error.message});return res.status(500).json({error:'Unable to cancel recheck request. No changes were committed.'});}
  finally{await session.endSession();}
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
  if(!await requireTransactions(res))return;
  const session=await mongoose.startSession();
  try{
    let updated:any=null;
    await session.withTransaction(async()=>{
      const row=await ExamResultRecheckRequestModel.findOne({request_id:id,status:'Pending'}).session(session);
      if(!row)throw Object.assign(new Error('Recheck request not found or already reviewed.'),{status:409});
      if(status==='Corrected'){
        const corrected=Number(correctedRaw);
        if(corrected<0||corrected>row.total_marks)throw Object.assign(new Error('Corrected marks must be between 0 and the subject total marks.'),{status:400});
        if(corrected===row.original_marks)throw Object.assign(new Error('Corrected marks must differ from the original marks. Choose Reviewed if no change is needed.'),{status:400});
        const result=await findPublishedResult(row.result_id,row.student_id,session);
        if(!result)throw Object.assign(new Error('The published result is no longer available.'),{status:409});
        const subject=result.subjects.find((s:{subject_name:string;total_marks:number;obtained_marks:number;grade:string})=>String(s.subject_name).toLowerCase()===row.subject_name.toLowerCase());
        if(!subject)throw Object.assign(new Error('The requested subject no longer exists in this result.'),{status:409});
        if(Number(subject.obtained_marks)!==row.original_marks)throw Object.assign(new Error('Marks changed after this recheck request was submitted. A fresh request is required.'),{status:409});
        subject.obtained_marks=corrected;subject.grade=subjectGrade(corrected,Number(subject.total_marks));
        const totalMarks=result.subjects.reduce((sum:number,s:{total_marks:number})=>sum+Number(s.total_marks),0);
        const obtainedMarks=result.subjects.reduce((sum:number,s:{obtained_marks:number})=>sum+Number(s.obtained_marks),0);
        const percentage=totalMarks>0?Number(((obtainedMarks/totalMarks)*100).toFixed(1)):0;
        result.total_marks=totalMarks;result.obtained_marks=obtainedMarks;result.percentage=percentage;result.overall_grade=overallGrade(percentage);
        await result.save({session});
        row.corrected_marks=corrected;
      }
      updated=await ExamResultRecheckRequestModel.findOneAndUpdate(
        {request_id:id,status:'Pending'},
        {$set:{status,review_note:note,reviewed_by_user_id:req.user!.id,reviewed_by_name:req.user!.name||'School Admin',reviewed_at:new Date(),...(status==='Corrected'?{corrected_marks:Number(correctedRaw)}:{})}},
        {new:true,runValidators:true,session},
      );
      if(!updated)throw Object.assign(new Error('This recheck request has already been reviewed.'),{status:409});
      await audit(session,req,'Reviewed exam result recheck',id,status+' · '+updated.subject_name);
    });
    return res.json({success:true,request:updated});
  }catch(error:any){
    if(error?.status)return res.status(error.status).json({error:error.message});
    return res.status(500).json({error:'Unable to review result recheck request. No changes were committed.'});
  }finally{await session.endSession();}
});
