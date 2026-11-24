import express, { type Response } from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { UserModel, StudentModel, StudentPickupContactModel, AuditLogModel } from './models/index.ts';

export const studentPickupRouter=express.Router();
studentPickupRouter.use((_req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
const clean=(v:unknown,n:number)=>String(v??'').trim().slice(0,n);
const ready=(res:Response)=>{if(mongoose.connection.readyState===1)return true;res.status(503).json({error:'Authorized pickup contact service is temporarily unavailable.'});return false;};
async function audit(req:AuthenticatedRequest,action:string,id:string,details:string){
  await AuditLogModel.create({user_id:req.user?.id||'unknown',user_name:req.user?.name||'User',user_role:req.user?.role||'unknown',action,target_type:'StudentPickupContact',target_id:id,details,timestamp:new Date().toISOString()});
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

studentPickupRouter.get('/student/pickup-contacts',authenticateToken,requireExactRole(['student','parent']),async(req:AuthenticatedRequest,res:Response)=>{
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
      const rows=await StudentPickupContactModel.find({student_id:{$in:ids},created_by_user_id:req.user!.id}).select('contact_id student_id student_name class_name section contact_name relationship phone note status review_note created_at')
        .sort({created_at:-1}).limit(100).lean();
      return res.json({contacts:rows});
    }
    const own=await findOwnedStudent(req,String(req.user!.linked_id||req.user!.id));
    if(!own)return res.status(403).json({error:'An active linked student profile is required.'});
    const studentId=String(own.record_id||(own as any)._id);
    const rows=await StudentPickupContactModel.find({student_id:studentId,status:'Approved'}).select('contact_id student_id student_name class_name section contact_name relationship phone status created_at')
      .sort({created_at:-1}).limit(100).lean();
    return res.json({contacts:rows});
  }catch{return res.status(500).json({error:'Unable to load pickup contacts.'});}
});

studentPickupRouter.post('/parent/pickup-contacts',authenticateToken,requireExactRole(['parent']),async(req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  const studentId=clean(req.body?.student_id,100),name=clean(req.body?.contact_name,120),relationship=clean(req.body?.relationship,60);
  const phone=clean(req.body?.phone,32).replace(/[\s()-]/g,'');
  const note=clean(req.body?.note,300);
  if(!studentId||name.length<2||relationship.length<2||!(/^(?:03\d{9}|\+923\d{9})$/.test(phone)))return res.status(400).json({error:'Choose a linked child and provide a contact name, relationship and valid Pakistani mobile number.'});
  try{
    const student=await findOwnedStudent(req,studentId);
    if(!student)return res.status(403).json({error:'You may only add pickup contacts for a verified linked child.'});
    const canonicalId=String(student.record_id||(student as any)._id);
    const duplicate=await StudentPickupContactModel.findOne({student_id:canonicalId,phone,status:{$in:['Pending','Approved']}}).lean();
    if(duplicate)return res.status(409).json({error:'This mobile number already has an active pickup contact record for this student.'});
    const row=await StudentPickupContactModel.create({
      contact_id:'pickup_'+crypto.randomUUID(),student_id:canonicalId,student_name:String(student.full_name||''),
      class_name:String(student.class_name||''),section:String(student.section||''),contact_name:name,relationship,phone,note,
      status:'Pending',created_by_user_id:req.user!.id,created_by_name:req.user!.name||'Verified Parent',
    });
    await audit(req,'Submitted authorized pickup contact',row.contact_id,row.contact_name+' · '+row.student_name);
    return res.status(201).json({success:true,contact:row});
  }catch{return res.status(500).json({error:'Unable to add pickup contact.'});}
});

studentPickupRouter.patch('/parent/pickup-contacts/:id/revoke',authenticateToken,requireExactRole(['parent']),async(req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  try{
    const row=await StudentPickupContactModel.findOne({contact_id:clean(req.params.id,120),created_by_user_id:req.user!.id,status:{$in:['Pending','Approved']}});
    if(!row)return res.status(404).json({error:'Active pickup contact not found.'});
    const student=await findOwnedStudent(req,row.student_id);
    if(!student)return res.status(403).json({error:'You no longer have access to this student record.'});
    row.status='Revoked';row.revoked_at=new Date();await row.save();
    await audit(req,'Revoked authorized pickup contact',row.contact_id,row.contact_name);
    return res.json({success:true,contact:row});
  }catch{return res.status(500).json({error:'Unable to revoke pickup contact.'});}
});

studentPickupRouter.get('/admin/pickup-contacts',authenticateToken,requireExactRole(['admin','super_admin']),async(_req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  try{const rows=await StudentPickupContactModel.find({}).sort({created_at:-1}).limit(1000).lean();return res.json({contacts:rows});}
  catch{return res.status(500).json({error:'Unable to load pickup contact queue.'});}
});

studentPickupRouter.patch('/admin/pickup-contacts/:id/review',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  const id=clean(req.params.id,120),status=clean(req.body?.status,20),note=clean(req.body?.review_note,500);
  if(!id||!['Approved','Rejected'].includes(status))return res.status(400).json({error:'Choose Approve or Reject.'});
  if(status==='Rejected'&&note.length<3)return res.status(400).json({error:'A reason is required when rejecting a pickup contact.'});
  try{
    const row=await StudentPickupContactModel.findOne({contact_id:id});
    if(!row)return res.status(404).json({error:'Pickup contact not found.'});
    if(row.status!=='Pending')return res.status(409).json({error:'Only pending pickup contacts can be reviewed.'});
    row.status=status as 'Approved'|'Rejected';row.review_note=note;
    row.reviewed_by_user_id=req.user!.id;row.reviewed_by_name=req.user!.name||'School Admin';row.reviewed_at=new Date();
    await row.save();await audit(req,'Reviewed authorized pickup contact',id,status+' · '+row.student_name);
    return res.json({success:true,contact:row});
  }catch{return res.status(500).json({error:'Unable to review pickup contact.'});}
});
