import express, { type Response } from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { TeacherModel, TeacherLeaveRequestModel, TeacherSubstitutionModel, AuditLogModel } from './models/index.ts';
import { canAssignTeacherHomework } from './teacherHomeworkAccess.ts';

export const teacherSubstitutionRouter = express.Router();
const clean=(v:unknown,n:number)=>String(v??'').trim().slice(0,n);
const validDate=(v:string)=>/^\d{4}-\d{2}-\d{2}$/.test(v)&&!Number.isNaN(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const validTime=(v:string)=>/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v);
const ready=(res:Response)=>{if(mongoose.connection.readyState===1)return true;res.status(503).json({error:'Teacher substitution service is temporarily unavailable.'});return false;};
async function audit(req:AuthenticatedRequest,action:string,id:string,details:string){
  await AuditLogModel.create({user_id:req.user?.id||'unknown',user_name:req.user?.name||'User',user_role:req.user?.role||'unknown',action,target_type:'TeacherSubstitution',target_id:id,details,timestamp:new Date().toISOString()});
}
async function resolveTeacher(req:AuthenticatedRequest){
  const ids=[req.user?.id,req.user?.linked_id].filter((v):v is string=>Boolean(v));
  const clauses:Record<string,unknown>[]=ids.flatMap(id=>[{user_id:id},{record_id:id}]);
  if(req.user?.linked_id&&mongoose.Types.ObjectId.isValid(req.user.linked_id))clauses.push({_id:req.user.linked_id});
  const doc=clauses.length?await TeacherModel.findOne({$or:clauses,status:'Active'}).lean():null;
  if(!doc)return null;
  return {id:String(doc.record_id||doc._id),name:String(doc.name||''),subject:String(doc.subject||''),classes:Array.isArray(doc.classes)?doc.classes.map(String):[]};
}
async function findTeacher(id:string){
  const clauses:Record<string,unknown>[]=[{record_id:id}];
  if(mongoose.Types.ObjectId.isValid(id))clauses.push({_id:id});
  return TeacherModel.findOne({$or:clauses,status:'Active'}).lean();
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
  try{const teacher=await resolveTeacher(req);if(!teacher)return res.status(403).json({error:'An active linked teacher profile is required.'});
    const row=await TeacherSubstitutionModel.findOne({substitution_id:clean(req.params.id,120),substitute_teacher_id:teacher.id});
    if(!row)return res.status(404).json({error:'Cover assignment not found.'});
    if(status==='Acknowledged'&&row.status!=='Assigned')return res.status(409).json({error:'Only new assignments can be acknowledged.'});
    if(status==='Completed'&&row.status!=='Acknowledged')return res.status(409).json({error:'A cover assignment must be acknowledged before completion.'});
    row.status=status as 'Acknowledged'|'Completed';row.teacher_note=note;
    if(status==='Acknowledged')row.acknowledged_at=new Date();else row.completed_at=new Date();
    await row.save();await audit(req,'Updated teacher cover assignment',row.substitution_id,status+' · '+row.period_label);
    return res.json({success:true,substitution:row});
  }catch{return res.status(500).json({error:'Unable to update cover assignment.'});}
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
  if(!leaveId||!absentId||!substituteId||absentId===substituteId||!validDate(date)||date<new Date().toISOString().slice(0,10)||!validTime(start)||!validTime(end)||end<=start||!period||!className||!section||!subject){
    return res.status(400).json({error:'Choose an approved leave, two different teachers, a future date, valid time range, period, class, section and subject.'});
  }
  try{
    const leave=await TeacherLeaveRequestModel.findOne({request_id:leaveId,teacher_id:absentId,status:'Approved',from_date:{$lte:date},to_date:{$gte:date}}).lean();
    if(!leave)return res.status(409).json({error:'The absent teacher must have an approved leave covering this date.'});
    const [absent,substitute]=await Promise.all([findTeacher(absentId),findTeacher(substituteId)]);
    if(!absent||!substitute)return res.status(404).json({error:'Both teachers must have active linked teacher profiles.'});
    const absentIds=[String(absent.record_id||absent._id),String(absent.user_id||'')].filter(Boolean);
    const substituteIds=[String(substitute.record_id||substitute._id),String(substitute.user_id||'')].filter(Boolean);
    const absentAllowed=await canAssignTeacherHomework({id:String(absent.record_id||absent._id),classes:Array.isArray(absent.classes)?absent.classes.map(String):[],subject:String(absent.subject||'')},absentIds,className,section,subject);
    if(!absentAllowed)return res.status(403).json({error:'The absent teacher is not assigned to this class, section and subject.'});
    const substituteAllowed=await canAssignTeacherHomework({id:String(substitute.record_id||substitute._id),classes:Array.isArray(substitute.classes)?substitute.classes.map(String):[],subject:String(substitute.subject||'')},substituteIds,className,section,subject);
    if(!substituteAllowed)return res.status(403).json({error:'The substitute teacher is not qualified or assigned to this class, section and subject.'});
    const onLeave=await TeacherLeaveRequestModel.findOne({teacher_id:String(substitute.record_id||substitute._id),status:'Approved',from_date:{$lte:date},to_date:{$gte:date}}).lean();
    if(onLeave)return res.status(409).json({error:'The selected substitute teacher is also on approved leave on this date.'});
    const [teacherConflict,classConflict]=await Promise.all([
      TeacherSubstitutionModel.findOne({substitute_teacher_id:String(substitute.record_id||substitute._id),date,status:{$in:['Assigned','Acknowledged']},start_time:{$lt:end},end_time:{$gt:start}}).lean(),
      TeacherSubstitutionModel.findOne({date,class_name:className,section,status:{$in:['Assigned','Acknowledged']},start_time:{$lt:end},end_time:{$gt:start}}).lean(),
    ]);
    if(teacherConflict)return res.status(409).json({error:'The substitute teacher already has a cover assignment during this time.'});
    if(classConflict)return res.status(409).json({error:'This class and section already have a cover assignment during this time.'});
    const id='substitution_'+crypto.randomUUID();
    const row=await TeacherSubstitutionModel.create({
      substitution_id:id,leave_request_id:leaveId,date,start_time:start,end_time:end,period_label:period,
      class_name:className,section,subject,absent_teacher_id:String(absent.record_id||absent._id),absent_teacher_name:String(absent.name||''),
      substitute_teacher_id:String(substitute.record_id||substitute._id),substitute_teacher_name:String(substitute.name||''),
      reason, status:'Assigned',teacher_note:'',created_by_user_id:req.user!.id,created_by_name:req.user!.name||'School Admin',
    });
    await audit(req,'Assigned teacher class cover',id,row.substitute_teacher_name+' · '+date+' · '+period);
    return res.status(201).json({success:true,substitution:row});
  }catch{return res.status(500).json({error:'Unable to assign class cover.'});}
});

teacherSubstitutionRouter.patch('/admin/substitutions/:id/cancel',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  try{const row=await TeacherSubstitutionModel.findOne({substitution_id:clean(req.params.id,120)});
    if(!row)return res.status(404).json({error:'Cover assignment not found.'});
    if(!['Assigned','Acknowledged'].includes(row.status))return res.status(409).json({error:'Only active cover assignments can be cancelled.'});
    row.status='Cancelled';await row.save();await audit(req,'Cancelled teacher class cover',row.substitution_id,row.period_label);
    return res.json({success:true,substitution:row});
  }catch{return res.status(500).json({error:'Unable to cancel class cover.'});}
});
