import express,{type Response}from'express';
import mongoose from'mongoose';
import crypto from'crypto';
import{authenticateToken,requireExactRole,type AuthenticatedRequest}from'./auth.ts';
import{UserModel,StudentModel,StudentProfileUpdateRequestModel,AuditLogModel}from'./models/index.ts';
export const studentProfileUpdateRouter=express.Router();
studentProfileUpdateRouter.use((_req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
const clean=(v:unknown,max:number)=>String(v??'').trim().slice(0,max);
const ready=(res:Response)=>{if(mongoose.connection.readyState===1)return true;res.status(503).json({error:'Profile update service is temporarily unavailable.'});return false;};
async function audit(session:mongoose.ClientSession,req:AuthenticatedRequest,action:string,id:string,details:string){
 await AuditLogModel.create([{user_id:req.user?.id||'unknown',user_name:req.user?.name||'User',user_role:req.user?.role||'unknown',action,target_type:'StudentProfileUpdateRequest',target_id:id,details,timestamp:new Date().toISOString()}],{session});
}
async function liveParentFilters(userId:string,session?:mongoose.ClientSession){
 const parentIdentity:Record<string,unknown>[]=[{record_id:userId}];
 if(mongoose.Types.ObjectId.isValid(userId))parentIdentity.push({_id:new mongoose.Types.ObjectId(userId)});
 let query=UserModel.findOne({$and:[{$or:parentIdentity},{role:'parent'}]}).select('record_id linked_id linked_student_ids');
 if(session)query=query.session(session);
 const parent=await query.lean();if(!parent)return null;
 const parentIds=Array.from(new Set([userId,String(parent.record_id||''),String(parent._id||'')].filter(Boolean)));
 const linked=Array.from(new Set([...(Array.isArray(parent.linked_student_ids)?parent.linked_student_ids.map(String):[]),String(parent.linked_id||'')].map(v=>v.trim()).filter(Boolean)));
 if(!linked.length)return [];
 const studentIdentity:Record<string,unknown>[]=[{record_id:{$in:linked}}];
 const objectIds=linked.filter(v=>mongoose.Types.ObjectId.isValid(v)).map(v=>new mongoose.Types.ObjectId(v));
 if(objectIds.length)studentIdentity.push({_id:{$in:objectIds}});
 return [{$and:[{parent_user_id:{$in:parentIds}},{$or:studentIdentity}]}];
}
async function ownedStudent(req:AuthenticatedRequest,id:string,session?:mongoose.ClientSession){
 let access:Record<string,unknown>[]=[];
 if(req.user!.role==='parent'){
  const filters=await liveParentFilters(req.user!.id,session);
  if(!filters||!filters.length)return null;
  access=filters;
 }else{
  for(const value of [req.user!.id,req.user!.linked_id].filter((v):v is string=>Boolean(v))){
   access.push({user_id:value},{record_id:value},...(mongoose.Types.ObjectId.isValid(value)?[{_id:new mongoose.Types.ObjectId(value)}]:[]));
  }
 }
 const identity:Record<string,unknown>[]=[{record_id:id},{admission_no:id}];
 if(mongoose.Types.ObjectId.isValid(id))identity.push({_id:new mongoose.Types.ObjectId(id)});
 if(!access.length)return null;
 let query=StudentModel.findOne({$and:[{$or:access},{$or:identity}]}).select('record_id full_name class_name section academic_status contact_no address emergency_contact');
 if(session)query=query.session(session);
 return query.lean();
}
studentProfileUpdateRouter.get('/student/profile-update-requests',authenticateToken,requireExactRole(['student','parent']),async(req:AuthenticatedRequest,res:Response)=>{
 if(!ready(res))return;
 try{
  let studentIds:string[]=[];
  if(req.user!.role==='parent'){
   const filters=await liveParentFilters(req.user!.id);
   if(filters===null)return res.status(403).json({error:'An active parent account is required.'});
   if(filters.length){const children=await StudentModel.find({$or:filters}).select('record_id').lean();studentIds=children.map(s=>String(s.record_id||(s as any)._id));}
  }else{
   const student=await ownedStudent(req,String(req.user!.linked_id||req.user!.id));
   if(!student)return res.status(403).json({error:'An active linked student profile is required.'});
   studentIds=[String(student.record_id||(student as any)._id)];
  }
  const rows=await StudentProfileUpdateRequestModel.find({student_id:{$in:studentIds}}).sort({created_at:-1}).limit(100).lean();
  return res.json({requests:rows});
 }catch{return res.status(500).json({error:'Unable to load profile update requests.'});}
});
studentProfileUpdateRouter.post('/student/profile-update-requests',authenticateToken,requireExactRole(['student','parent']),async(req:AuthenticatedRequest,res:Response)=>{
 if(!ready(res))return;
 const studentId=clean(req.body?.student_id,100),reason=clean(req.body?.reason,1000),raw=req.body?.changes||{};
 const changes:Record<string,string>={};
 for(const key of ['contact_no','address','emergency_contact']){
  const value=clean(raw[key],key==='address'?300:40);
  if(value)changes[key]=value;
 }
 const phoneDigits=(changes.contact_no||'').replace(/\D/g,'');
 const emergencyDigits=(changes.emergency_contact||'').replace(/\D/g,'');
 if(!studentId||reason.length<5||!Object.keys(changes).length)return res.status(400).json({error:'Select a linked student, provide at least one proposed change, and explain the reason.'});
 if(changes.contact_no&&(!/^[+0-9()\-\s]+$/.test(changes.contact_no)||phoneDigits.length<7||phoneDigits.length>15))return res.status(400).json({error:'Provide a valid contact number.'});
 if(changes.emergency_contact&&(!/^[+0-9()\-\s]+$/.test(changes.emergency_contact)||emergencyDigits.length<7||emergencyDigits.length>15))return res.status(400).json({error:'Provide a valid emergency contact number.'});
 const session=await mongoose.startSession();
 try{
  let row:any=null;
  await session.withTransaction(async()=>{
   const student=await ownedStudent(req,studentId,session);
   if(!student||student.academic_status!=='Active')throw Object.assign(new Error('You may only request changes for your own active profile or a verified linked child.'),{status:403});
   const canonical=String(student.record_id||(student as any)._id);
   const pending=await StudentProfileUpdateRequestModel.findOne({student_id:canonical,status:'Pending'}).session(session).select('_id').lean();
   if(pending)throw Object.assign(new Error('A profile update request is already pending for this student.'),{status:409});
   const created=await StudentProfileUpdateRequestModel.create([{
    request_id:'profile_'+crypto.randomUUID(),student_id:canonical,student_name:String(student.full_name||''),
    class_name:String(student.class_name||''),section:String(student.section||''),
    requested_by_user_id:req.user!.id,requested_by_name:req.user!.name||'Student/Parent',
    requested_by_role:req.user!.role as 'student'|'parent',changes,
    original_values:{contact_no:String(student.contact_no||''),address:String(student.address||''),emergency_contact:String(student.emergency_contact||'')},
    reason,status:'Pending',
   }],{session});
   row=created[0];
   await audit(session,req,'Submitted student profile update request',row.request_id,row.student_name);
  });
  return res.status(201).json({success:true,request:row});
 }catch(error:any){
  if(error?.status)return res.status(error.status).json({error:error.message});
  if(error?.code===11000)return res.status(409).json({error:'A profile update request is already pending for this student.'});
  return res.status(500).json({error:'Unable to submit profile update request. No changes were committed.'});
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
 if(!['Approved','Rejected'].includes(status)||status==='Rejected'&&note.length<3)return res.status(400).json({error:'Choose a valid decision and provide a rejection reason.'});
 const session=await mongoose.startSession();
 try{
  let updated:any=null;
  await session.withTransaction(async()=>{
   const row=await StudentProfileUpdateRequestModel.findOne({request_id:clean(req.params.id,120),status:'Pending'}).session(session);
   if(!row)throw Object.assign(new Error('Pending profile update request not found or already reviewed.'),{status:409});
   if(status==='Approved'){
    const identity:Record<string,unknown>[]=[{record_id:row.student_id}];
    if(mongoose.Types.ObjectId.isValid(row.student_id))identity.push({_id:new mongoose.Types.ObjectId(row.student_id)});
    const student=await StudentModel.findOne({$or:identity}).session(session);
    if(!student)throw Object.assign(new Error('Student record was not found; no changes were applied.'),{status:404});
    if(student.academic_status!=='Active')throw Object.assign(new Error('Only an active student profile can be updated. No changes were applied.'),{status:409});
    const original=row.original_values||{};
    for(const key of Object.keys(row.changes||{}) as Array<'contact_no'|'address'|'emergency_contact'>){
     if(String((student as any)[key]||'')!==String((original as any)[key]||''))throw Object.assign(new Error('The student '+key.replaceAll('_',' ')+' changed after this request was submitted. Ask for a fresh request.'),{status:409});
    }
    Object.assign(student,row.changes);
    await student.save({session});
   }
   updated=await StudentProfileUpdateRequestModel.findOneAndUpdate(
    {request_id:row.request_id,status:'Pending'},
    {$set:{status,review_note:note,reviewed_by_user_id:req.user!.id,reviewed_by_name:req.user!.name||'Administrator',reviewed_at:new Date()}},
    {new:true,runValidators:true,session},
   );
   if(!updated)throw Object.assign(new Error('This request has already been reviewed.'),{status:409});
   await audit(session,req,'Reviewed student profile update request',updated.request_id,status+' · '+updated.student_name);
  });
  return res.json({success:true,request:updated});
 }catch(error:any){
  if(error?.status)return res.status(error.status).json({error:error.message});
  return res.status(500).json({error:'Unable to review profile update request. No changes were committed.'});
 }finally{await session.endSession();}
});
