import express,{type Response}from'express';
import mongoose from'mongoose';
import crypto from'crypto';
import{authenticateToken,requireExactRole,type AuthenticatedRequest}from'./auth.ts';
import{AuditLogModel,StudentModel,StudentPromotionModel}from'./models/index.ts';
export const studentPromotionRouter=express.Router();
const clean=(v:unknown,max:number)=>String(v??'').trim().slice(0,max);
const yearPattern=/^\d{4}-\d{4}$/;
const validAcademicYear=(value:string)=>yearPattern.test(value)&&Number(value.slice(5))===Number(value.slice(0,4))+1;
const ready=(res:Response)=>{if(mongoose.connection.readyState===1)return true;res.status(503).json({error:'Student promotion service is temporarily unavailable.'});return false;};
const dto=(r:any)=>({promotion_id:String(r.promotion_id),student_id:String(r.student_id),student_name:String(r.student_name),from_class:String(r.from_class),from_section:String(r.from_section||'A'),to_class:String(r.to_class),to_section:String(r.to_section||'A'),from_academic_year:String(r.from_academic_year),to_academic_year:String(r.to_academic_year),decision:r.decision,notes:String(r.notes||''),decided_by_name:String(r.decided_by_name||''),decided_at:r.decided_at?new Date(r.decided_at).toISOString():undefined,created_at:r.created_at?new Date(r.created_at).toISOString():undefined});
async function audit(session:mongoose.ClientSession,req:AuthenticatedRequest,action:string,id:string,details:string){
 await AuditLogModel.create([{user_id:req.user!.id,user_name:req.user!.name||'School Admin',user_role:req.user!.role,action,target_type:'StudentPromotion',target_id:id,details,timestamp:new Date().toISOString()}],{session});
}
studentPromotionRouter.get('/admin/student-promotions',authenticateToken,requireExactRole(['admin','super_admin']),async(_req:AuthenticatedRequest,res:Response)=>{
 res.set('Cache-Control','private, no-store');if(!ready(res))return;
 try{const rows=await StudentPromotionModel.find({}).sort({created_at:-1}).limit(1000).lean();return res.json({promotions:rows.map(dto)});}
 catch{return res.status(500).json({error:'Unable to load promotion records.'});}
});
studentPromotionRouter.post('/admin/student-promotions',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
 res.set('Cache-Control','private, no-store');if(!ready(res))return;
 const studentId=clean(req.body?.student_id,120),toClass=clean(req.body?.to_class,100),toSection=clean(req.body?.to_section,30)||'A';
 const toYear=clean(req.body?.to_academic_year,9),fromYear=clean(req.body?.from_academic_year,9),notes=clean(req.body?.notes,1500);
 if(!studentId||toClass.length<2||!validAcademicYear(fromYear)||!validAcademicYear(toYear)||Number(toYear.slice(0,4))!==Number(fromYear.slice(0,4))+1)return res.status(400).json({error:'Student, destination class and consecutive academic years (YYYY-YYYY) are required.'});
 const session=await mongoose.startSession();
 try{
  let promotion:any=null;
  await session.withTransaction(async()=>{
   const identity:Record<string,unknown>[]=[{record_id:studentId}];if(mongoose.Types.ObjectId.isValid(studentId))identity.push({_id:new mongoose.Types.ObjectId(studentId)});
   const student=await StudentModel.findOne({$or:identity}).session(session);
   if(!student)throw Object.assign(new Error('Student not found.'),{status:404});
   if(student.academic_status!=='Active')throw Object.assign(new Error('Only active students can be added to the promotion planner.'),{status:409});
   const canonical=String(student.record_id||(student as any)._id);
   const duplicate=await StudentPromotionModel.findOne({student_id:canonical,to_academic_year:toYear}).session(session).select('promotion_id').lean();
   if(duplicate)throw Object.assign(new Error('A promotion plan already exists for this student and academic year.'),{status:409});
   const id='promotion_'+crypto.randomUUID();
   const created=await StudentPromotionModel.create([{
    promotion_id:id,student_id:canonical,student_name:student.full_name,from_class:student.class_name,from_section:student.section||'A',
    to_class:toClass,to_section:toSection,from_academic_year:fromYear,to_academic_year:toYear,decision:'Pending',notes,
    decided_by_name:req.user!.name||'School Admin',
   }],{session});
   promotion=created[0];
   await audit(session,req,'Created student promotion plan',id,student.full_name+' · '+student.class_name+' → '+toClass+' · '+toYear);
  });
  return res.status(201).json({success:true,promotion:dto(promotion)});
 }catch(error:any){if(error?.status)return res.status(error.status).json({error:error.message});if(error?.code===11000)return res.status(409).json({error:'A promotion plan already exists for this student and academic year.'});return res.status(500).json({error:'Unable to create promotion plan. No changes were committed.'});}
 finally{await session.endSession();}
});
studentPromotionRouter.patch('/admin/student-promotions/:id',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
 res.set('Cache-Control','private, no-store');if(!ready(res))return;
 const decision=clean(req.body?.decision,20),notes=clean(req.body?.notes,1500);
 if(!['Promoted','Retained','Deferred'].includes(decision))return res.status(400).json({error:'Choose Promoted, Retained or Deferred.'});
 const session=await mongoose.startSession();
 try{
  let promotion:any=null;
  await session.withTransaction(async()=>{
   const id=clean(req.params.id,150);
   const existing=await StudentPromotionModel.findOne({promotion_id:id}).session(session);
   if(!existing)throw Object.assign(new Error('Promotion plan not found.'),{status:404});
   if(existing.decision!=='Pending')throw Object.assign(new Error('This promotion plan has already received a final decision.'),{status:409});
   if(decision==='Promoted'){
    const identity:Record<string,unknown>[]=[{record_id:existing.student_id}];if(mongoose.Types.ObjectId.isValid(existing.student_id))identity.push({_id:new mongoose.Types.ObjectId(existing.student_id)});
    const student=await StudentModel.findOne({$or:identity}).session(session);
    if(!student)throw Object.assign(new Error('Student record no longer exists; roster was not changed.'),{status:409});
    if(student.academic_status!=='Active')throw Object.assign(new Error('Only active students can be promoted.'),{status:409});
    if(student.class_name!==existing.from_class||String(student.section||'A')!==existing.from_section)throw Object.assign(new Error('Student class changed since this plan was created; refresh the plan before approving.'),{status:409});
    student.class_name=existing.to_class;student.section=existing.to_section;await student.save({session});
   }
   promotion=await StudentPromotionModel.findOneAndUpdate({promotion_id:id,decision:'Pending'},{$set:{decision,notes,decided_by_name:req.user!.name||'School Admin',decided_at:new Date()}},{new:true,runValidators:true,session});
   if(!promotion)throw Object.assign(new Error('This promotion plan has already been decided.'),{status:409});
   await audit(session,req,'Updated student promotion decision',id,promotion.student_name+' · '+decision);
  });
  return res.json({success:true,promotion:dto(promotion)});
 }catch(error:any){if(error?.status)return res.status(error.status).json({error:error.message});if(error?.code===11000)return res.status(409).json({error:'The destination class already has a conflicting student record.'});return res.status(500).json({error:'Unable to update promotion decision. No changes were committed.'});}
 finally{await session.endSession();}
});
studentPromotionRouter.delete('/admin/student-promotions/:id',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
 res.set('Cache-Control','private, no-store');if(!ready(res))return;
 const id=clean(req.params.id,150);if(!id)return res.status(400).json({error:'Invalid promotion plan ID.'});
 const session=await mongoose.startSession();
 try{
  await session.withTransaction(async()=>{
   const row=await StudentPromotionModel.findOneAndDelete({promotion_id:id},{session});
   if(!row)throw Object.assign(new Error('Promotion plan not found.'),{status:404});
   await audit(session,req,'Deleted student promotion plan',id,row.student_name);
  });
  return res.json({success:true});
 }catch(error:any){if(error?.status)return res.status(error.status).json({error:error.message});return res.status(500).json({error:'Unable to delete promotion plan. No changes were committed.'});}
 finally{await session.endSession();}
});
