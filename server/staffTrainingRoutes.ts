import express,{type Response}from'express';
import mongoose from'mongoose';
import crypto from'crypto';
import{authenticateToken,requireExactRole,type AuthenticatedRequest}from'./auth.ts';
import{AuditLogModel,StaffTrainingModel,TeacherModel,UserModel}from'./models/index.ts';
export const staffTrainingRouter=express.Router();
const statuses=['Planned','In Progress','Completed','Cancelled'] as const;
const transitions:Record<string,string[]>={Planned:['In Progress','Completed','Cancelled'],'In Progress':['Completed','Cancelled'],Completed:[],Cancelled:[]};
const clean=(value:unknown,max:number)=>String(value??'').trim().slice(0,max);
const validDate=(value:unknown)=>{if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;const date=new Date(value+'T00:00:00Z');return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value;};
const ready=(res:Response)=>{if(mongoose.connection.readyState===1)return true;res.status(503).json({error:'Staff training service is temporarily unavailable.'});return false;};

staffTrainingRouter.use('/admin/staff-training', authenticateToken, requireExactRole(['admin','super_admin']), async(req:AuthenticatedRequest,res:Response,next)=>{
 res.set('Cache-Control','private, no-store');
 if(!ready(res))return;
 try{
  const id=String(req.user?.id||'');
  const identity:Record<string,unknown>[]=[{record_id:id}];
  if(mongoose.Types.ObjectId.isValid(id)&&/^[a-fA-F0-9]{24}$/.test(id))identity.push({_id:new mongoose.Types.ObjectId(id)});
  const admin=await UserModel.findOne({$and:[{$or:identity},{role:{$in:['admin','super_admin']}},{status:'active'}]}).select('_id').lean();
  if(!admin)return res.status(403).json({error:'An active school administrator account is required.'});
  return next();
 }catch{return res.status(500).json({error:'Unable to verify administrator access.'});}
});
const toDto=(row:any)=>({
 training_id:String(row.training_id),teacher_id:String(row.teacher_id),teacher_name:String(row.teacher_name),
 title:String(row.title),provider:String(row.provider||''),training_type:String(row.training_type||''),
 start_date:String(row.start_date),end_date:String(row.end_date),hours:Number(row.hours),status:row.status,
 notes:String(row.notes||''),created_by_name:String(row.created_by_name||''),created_at:row.created_at?new Date(row.created_at).toISOString():undefined,
});
async function audit(session:mongoose.ClientSession,req:AuthenticatedRequest,action:string,id:string,details:string){
 await AuditLogModel.create([{user_id:req.user!.id,user_name:req.user!.name||'School Admin',user_role:req.user!.role,action,target_type:'StaffTraining',target_id:id,details,timestamp:new Date().toISOString()}],{session});
}
staffTrainingRouter.get('/admin/staff-training',async(_req:AuthenticatedRequest,res:Response)=>{
 res.set('Cache-Control','private, no-store');if(!ready(res))return;
 try{const rows=await StaffTrainingModel.find({}).sort({start_date:-1,created_at:-1}).limit(500).lean();return res.json({trainings:rows.map(toDto)});}
 catch{return res.status(500).json({error:'Unable to load staff training records.'});}
});
staffTrainingRouter.post('/admin/staff-training',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
 res.set('Cache-Control','private, no-store');if(!ready(res))return;
 const teacherId=clean(req.body?.teacher_id,120),title=clean(req.body?.title,160);
 const start=clean(req.body?.start_date,10),end=clean(req.body?.end_date,10),hours=Number(req.body?.hours);
 if(!teacherId||title.length<3||!validDate(start)||!validDate(end)||end<start||!Number.isFinite(hours)||hours<0.5||hours>1000||!Number.isInteger(hours*2))return res.status(400).json({error:'Teacher, a valid title, dates and training hours in 0.5-hour increments (0.5–1000) are required.'});
 const session=await mongoose.startSession();
 try{
  let dto:any=null;
  await session.withTransaction(async()=>{
   const teacher=await TeacherModel.findOne({$and:[{$or:[{record_id:teacherId},...(mongoose.Types.ObjectId.isValid(teacherId)?[{_id:teacherId}]:[])]},{status:'Active'}]}).session(session).lean();
   if(!teacher)throw Object.assign(new Error('Teacher not found.'),{status:404});
   const id='training_'+crypto.randomUUID();
   const created=await StaffTrainingModel.create([{
    training_id:id,teacher_id:String(teacher.record_id||teacher._id),teacher_name:String(teacher.name||''),title,
    provider:clean(req.body?.provider,120),training_type:clean(req.body?.training_type,80)||'Professional Development',
    start_date:start,end_date:end,hours,status:'Planned',notes:clean(req.body?.notes,2000),
    created_by_user_id:req.user!.id,created_by_name:req.user!.name||'School Admin',
   }],{session});
   dto=toDto(created[0]);
   await audit(session,req,'Created staff training record',id,String(teacher.name||'')+' · '+title);
  });
  return res.status(201).json({success:true,training:dto});
 }catch(error:any){if(error?.status)return res.status(error.status).json({error:error.message});return res.status(500).json({error:'Unable to create staff training record. No changes were committed.'});}
 finally{await session.endSession();}
});
staffTrainingRouter.patch('/admin/staff-training/:id',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
 res.set('Cache-Control','private, no-store');if(!ready(res))return;
 const status=clean(req.body?.status,30);if(!statuses.includes(status as any))return res.status(400).json({error:'A valid training status is required.'});
 const session=await mongoose.startSession();
 try{
  let dto:any=null;
  await session.withTransaction(async()=>{
   const id=clean(req.params.id,120),current=await StaffTrainingModel.findOne({training_id:id}).session(session);
   if(!current)throw Object.assign(new Error('Training record not found.'),{status:404});
   if(!transitions[current.status]?.includes(status))throw Object.assign(new Error('This training status transition is not allowed.'),{status:409});
   const updated=await StaffTrainingModel.findOneAndUpdate({training_id:id,status:current.status},{$set:{status}},{new:true,runValidators:true,session});
   if(!updated)throw Object.assign(new Error('This training record has already changed.'),{status:409});
   dto=toDto(updated);
   await audit(session,req,'Updated staff training status',id,updated.teacher_name+' · '+status);
  });
  return res.json({success:true,training:dto});
 }catch(error:any){if(error?.status)return res.status(error.status).json({error:error.message});return res.status(500).json({error:'Unable to update training status. No changes were committed.'});}
 finally{await session.endSession();}
});
staffTrainingRouter.delete('/admin/staff-training/:id',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
 res.set('Cache-Control','private, no-store');if(!ready(res))return;
 const id=clean(req.params.id,120);if(!id)return res.status(400).json({error:'Invalid training record ID.'});
 const session=await mongoose.startSession();
 try{
  await session.withTransaction(async()=>{
   const row=await StaffTrainingModel.findOneAndDelete({training_id:id},{session});
   if(!row)throw Object.assign(new Error('Training record not found.'),{status:404});
   await audit(session,req,'Deleted staff training record',id,row.teacher_name+' · '+row.title);
  });
  return res.json({success:true});
 }catch(error:any){if(error?.status)return res.status(error.status).json({error:error.message});return res.status(500).json({error:'Unable to delete training record. No changes were committed.'});}
 finally{await session.endSession();}
});
