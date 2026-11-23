import express,{type Response} from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import {authenticateToken,requireExactRole,type AuthenticatedRequest} from './auth.ts';
import {StudentModel,StudentProfileUpdateRequestModel,AuditLogModel} from './models/index.ts';
export const studentProfileUpdateRouter=express.Router();
const clean=(v:unknown,max:number)=>String(v??'').trim().slice(0,max);
const ready=(res:Response)=>{if(mongoose.connection.readyState===1)return true;res.status(503).json({error:'Profile update service is temporarily unavailable.'});return false;};
async function audit(req:AuthenticatedRequest,action:string,id:string,details:string,session:mongoose.ClientSession){
 await AuditLogModel.create([{
  user_id:req.user?.id||'unknown',user_name:req.user?.name||'User',user_role:req.user?.role||'unknown',
  action,target_type:'StudentProfileUpdateRequest',target_id:id,details,timestamp:new Date().toISOString()
 }],{session});
}
async function ownedStudent(req:AuthenticatedRequest,id:string,session?:mongoose.ClientSession){
 const clauses:Record<string,unknown>[]=[];
 if(req.user!.role==='parent'){
  clauses.push({parent_user_id:req.user!.id});
  for(const x of (req.user!.linked_student_ids||[]).map(String).slice(0,30))clauses.push({record_id:x},...(mongoose.Types.ObjectId.isValid(x)?[{_id:x}]:[]));
 }else{
  for(const x of [req.user!.id,req.user!.linked_id].filter(Boolean) as string[])clauses.push({user_id:x},{record_id:x},...(mongoose.Types.ObjectId.isValid(x)?[{_id:x}]:[]));
 }
 const identity:Record<string,unknown>[]=[{record_id:id}];
 if(mongoose.Types.ObjectId.isValid(id))identity.push({_id:id});
 if(!clauses.length)return null;
 const query=StudentModel.findOne({$and:[{$or:clauses},{$or:identity}]}).select('record_id full_name class_name section');
 if(session)query.session(session);
 return query.lean();
}
studentProfileUpdateRouter.get('/student/profile-update-requests',authenticateToken,requireExactRole(['student','parent']),async(req:AuthenticatedRequest,res:Response)=>{
 if(!ready(res))return;
 try{
  const rows=await StudentProfileUpdateRequestModel.find({requested_by_user_id:req.user!.id}).sort({created_at:-1}).limit(100).lean();
  return res.json({requests:rows});
 }catch{return res.status(500).json({error:'Unable to load profile update requests.'});}
});
studentProfileUpdateRouter.post('/student/profile-update-requests',authenticateToken,requireExactRole(['student','parent']),async(req:AuthenticatedRequest,res:Response)=>{
 if(!ready(res))return;
 const studentId=clean(req.body?.student_id,100),reason=clean(req.body?.reason,1000);
 const raw=req.body?.changes&&typeof req.body.changes==='object'?req.body.changes:{};
 const changes:Record<string,string>={};
 for(const key of ['contact_no','address','emergency_contact']){
  const value=clean((raw as Record<string,unknown>)[key],key==='address'?300:40);
  if(value)changes[key]=value;
 }
 if(!studentId||reason.length<5||!Object.values(changes).some(Boolean))
  return res.status(400).json({error:'Select a linked student, provide at least one proposed contact/address change, and explain the reason.'});
 // Reject clearly unauthorized requests before opening a write transaction. Ownership is
 // deliberately re-checked again inside the transaction to close the TOCTOU window.
 try{
  const preflightStudent=await ownedStudent(req,studentId);
  if(!preflightStudent)
   return res.status(403).json({error:'You may only request changes for your own profile or a verified linked child.'});
 }catch{
  return res.status(500).json({error:'Unable to verify student profile ownership.'});
 }
 const session=await mongoose.startSession();
 let created:any=null;
 try{
  await session.withTransaction(async()=>{
   const student=await ownedStudent(req,studentId,session);
   if(!student){const error:any=new Error('You may only request changes for your own profile or a verified linked child.');error.status=403;throw error;}
   const canonical=String(student.record_id||(student as any)._id);
   const [row]=await StudentProfileUpdateRequestModel.create([{
    request_id:'profile_'+crypto.randomUUID(),student_id:canonical,student_name:String(student.full_name||''),
    class_name:String(student.class_name||''),section:String(student.section||''),
    requested_by_user_id:req.user!.id,requested_by_name:req.user!.name||'Student/Parent',
    requested_by_role:req.user!.role as 'student'|'parent',changes,reason,status:'Pending'
   }],{session});
   await audit(req,'Submitted student profile update request',row.request_id,row.student_name,session);
   created=row;
  });
  return res.status(201).json({success:true,request:created});
 }catch(e:any){
  if(e?.code===11000)return res.status(409).json({error:'A profile update request is already pending for this student.'});
  if(e?.status===403)return res.status(403).json({error:e.message});
  return res.status(500).json({error:'Unable to submit profile update request.'});
 }finally{await session.endSession();}
});
studentProfileUpdateRouter.get('/admin/profile-update-requests',authenticateToken,requireExactRole(['admin','super_admin']),async(_req:AuthenticatedRequest,res:Response)=>{
 if(!ready(res))return;
 try{return res.json({requests:await StudentProfileUpdateRequestModel.find({}).sort({created_at:-1}).limit(1000).lean()});}
 catch{return res.status(500).json({error:'Unable to load profile update requests.'});}
});
studentProfileUpdateRouter.patch('/admin/profile-update-requests/:id/review',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
 if(!ready(res))return;
 const status=clean(req.body?.status,20),note=clean(req.body?.review_note,1000);
 if(!['Approved','Rejected'].includes(status)||(status==='Rejected'&&note.length<3))
  return res.status(400).json({error:'Choose a valid decision and provide a rejection reason.'});
 const session=await mongoose.startSession();
 let reviewed:any=null,missing=false;
 try{
  await session.withTransaction(async()=>{
   const row=await StudentProfileUpdateRequestModel.findOne({request_id:clean(req.params.id,120),status:'Pending'}).session(session);
   if(!row){missing=true;return;}
   if(status==='Approved'){
    const allowed:Record<string,string>={};
    for(const key of ['contact_no','address','emergency_contact']){
     const value=clean(row.changes?.[key as keyof typeof row.changes],key==='address'?300:40);
     if(value)allowed[key]=value;
    }
    if(!Object.keys(allowed).length){const error:any=new Error('No non-empty approved fields are available.');error.status=400;throw error;}
    const identity:Record<string,unknown>[]=[{record_id:row.student_id}];
    if(mongoose.Types.ObjectId.isValid(row.student_id))identity.push({_id:row.student_id});
    const result=await StudentModel.updateOne({$or:identity},{$set:allowed},{session});
    if(!result.matchedCount){const error:any=new Error('Student record was not found; no changes were applied.');error.status=404;throw error;}
   }
   const updated=await StudentProfileUpdateRequestModel.findOneAndUpdate(
    {request_id:row.request_id,status:'Pending'},
    {$set:{status,review_note:note,reviewed_by_user_id:req.user!.id,reviewed_by_name:req.user!.name||'Administrator',reviewed_at:new Date()}},
    {new:true,session}
   );
   if(!updated){const error:any=new Error('Request was already reviewed.');error.status=409;throw error;}
   await audit(req,'Reviewed student profile update request',updated.request_id,status+' · '+updated.student_name,session);
   reviewed=updated;
  });
  if(missing)return res.status(404).json({error:'Pending profile update request not found.'});
  return res.json({success:true,request:reviewed});
 }catch(e:any){
  if(e?.status)return res.status(e.status).json({error:e.message});
  return res.status(500).json({error:'Unable to review profile update request.'});
 }finally{await session.endSession();}
});
