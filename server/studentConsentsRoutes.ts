import express, { type Response } from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { StudentModel, StudentConsentModel, AuditLogModel } from './models/index.ts';

export const studentConsentsRouter=express.Router();
const clean=(v:unknown,n:number)=>String(v??'').trim().slice(0,n);
const ready=(res:Response)=>{if(mongoose.connection.readyState===1)return true;res.status(503).json({error:'Consent service is temporarily unavailable because the database is offline.'});return false;};
async function ownedStudent(req:AuthenticatedRequest,id:string){
 const u=req.user;if(!u)return null;const access:any[]=[];
 if(u.role==='student'){access.push({user_id:u.id});if(u.linked_id)access.push({record_id:u.linked_id});}
 if(u.role==='parent'){access.push({parent_user_id:u.id});for(const x of (Array.isArray(u.linked_student_ids)?u.linked_student_ids:[]).slice(0,20)){access.push({record_id:String(x)});if(mongoose.Types.ObjectId.isValid(String(x)))access.push({_id:String(x)});}}
 if(!access.length)return null;const ids:any[]=[{record_id:id}];if(mongoose.Types.ObjectId.isValid(id))ids.push({_id:id});
 return StudentModel.findOne({$and:[{$or:access},{$or:ids}]}).select('record_id full_name class_name section').lean();
}
async function audit(req:AuthenticatedRequest,action:string,id:string,details:string){await AuditLogModel.create({user_id:req.user?.id||'unknown',user_name:req.user?.name||'User',user_role:req.user?.role||'unknown',action,target_type:'StudentConsent',target_id:id,details,timestamp:new Date().toISOString()});}

studentConsentsRouter.get('/student/consents',authenticateToken,requireExactRole(['student','parent']),async(req:AuthenticatedRequest,res:Response)=>{
 if(!ready(res))return;try{const rows=await StudentConsentModel.find({submitted_by_user_id:req.user!.id}).sort({created_at:-1}).limit(100).lean();return res.json({consents:rows});}catch{return res.status(500).json({error:'Unable to load consent records.'});}
});
studentConsentsRouter.post('/student/consents',authenticateToken,requireExactRole(['student','parent']),async(req:AuthenticatedRequest,res:Response)=>{
 if(!ready(res))return;const studentId=clean(req.body?.student_id,100),title=clean(req.body?.activity_title,120),details=clean(req.body?.details,1000),guardian=clean(req.body?.guardian_name,100),relationship=clean(req.body?.guardian_relationship,50);
 if(!studentId||title.length<3||details.length<5||guardian.length<2||relationship.length<2||req.body?.consent_given!==true)return res.status(400).json({error:'Select a student, provide activity details and guardian information, and confirm consent.'});
 const dateRaw=req.body?.activity_date;const date=dateRaw?new Date(dateRaw):undefined;if(dateRaw&&(!date||Number.isNaN(date.getTime())))return res.status(400).json({error:'Provide a valid activity date.'});
 try{const student=await ownedStudent(req,studentId);if(!student)return res.status(403).json({error:'You may only submit consent for your own profile or a verified linked child.'});
 const duplicate=await StudentConsentModel.findOne({submitted_by_user_id:req.user!.id,student_id:String(student.record_id||student._id),activity_title:title,status:'Pending'}).lean();if(duplicate)return res.status(409).json({error:'A pending consent for this activity already exists.'});
 const id='consent_'+crypto.randomUUID();const row=await StudentConsentModel.create({consent_id:id,student_id:String(student.record_id||student._id),student_name:String(student.full_name||''),class_name:String(student.class_name||''),section:String(student.section||''),activity_title:title,activity_date:date,details,consent_given:true,submitted_by_user_id:req.user!.id,submitted_by_name:req.user!.name||'Student/Parent',submitted_by_role:req.user!.role,guardian_name:guardian,guardian_relationship:relationship,status:'Pending'});
 await audit(req,'Submitted student activity consent',id,title+' for '+row.student_name);return res.status(201).json({success:true,consent:row});
 }catch{return res.status(500).json({error:'Unable to submit consent.'});}
});
studentConsentsRouter.get('/admin/consents',authenticateToken,requireExactRole(['admin','super_admin']),async(_req:AuthenticatedRequest,res:Response)=>{
 if(!ready(res))return;try{return res.json({consents:await StudentConsentModel.find({}).sort({created_at:-1}).limit(500).lean()});}catch{return res.status(500).json({error:'Unable to load consent submissions.'});}
});
studentConsentsRouter.patch('/admin/consents/:id',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
 if(!ready(res))return;const id=clean(req.params.id,120),status=clean(req.body?.status,20),note=clean(req.body?.admin_note,1000);
 if(!id||!['Approved','Rejected'].includes(status))return res.status(400).json({error:'Choose Approved or Rejected.'});
 if(status==='Rejected'&&note.length<3)return res.status(400).json({error:'A reason is required when rejecting consent.'});
 try{const row=await StudentConsentModel.findOne({consent_id:id});if(!row)return res.status(404).json({error:'Consent submission not found.'});if(row.status!=='Pending')return res.status(409).json({error:'This consent has already been reviewed.'});
 row.status=status as 'Approved'|'Rejected';row.admin_note=note;row.reviewed_by_user_id=req.user!.id;row.reviewed_by_name=req.user!.name||'School Admin';row.reviewed_at=new Date();await row.save();await audit(req,'Reviewed student activity consent',id,status+(note?': '+note:''));return res.json({success:true,consent:row});
 }catch{return res.status(500).json({error:'Unable to review consent.'});}
});
