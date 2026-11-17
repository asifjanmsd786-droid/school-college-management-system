import express, { type Response } from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { StudentModel, SchoolEventModel, EventRSVPModel, AuditLogModel } from './models/index.ts';

export const eventRSVPRouter=express.Router();
const clean=(v:unknown,n:number)=>String(v??'').trim().slice(0,n);
const ready=(res:Response)=>{if(mongoose.connection.readyState===1)return true;res.status(503).json({error:'Event RSVP service is temporarily unavailable.'});return false;};
async function audit(req:AuthenticatedRequest,action:string,id:string,details:string){
  await AuditLogModel.create({user_id:req.user?.id||'unknown',user_name:req.user?.name||'User',user_role:req.user?.role||'unknown',action,target_type:'EventRSVP',target_id:id,details,timestamp:new Date().toISOString()});
}
async function findOwnedStudent(req:AuthenticatedRequest,studentId:string){
  const access:Record<string,unknown>[]=[];
  if(req.user!.role==='parent'){
    access.push({parent_user_id:req.user!.id});
    const linked=Array.isArray(req.user!.linked_student_ids)?req.user!.linked_student_ids!.map(String).slice(0,30):[];
    for(const id of linked)access.push({record_id:id},...(mongoose.Types.ObjectId.isValid(id)?[{_id:id}]:[]));
  }else{
    const ids=[req.user!.id,req.user!.linked_id].filter((v):v is string=>Boolean(v));
    for(const id of ids)access.push({user_id:id},{record_id:id},...(mongoose.Types.ObjectId.isValid(id)?[{_id:id}]:[]));
  }
  const identity:Record<string,unknown>[]=[{record_id:studentId},{admission_no:studentId}];
  if(mongoose.Types.ObjectId.isValid(studentId))identity.push({_id:studentId});
  if(!access.length)return null;
  return StudentModel.findOne({$and:[{$or:access},{$or:identity}]}).select('record_id full_name class_name section').lean();
}
async function findEvent(eventId:string){
  const clauses:Record<string,unknown>[]=[{record_id:eventId}];
  if(mongoose.Types.ObjectId.isValid(eventId))clauses.push({_id:eventId});
  return SchoolEventModel.findOne({$or:clauses}).lean();
}

eventRSVPRouter.get('/student/event-rsvps',authenticateToken,requireExactRole(['student','parent']),async(req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  try{
    let ids:string[]=[];
    if(req.user!.role==='parent'){
      ids=Array.isArray(req.user!.linked_student_ids)?req.user!.linked_student_ids!.map(String).slice(0,30):[];
      const children=await StudentModel.find({parent_user_id:req.user!.id}).select('record_id').lean();
      ids=Array.from(new Set([...ids,...children.map(s=>String(s.record_id||(s as any)._id))]));
    }else{
      const own=await findOwnedStudent(req,String(req.user!.linked_id||req.user!.id));
      if(!own)return res.status(403).json({error:'An active linked student profile is required.'});
      ids=[String(own.record_id||(own as any)._id)];
    }
    const rows=await EventRSVPModel.find({student_id:{$in:ids}}).sort({event_date:1,created_at:-1}).limit(300).lean();
    return res.json({rsvps:rows});
  }catch{return res.status(500).json({error:'Unable to load event responses.'});}
});

eventRSVPRouter.post('/student/event-rsvps',authenticateToken,requireExactRole(['student','parent']),async(req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  const studentId=clean(req.body?.student_id,100),eventId=clean(req.body?.event_id,100),response=clean(req.body?.response,20),note=clean(req.body?.note,500);
  if(!studentId||!eventId||!['Attending','NotAttending'].includes(response))return res.status(400).json({error:'Choose a linked student, event and attendance response.'});
  try{
    const student=await findOwnedStudent(req,studentId);
    if(!student)return res.status(403).json({error:'You may only respond for your own profile or a verified linked child.'});
    const event=await findEvent(eventId);
    if(!event)return res.status(404).json({error:'School event not found.'});
    const eventDate=String(event.date||'');
    if(event.status==='Completed'||!/^\d{4}-\d{2}-\d{2}$/.test(eventDate)||eventDate<new Date().toISOString().slice(0,10))return res.status(409).json({error:'RSVP is closed for this event.'});
    const canonicalStudentId=String(student.record_id||(student as any)._id);
    const canonicalEventId=String(event.record_id||(event as any)._id);
    const row=await EventRSVPModel.findOneAndUpdate(
      {event_id:canonicalEventId,student_id:canonicalStudentId},
      {$set:{event_id:canonicalEventId,event_title:String(event.title||''),event_date:eventDate,event_location:String(event.location||''),student_id:canonicalStudentId,student_name:String(student.full_name||''),class_name:String(student.class_name||''),section:String(student.section||''),response,note,responded_by_user_id:req.user!.id,responded_by_name:req.user!.name||'Student/Parent',responded_by_role:req.user!.role as 'student'|'parent'},$setOnInsert:{rsvp_id:'rsvp_'+crypto.randomUUID()}},
      {upsert:true,new:true,setDefaultsOnInsert:true},
    );
    await audit(req,'Submitted event RSVP',row.rsvp_id,event.title+' · '+response+' · '+row.student_name);
    return res.status(200).json({success:true,rsvp:row});
  }catch{return res.status(500).json({error:'Unable to save event response.'});}
});

eventRSVPRouter.get('/admin/event-rsvps',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  try{
    const eventId=clean(req.query.event_id,100);
    const filter:Record<string,unknown>={};
    if(eventId){const event=await findEvent(eventId);if(!event)return res.status(404).json({error:'Event not found.'});filter.event_id=String(event.record_id||(event as any)._id);}
    const rows=await EventRSVPModel.find(filter).sort({event_date:1,student_name:1}).limit(2000).lean();
    const counts=rows.reduce((acc,row)=>{acc[row.response]=(acc[row.response]||0)+1;return acc;},{Attending:0,NotAttending:0} as Record<string,number>);
    return res.json({rsvps:rows,counts});
  }catch{return res.status(500).json({error:'Unable to load event RSVP report.'});}
});
