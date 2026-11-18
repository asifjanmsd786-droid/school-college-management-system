import express,{type Response} from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import {authenticateToken,requireExactRole,type AuthenticatedRequest} from './auth.ts';
import {StudentModel,StudentProfileUpdateRequestModel,AuditLogModel} from './models/index.ts';
export const studentProfileUpdateRouter=express.Router();
const clean=(v:unknown,max:number)=>String(v??'').trim().slice(0,max);
const ready=(res:Response)=>{if(mongoose.connection.readyState===1)return true;res.status(503).json({error:'Profile update service is temporarily unavailable.'});return false;};
async function audit(req:AuthenticatedRequest,action:string,id:string,details:string){await AuditLogModel.create({user_id:req.user?.id||'unknown',user_name:req.user?.name||'User',user_role:req.user?.role||'unknown',action,target_type:'StudentProfileUpdateRequest',target_id:id,details,timestamp:new Date().toISOString()});}
async function ownedStudent(req:AuthenticatedRequest,id:string){
 const clauses:Record<string,unknown>[]=[];
 if(req.user!.role==='parent'){clauses.push({parent_user_id:req.user!.id});for(const x of (req.user!.linked_student_ids||[]).map(String).slice(0,30))clauses.push({record_id:x},...(mongoose.Types.ObjectId.isValid(x)?[{_id:x}]:[]));}
 else {for(const x of [req.user!.id,req.user!.linked_id].filter(Boolean) as string[])clauses.push({user_id:x},{record_id:x},...(mongoose.Types.ObjectId.isValid(x)?[{_id:x}]:[]));}
 const identity:Record<string,unknown>[]=[{record_id:id}];if(mongoose.Types.ObjectId.isValid(id))identity.push({_id:id});
 if(!clauses.length)return null;
 return StudentModel.findOne({$and:[{$or:clauses},{$or:identity}]}).select('record_id full_name class_name section').lean();
}
studentProfileUpdateRouter.get('/student/profile-update-requests',authenticateToken,requireExactRole(['student','parent']),async(req:AuthenticatedRequest,res:Response)=>{
 if(!ready(res))return;try{const rows=await StudentProfileUpdateRequestModel.find({requested_by_user_id:req.user!.id}).sort({created_at:-1}).limit(100).lean();return res.json({requests:rows});}catch{return res.status(500).json({error:'Unable to load profile update requests.'});}
});
studentProfileUpdateRouter.post('/student/profile-update-requests',authenticateToken,requireExactRole(['student','parent']),async(req:AuthenticatedRequest,res:Response)=>{
 if(!ready(res))return;
 const studentId=clean(req.body?.student_id,100),reason=clean(req.body?.reason,1000);
 const raw=req.body?.changes||{},changes:Record<string,string>={};\n for(const key of ['contact_no','address','emergency_contact']){const value=clean(raw[key],key==='address'?300:40);if(value)changes[key]=value;}
 if(!studentId||reason.length<5||!Object.values(changes).some(Boolean))return res.status(400).json({error:'Select a linked student, provide at least one proposed contact/address change, and explain the reason.'});
 try{const student=await ownedStudent(req,studentId);if(!student)return res.status(403).json({error:'You may only request changes for your own profile or a verified linked child.'});
 const canonical=String(student.record_id||(student as any)._id);
 const pending=await StudentProfileUpdateRequestModel.findOne({student_id:canonical,requested_by_user_id:req.user!.id,status:'Pending'}).lean();
 if(pending)return res.status(409).json({error:'A profile update request is already pending for this student.'});
 const row=await StudentProfileUpdateRequestModel.create({request_id:'profile_'+crypto.randomUUID(),student_id:canonical,student_name:String(student.full_name||''),class_name:String(student.class_name||''),section:String(student.section||''),requested_by_user_id:req.user!.id,requested_by_name:req.user!.name||'Student/Parent',requested_by_role:req.user!.role as 'student'|'parent',changes,reason,status:'Pending'});
 await audit(req,'Submitted student profile update request',row.request_id,row.student_name);return res.status(201).json({success:true,request:row});
 }catch{return res.status(500).json({error:'Unable to submit profile update request.'});}
});
studentProfileUpdateRouter.get('/admin/profile-update-requests',authenticateToken,requireExactRole(['admin','super_admin']),async(_req:AuthenticatedRequest,res:Response)=>{
 if(!ready(res))return;try{return res.json({requests:await StudentProfileUpdateRequestModel.find({}).sort({created_at:-1}).limit(1000).lean()});}catch{return res.status(500).json({error:'Unable to load profile update requests.'});}
});
studentProfileUpdateRouter.patch('/admin/profile-update-requests/:id/review',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
 if(!ready(res))return;const status=clean(req.body?.status,20),note=clean(req.body?.review_note,1000);
 if(!['Approved','Rejected'].includes(status)||status==='Rejected'&&note.length<3)return res.status(400).json({error:'Choose a valid decision and provide a rejection reason.'});
 try{const row=await StudentProfileUpdateRequestModel.findOne({request_id:clean(req.params.id,120),status:'Pending'});if(!row)return res.status(404).json({error:'Pending profile update request not found.'});
 if(status==='Approved'){const identity:Record<string,unknown>[]=[{record_id:row.student_id}];if(mongoose.Types.ObjectId.isValid(row.student_id))identity.push({_id:row.student_id});const result=await StudentModel.updateOne({$or:identity},{$set:row.changes});if(!result.matchedCount)return res.status(404).json({error:'Student record was not found; no changes were applied.'});}
 row.status=status as 'Approved'|'Rejected';row.review_note=note;row.reviewed_by_user_id=req.user!.id;row.reviewed_by_name=req.user!.name||'Administrator';row.reviewed_at=new Date();await row.save();
 await audit(req,'Reviewed student profile update request',row.request_id,status+' · '+row.student_name);return res.json({success:true,request:row});
 }catch{return res.status(500).json({error:'Unable to review profile update request.'});}
});
