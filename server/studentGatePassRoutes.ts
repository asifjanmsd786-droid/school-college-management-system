import express,{type Response} from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import {authenticateToken,requireExactRole,type AuthenticatedRequest} from './auth.ts';
import {StudentGatePassModel,AuditLogModel} from './models/index.ts';
export const studentGatePassRouter=express.Router();
const clean=(v:unknown,n:number)=>String(v??'').trim().replace(/\0/g,'').slice(0,n);
const ready=(res:Response)=>{if(mongoose.connection.readyState===1)return true;res.status(503).json({error:'Gate pass service is temporarily unavailable because the database is offline.'});return false;};
async function audit(req:AuthenticatedRequest,action:string,id:string,details:string){await AuditLogModel.create({user_id:req.user!.id,user_name:req.user!.name||'School Admin',user_role:req.user!.role,action,target_type:'StudentGatePass',target_id:id,details,timestamp:new Date().toISOString()});}
studentGatePassRouter.get('/admin/gate-passes',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
 if(!ready(res))return;try{const status=clean(req.query.status,20);const filter=status&&['Issued','Returned','Cancelled'].includes(status)?{status}:{};const passes=await StudentGatePassModel.find(filter).sort({departure_at:-1}).limit(500).lean();return res.json({passes});}catch{return res.status(500).json({error:'Unable to load gate passes.'});}
});
studentGatePassRouter.post('/admin/gate-passes',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
 if(!ready(res))return;const studentId=clean(req.body?.student_id,80),studentName=clean(req.body?.student_name,120),className=clean(req.body?.class_name,80),section=clean(req.body?.section,40),reason=clean(req.body?.reason,500),destination=clean(req.body?.destination,160),phone=clean(req.body?.guardian_phone,30),departure=new Date(req.body?.departure_at),expected=req.body?.expected_return_at?new Date(req.body.expected_return_at):undefined;
 if(studentId.length<2||studentName.length<2||className.length<1||reason.length<5||destination.length<2||!Number.isFinite(departure.getTime())||(expected&&(!Number.isFinite(expected.getTime())||expected<departure)))return res.status(400).json({error:'Provide valid student details, reason, destination and departure/return times.'});
 try{const pass=await StudentGatePassModel.create({pass_id:'gate_'+crypto.randomUUID(),student_id:studentId,student_name:studentName,class_name:className,section,reason,destination,guardian_phone:phone,departure_at:departure,expected_return_at:expected,status:'Issued',issued_by_user_id:req.user!.id,issued_by_name:req.user!.name||req.user!.email||'School Admin'});await audit(req,'Issued student gate pass',pass.pass_id,studentName+' · '+destination);return res.status(201).json({success:true,pass});}catch{return res.status(500).json({error:'Unable to issue gate pass.'});}
});
studentGatePassRouter.patch('/admin/gate-passes/:id/return',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
 if(!ready(res))return;try{const pass=await StudentGatePassModel.findOne({pass_id:clean(req.params.id,120)});if(!pass)return res.status(404).json({error:'Gate pass not found.'});if(pass.status!=='Issued')return res.status(409).json({error:'Only an issued gate pass can be marked returned.'});pass.status='Returned';pass.returned_at=new Date();pass.return_note=clean(req.body?.return_note,500);await pass.save();await audit(req,'Marked student gate pass returned',pass.pass_id,pass.student_name);return res.json({success:true,pass});}catch{return res.status(500).json({error:'Unable to update gate pass.'});}
});
studentGatePassRouter.patch('/admin/gate-passes/:id/cancel',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
 if(!ready(res))return;try{const pass=await StudentGatePassModel.findOne({pass_id:clean(req.params.id,120)});if(!pass)return res.status(404).json({error:'Gate pass not found.'});if(pass.status!=='Issued')return res.status(409).json({error:'Only an issued gate pass can be cancelled.'});pass.status='Cancelled';pass.return_note=clean(req.body?.reason,500);await pass.save();await audit(req,'Cancelled student gate pass',pass.pass_id,pass.student_name);return res.json({success:true,pass});}catch{return res.status(500).json({error:'Unable to cancel gate pass.'});}
});
