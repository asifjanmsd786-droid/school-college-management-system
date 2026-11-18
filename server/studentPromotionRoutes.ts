import express, { type Response } from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { AuditLogModel, StudentModel, StudentPromotionModel } from './models/index.ts';

export const studentPromotionRouter=express.Router();
const clean=(v:unknown,max:number)=>String(v??'').trim().slice(0,max);
const yearPattern=/^\d{4}-\d{4}$/;
const ready=(res:Response)=>{if(mongoose.connection.readyState===1)return true;res.status(503).json({error:'Student promotion service is temporarily unavailable.'});return false;};
const dto=(r:any)=>({promotion_id:String(r.promotion_id),student_id:String(r.student_id),student_name:String(r.student_name),from_class:String(r.from_class),from_section:String(r.from_section||'A'),to_class:String(r.to_class),to_section:String(r.to_section||'A'),from_academic_year:String(r.from_academic_year),to_academic_year:String(r.to_academic_year),decision:r.decision,notes:String(r.notes||''),decided_by_name:String(r.decided_by_name||''),decided_at:r.decided_at?new Date(r.decided_at).toISOString():undefined,created_at:r.created_at?new Date(r.created_at).toISOString():undefined});
async function audit(req:AuthenticatedRequest,action:string,id:string,details:string){await AuditLogModel.create({user_id:req.user!.id,user_name:req.user!.name||'School Admin',user_role:req.user!.role,action,target_type:'StudentPromotion',target_id:id,details,timestamp:new Date().toISOString()});}
studentPromotionRouter.get('/admin/student-promotions',authenticateToken,requireExactRole(['admin','super_admin']),async(_req:AuthenticatedRequest,res:Response)=>{if(!ready(res))return;try{const rows=await StudentPromotionModel.find({}).sort({created_at:-1}).limit(1000).lean();return res.json({promotions:rows.map(dto)});}catch{return res.status(500).json({error:'Unable to load promotion records.'});}});
studentPromotionRouter.post('/admin/student-promotions',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
 if(!ready(res))return;
 const studentId=clean(req.body?.student_id,120),toClass=clean(req.body?.to_class,100),toSection=clean(req.body?.to_section,30)||'A',toYear=clean(req.body?.to_academic_year,9),notes=clean(req.body?.notes,1500);
 if(!studentId||!toClass||!yearPattern.test(toYear)||Number(toYear.slice(5))!==Number(toYear.slice(0,4))+1)return res.status(400).json({error:'Student, destination class and a consecutive academic year (YYYY-YYYY) are required.'});
 try{
  const student=await StudentModel.findOne({$or:[{record_id:studentId},...(mongoose.Types.ObjectId.isValid(studentId)?[{_id:studentId}]:[])]});
  if(!student)return res.status(404).json({error:'Student not found.'});
  if(student.academic_status!=='Active')return res.status(409).json({error:'Only active students can be added to the promotion planner.'});
  const fromYear=clean(req.body?.from_academic_year,9);
  if(!yearPattern.test(fromYear)||Number(fromYear.slice(5))!==Number(fromYear.slice(0,4))+1||Number(toYear.slice(0,4))!==Number(fromYear.slice(0,4))+1)return res.status(400).json({error:'The destination academic year must immediately follow the current academic year.'});
  const duplicate=await StudentPromotionModel.findOne({student_id:String(student.record_id||student._id),to_academic_year:toYear}).select({promotion_id:1}).lean();
  if(duplicate)return res.status(409).json({error:'A promotion plan already exists for this student and academic year.'});
  const id='promotion_'+crypto.randomUUID();
  const row=await StudentPromotionModel.create({promotion_id:id,student_id:String(student.record_id||student._id),student_name:student.full_name,from_class:student.class_name,from_section:student.section||'A',to_class:toClass,to_section:toSection,from_academic_year:fromYear,to_academic_year:toYear,decision:'Pending',notes,decided_by_name:req.user!.name||'School Admin'});
  await audit(req,'Created student promotion plan',id,student.full_name+' · '+student.class_name+' → '+toClass+' · '+toYear);
  return res.status(201).json({success:true,promotion:dto(row)});
 }catch(error:any){if(error?.code===11000)return res.status(409).json({error:'A promotion plan already exists for this student and academic year.'});return res.status(500).json({error:'Unable to create promotion plan.'});}
});
studentPromotionRouter.patch('/admin/student-promotions/:id',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
 if(!ready(res))return;
 const decision=req.body?.decision,notes=clean(req.body?.notes,1500);
 if(!['Promoted','Retained','Deferred'].includes(decision))return res.status(400).json({error:'Choose Promoted, Retained or Deferred.'});
 try{
  const existing=await StudentPromotionModel.findOne({promotion_id:clean(req.params.id,150)});
  if(!existing)return res.status(404).json({error:'Promotion plan not found.'});
  if(decision==='Promoted'){
   const student=await StudentModel.findOne({$or:[{record_id:existing.student_id},...(mongoose.Types.ObjectId.isValid(existing.student_id)?[{_id:existing.student_id}]:[])]});
   if(!student)return res.status(409).json({error:'Student record no longer exists; roster was not changed.'});
   if(student.class_name!==existing.from_class||String(student.section||'A')!==existing.from_section)return res.status(409).json({error:'Student class changed since this plan was created; refresh the plan before approving.'});
   student.class_name=existing.to_class;student.section=existing.to_section;await student.save();
  }
  existing.decision=decision;existing.notes=notes;existing.decided_by_name=req.user!.name||'School Admin';existing.decided_at=new Date();await existing.save();
  await audit(req,'Updated student promotion decision',existing.promotion_id,existing.student_name+' · '+decision);
  return res.json({success:true,promotion:dto(existing)});
 }catch(error:any){if(error?.code===11000)return res.status(409).json({error:'The destination class already has a conflicting student record.'});return res.status(500).json({error:'Unable to update promotion decision.'});}
});
studentPromotionRouter.delete('/admin/student-promotions/:id',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{if(!ready(res))return;try{const id=clean(req.params.id,150),row=await StudentPromotionModel.findOneAndDelete({promotion_id:id});if(!row)return res.status(404).json({error:'Promotion plan not found.'});await audit(req,'Deleted student promotion plan',id,row.student_name);return res.json({success:true});}catch{return res.status(500).json({error:'Unable to delete promotion plan.'});}});
