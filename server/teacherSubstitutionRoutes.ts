import express, { type Response } from 'express';
import mongoose, { type ClientSession } from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { UserModel, TeacherModel, TeacherLeaveRequestModel, TeacherSubstitutionModel, AuditLogModel } from './models/index.ts';
import { canAssignTeacherHomework } from './teacherHomeworkAccess.ts';

export const teacherSubstitutionRouter = express.Router();
teacherSubstitutionRouter.use((_req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
const clean=(v:unknown,n:number)=>String(v??'').trim().slice(0,n);
const validDate=(v:string)=>/^\d{4}-\d{2}-\d{2}$/.test(v)&&!Number.isNaN(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const validTime=(v:string)=>/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v);
const pakistanToday=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Karachi',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const pakistanClockMinutes=()=>{const parts=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Karachi',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date());const values=Object.fromEntries(parts.map(part=>[part.type,part.value]));return Number(values.hour)*60+Number(values.minute);};
const minuteSlots=(start:string,end:string)=>{
  const [sh,sm]=start.split(':').map(Number),[eh,em]=end.split(':').map(Number);
  const from=sh*60+sm,to=eh*60+em,slots:string[]=[];
  for(let minute=from;minute<to;minute++)slots.push(String(Math.floor(minute/60)).padStart(2,'0')+':'+String(minute%60).padStart(2,'0'));
  return slots;
};
const ready=(res:Response)=>{if(mongoose.connection.readyState===1)return true;res.status(503).json({error:'Teacher substitution service is temporarily unavailable.'});return false;};

class SubstitutionOperationError extends Error {
  constructor(public status:number,message:string){super(message);}
}
async function audit(session:ClientSession,req:AuthenticatedRequest,action:string,id:string,details:string){
  await AuditLogModel.create([{user_id:req.user?.id||'unknown',user_name:req.user?.name||'User',user_role:req.user?.role||'unknown',action,target_type:'TeacherSubstitution',target_id:id,details,timestamp:new Date().toISOString()}],{session});
}
function failure(res:Response,error:any,fallback:string){
  if(error instanceof SubstitutionOperationError)return res.status(error.status).json({error:error.message});
  if(error?.code===11000)return res.status(409).json({error:'The substitute teacher or class already has a cover assignment during this time.'});
  return res.status(500).json({error:fallback});
}
async function resolveTeacher(req:AuthenticatedRequest,session?:ClientSession){
  const userIdentity:Record<string,unknown>[]=[{record_id:req.user!.id}];
  if(mongoose.Types.ObjectId.isValid(req.user!.id)&&/^[a-fA-F0-9]{24}$/.test(req.user!.id))userIdentity.push({_id:new mongoose.Types.ObjectId(req.user!.id)});
  let userQuery=UserModel.findOne({$and:[{$or:userIdentity},{role:'teacher'},{status:'active'}]}).select('record_id linked_id');
  if(session)userQuery=userQuery.session(session);
  const liveUser=await userQuery.lean();
  if(!liveUser)return null;
  const userIds=Array.from(new Set([req.user!.id,String(liveUser.record_id||''),String((liveUser as any)._id||'')].filter(Boolean)));

  let teacherQuery=TeacherModel.findOne({user_id:{$in:userIds},status:'Active'});
  if(session)teacherQuery=teacherQuery.session(session);
  let doc=await teacherQuery.lean();

  // Legacy teacher profiles may not have user_id; only their current DB linked_id is a safe fallback.
  if(!doc){
    const linkedId=String(liveUser.linked_id||'').trim();
    if(!linkedId)return null;
    const linkedIdentity:Record<string,unknown>[]=[{record_id:linkedId}];
    if(mongoose.Types.ObjectId.isValid(linkedId)&&/^[a-fA-F0-9]{24}$/.test(linkedId))linkedIdentity.push({_id:new mongoose.Types.ObjectId(linkedId)});
    let linkedQuery=TeacherModel.findOne({$and:[{$or:linkedIdentity},{status:'Active'},{$or:[{user_id:{$exists:false}},{user_id:null},{user_id:{$in:userIds}}]}]});
    if(session)linkedQuery=linkedQuery.session(session);
    doc=await linkedQuery.lean();
  }
  if(!doc)return null;
  return {id:String(doc.record_id||doc._id),name:String(doc.name||''),subject:String(doc.subject||''),classes:Array.isArray(doc.classes)?doc.classes.map(String):[]};
}
async function findTeacher(id:string,session:ClientSession){
  const clauses:Record<string,unknown>[]=[{record_id:id}];
  if(mongoose.Types.ObjectId.isValid(id)&&/^[a-fA-F0-9]{24}$/.test(id))clauses.push({_id:new mongoose.Types.ObjectId(id)});
  return TeacherModel.findOne({$or:clauses,status:'Active'}).session(session).lean();
}

teacherSubstitutionRouter.get('/teacher/substitutions',authenticateToken,requireExactRole(['teacher']),async(req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  try{const teacher=await resolveTeacher(req);if(!teacher)return res.status(403).json({error:'An active linked teacher profile is required.'});
    const rows=await TeacherSubstitutionModel.find({substitute_teacher_id:teacher.id}).sort({date:1,start_time:1}).limit(300).lean();
    return res.json({substitutions:rows});
  }catch{return res.status(500).json({error:'Unable to load your cover assignments.'});}
});

teacherSubstitutionRouter.patch('/teacher/substitutions/:id',authenticateToken,requireExactRole(['teacher']),async(req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  const status=clean(req.body?.status,20),note=clean(req.body?.teacher_note,600);
  if(!['Acknowledged','Completed'].includes(status))return res.status(400).json({error:'Choose Acknowledge or Complete.'});
  const session=await mongoose.startSession();
  try{
    let row:any=null;
    await session.withTransaction(async()=>{
      const teacher=await resolveTeacher(req,session);
      if(!teacher)throw new SubstitutionOperationError(403,'An active linked teacher profile is required.');
      const current=await TeacherSubstitutionModel.findOne({substitution_id:clean(req.params.id,120),substitute_teacher_id:teacher.id}).session(session);
      if(!current)throw new SubstitutionOperationError(404,'Cover assignment not found.');
      const expected=status==='Acknowledged'?'Assigned':'Acknowledged';
      if(current.status!==expected)throw new SubstitutionOperationError(409,status==='Acknowledged'?'Only new assignments can be acknowledged.':'A cover assignment must be acknowledged before completion.');
      const now=new Date();
      row=await TeacherSubstitutionModel.findOneAndUpdate(
        {substitution_id:current.substitution_id,substitute_teacher_id:teacher.id,status:expected},
        {$set:{status,teacher_note:note,...(status==='Acknowledged'?{acknowledged_at:now}:{completed_at:now})}},
        {returnDocument:'after',runValidators:true,session},
      );
      if(!row)throw new SubstitutionOperationError(409,'This cover assignment has already changed.');
      await audit(session,req,'Updated teacher cover assignment',row.substitution_id,status+' · '+row.period_label);
    });
    return res.json({success:true,substitution:row});
  }catch(error:any){return failure(res,error,'Unable to update cover assignment. No changes were committed.');}
  finally{await session.endSession();}
});

teacherSubstitutionRouter.get('/admin/substitutions',authenticateToken,requireExactRole(['admin','super_admin']),async(_req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  try{const rows=await TeacherSubstitutionModel.find({}).sort({date:1,start_time:1}).limit(1000).lean();return res.json({substitutions:rows});}
  catch{return res.status(500).json({error:'Unable to load cover assignments.'});}
});

teacherSubstitutionRouter.post('/admin/substitutions',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  const leaveId=clean(req.body?.leave_request_id,120),absentId=clean(req.body?.absent_teacher_id,100),substituteId=clean(req.body?.substitute_teacher_id,100);
  const date=clean(req.body?.date,10),start=clean(req.body?.start_time,5),end=clean(req.body?.end_time,5);
  const period=clean(req.body?.period_label,80),className=clean(req.body?.class_name,120),section=clean(req.body?.section,60),subject=clean(req.body?.subject,120),reason=clean(req.body?.reason,600);
  if(!leaveId||!absentId||!substituteId||absentId===substituteId||!validDate(date)||date<pakistanToday()||!validTime(start)||!validTime(end)||end<=start||(date===pakistanToday()&&Number(start.slice(0,2))*60+Number(start.slice(3,5))<=pakistanClockMinutes())||!period||!className||!section||!subject){
    return res.status(400).json({error:'Choose an approved leave, two different teachers, a future date, valid time range, period, class, section and subject.'});
  }
  const slots=minuteSlots(start,end);
  const session=await mongoose.startSession();
  try{
    const id='substitution_'+crypto.randomUUID();
    let row:any=null;
    await session.withTransaction(async()=>{
      const leave=await TeacherLeaveRequestModel.findOne({request_id:leaveId,teacher_id:absentId,status:'Approved',from_date:{$lte:date},to_date:{$gte:date}}).session(session).lean();
      if(!leave)throw new SubstitutionOperationError(409,'The absent teacher must have an approved leave covering this date.');
      const [absent,substitute]=await Promise.all([findTeacher(absentId,session),findTeacher(substituteId,session)]);
      if(!absent||!substitute)throw new SubstitutionOperationError(404,'Both teachers must have active linked teacher profiles.');
      const absentIds=Array.from(new Set([String(absent.record_id||''),String(absent._id||''),String(absent.user_id||'')].filter(Boolean)));
      const substituteIds=Array.from(new Set([String(substitute.record_id||''),String(substitute._id||''),String(substitute.user_id||'')].filter(Boolean)));
      const onLeave=await TeacherLeaveRequestModel.findOne({teacher_id:String(substitute.record_id||substitute._id),status:'Approved',from_date:{$lte:date},to_date:{$gte:date}}).session(session).select('_id').lean();
      if(onLeave)throw new SubstitutionOperationError(409,'The selected substitute teacher is also on approved leave on this date.');
      // Report schedule conflicts before assignment-eligibility errors so an already-booked teacher is consistently rejected as a conflict.
      const [teacherConflict,classConflict]=await Promise.all([
        TeacherSubstitutionModel.findOne({substitute_teacher_id:String(substitute.record_id||substitute._id),date,minute_slots:{$in:slots},status:{$in:['Assigned','Acknowledged']}}).session(session).select('_id').lean(),
        TeacherSubstitutionModel.findOne({date,class_name:className,section,minute_slots:{$in:slots},status:{$in:['Assigned','Acknowledged']}}).session(session).select('_id').lean(),
      ]);
      if(teacherConflict)throw new SubstitutionOperationError(409,'The substitute teacher already has a cover assignment during this time.');
      if(classConflict)throw new SubstitutionOperationError(409,'This class and section already have a cover assignment during this time.');
      const absentAllowed=await canAssignTeacherHomework({id:String(absent.record_id||absent._id),classes:Array.isArray(absent.classes)?absent.classes.map(String):[],subject:String(absent.subject||'')},absentIds,className,section,subject,session);
      if(!absentAllowed)throw new SubstitutionOperationError(403,'The absent teacher is not assigned to this class, section and subject.');
      const substituteAllowed=await canAssignTeacherHomework({id:String(substitute.record_id||substitute._id),classes:Array.isArray(substitute.classes)?substitute.classes.map(String):[],subject:String(substitute.subject||'')},substituteIds,className,section,subject,session);
      if(!substituteAllowed)throw new SubstitutionOperationError(403,'The substitute teacher is not qualified or assigned to this class, section and subject.');
      const created=await TeacherSubstitutionModel.create([{
        substitution_id:id,leave_request_id:leaveId,date,start_time:start,end_time:end,minute_slots:slots,period_label:period,
        class_name:className,section,subject,absent_teacher_id:String(absent.record_id||absent._id),absent_teacher_name:String(absent.name||''),
        substitute_teacher_id:String(substitute.record_id||substitute._id),substitute_teacher_name:String(substitute.name||''),
        reason,status:'Assigned',teacher_note:'',created_by_user_id:req.user!.id,created_by_name:req.user!.name||'School Admin',
      }],{session});
      row=created[0];
      await audit(session,req,'Assigned teacher class cover',id,row.substitute_teacher_name+' · '+date+' · '+period);
    });
    return res.status(201).json({success:true,substitution:row});
  }catch(error:any){return failure(res,error,'Unable to assign class cover. No changes were committed.');}
  finally{await session.endSession();}
});

teacherSubstitutionRouter.patch('/admin/substitutions/:id/cancel',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  const session=await mongoose.startSession();
  try{
    let row:any=null;
    await session.withTransaction(async()=>{
      row=await TeacherSubstitutionModel.findOneAndUpdate(
        {substitution_id:clean(req.params.id,120),status:{$in:['Assigned','Acknowledged']}},
        {$set:{status:'Cancelled'}},{new:true,session},
      );
      if(!row)throw new SubstitutionOperationError(409,'Only active cover assignments can be cancelled.');
      await audit(session,req,'Cancelled teacher class cover',row.substitution_id,row.period_label);
    });
    return res.json({success:true,substitution:row});
  }catch(error:any){return failure(res,error,'Unable to cancel class cover. No changes were committed.');}
  finally{await session.endSession();}
});
