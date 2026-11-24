import express,{type Response}from'express';
import mongoose from'mongoose';
import crypto from'crypto';
import{authenticateToken,requireExactRole,type AuthenticatedRequest}from'./auth.ts';
import{StudentModel,StudentGatePassModel,AuditLogModel}from'./models/index.ts';
export const studentGatePassRouter=express.Router();
studentGatePassRouter.use((_req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
const clean=(v:unknown,n:number)=>String(v??'').trim().replace(/\0/g,'').slice(0,n);
const ready=(res:Response)=>{if(mongoose.connection.readyState===1)return true;res.status(503).json({error:'Gate pass service is temporarily unavailable because the database is offline.'});return false;};
async function audit(session:mongoose.ClientSession,req:AuthenticatedRequest,action:string,id:string,details:string){
 await AuditLogModel.create([{user_id:req.user!.id,user_name:req.user!.name||'School Admin',user_role:req.user!.role,action,target_type:'StudentGatePass',target_id:id,details,timestamp:new Date().toISOString()}],{session});
}
studentGatePassRouter.get('/admin/gate-passes',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
 if(!ready(res))return;
 try{const status=clean(req.query.status,20);const filter=status&&['Issued','Returned','Cancelled'].includes(status)?{status}:{};const passes=await StudentGatePassModel.find(filter).sort({departure_at:-1}).limit(500).lean();return res.json({passes});}
 catch{return res.status(500).json({error:'Unable to load gate passes.'});}
});
studentGatePassRouter.post('/admin/gate-passes',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
 if(!ready(res))return;
 const studentId=clean(req.body?.student_id,80),reason=clean(req.body?.reason,500),destination=clean(req.body?.destination,160),phone=clean(req.body?.guardian_phone,30);
 const departure=new Date(req.body?.departure_at),expected=req.body?.expected_return_at?new Date(req.body.expected_return_at):undefined;
 if(studentId.length<2||reason.length<5||destination.length<2||!Number.isFinite(departure.getTime())||(expected&&(!Number.isFinite(expected.getTime())||expected<departure))|| (phone&&!/^[+0-9()\-\s]+$/.test(phone)) || (phone&&phone.replace(/\D/g,'').length<7))return res.status(400).json({error:'Provide a valid student, reason, destination, guardian phone and departure/return times.'});
 const session=await mongoose.startSession();
 try{
  let pass:any=null;
  await session.withTransaction(async()=>{
   const identity:Record<string,unknown>[]=[{record_id:studentId},{admission_no:studentId}];
   if(mongoose.Types.ObjectId.isValid(studentId))identity.push({_id:new mongoose.Types.ObjectId(studentId)});
   const student=await StudentModel.findOne({$or:identity}).session(session).select('record_id full_name class_name section academic_status').lean();
   if(!student||student.academic_status!=='Active')throw Object.assign(new Error('Select an active student record.'),{status:404});
   const created=await StudentGatePassModel.create([{
    pass_id:'gate_'+crypto.randomUUID(),student_id:String(student.record_id||(student as any)._id),
    student_name:String(student.full_name||''),class_name:String(student.class_name||''),section:String(student.section||''),
    reason,destination,guardian_phone:phone,departure_at:departure,expected_return_at:expected,status:'Issued',
    issued_by_user_id:req.user!.id,issued_by_name:req.user!.name||req.user!.email||'School Admin',
   }],{session});
   pass=created[0];
   await audit(session,req,'Issued student gate pass',pass.pass_id,pass.student_name+' · '+destination);
  });
  return res.status(201).json({success:true,pass});
 }catch(error:any){if(error?.status)return res.status(error.status).json({error:error.message});return res.status(500).json({error:'Unable to issue gate pass. No changes were committed.'});}
 finally{await session.endSession();}
});
studentGatePassRouter.patch('/admin/gate-passes/:id/return',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
 if(!ready(res))return;
 const session=await mongoose.startSession();
 try{
  let pass:any=null;
  await session.withTransaction(async()=>{
   pass=await StudentGatePassModel.findOneAndUpdate({pass_id:clean(req.params.id,120),status:'Issued'},{$set:{status:'Returned',returned_at:new Date(),return_note:clean(req.body?.return_note,500)}},{new:true,runValidators:true,session});
   if(!pass){const exists=await StudentGatePassModel.findOne({pass_id:clean(req.params.id,120)}).session(session).select('status').lean();if(!exists)throw Object.assign(new Error('Gate pass not found.'),{status:404});throw Object.assign(new Error('Only an issued gate pass can be marked returned.'),{status:409});}
   await audit(session,req,'Marked student gate pass returned',pass.pass_id,pass.student_name);
  });
  return res.json({success:true,pass});
 }catch(error:any){if(error?.status)return res.status(error.status).json({error:error.message});return res.status(500).json({error:'Unable to update gate pass. No changes were committed.'});}
 finally{await session.endSession();}
});
studentGatePassRouter.patch('/admin/gate-passes/:id/cancel',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
 if(!ready(res))return;
 const reason=clean(req.body?.reason,500);if(reason.length<3)return res.status(400).json({error:'A cancellation reason of at least 3 characters is required.'});
 const session=await mongoose.startSession();
 try{
  let pass:any=null;
  await session.withTransaction(async()=>{
   pass=await StudentGatePassModel.findOneAndUpdate({pass_id:clean(req.params.id,120),status:'Issued'},{$set:{status:'Cancelled',return_note:clean(req.body?.reason,500)}},{new:true,runValidators:true,session});
   if(!pass){const exists=await StudentGatePassModel.findOne({pass_id:clean(req.params.id,120)}).session(session).select('status').lean();if(!exists)throw Object.assign(new Error('Gate pass not found.'),{status:404});throw Object.assign(new Error('Only an issued gate pass can be cancelled.'),{status:409});}
   await audit(session,req,'Cancelled student gate pass',pass.pass_id,pass.student_name);
  });
  return res.json({success:true,pass});
 }catch(error:any){if(error?.status)return res.status(error.status).json({error:error.message});return res.status(500).json({error:'Unable to cancel gate pass. No changes were committed.'});}
 finally{await session.endSession();}
});
