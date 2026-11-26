import express, { type Response } from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { UserModel, StudentModel, SchoolEventModel, EventRSVPModel, AuditLogModel } from './models/index.ts';

export const eventRSVPRouter=express.Router();
eventRSVPRouter.use((_req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
const clean=(v:unknown,n:number)=>String(v??'').trim().slice(0,n);
const ready=(res:Response)=>{if(mongoose.connection.readyState===1)return true;res.status(503).json({error:'Event RSVP service is temporarily unavailable.'});return false;};
async function audit(session:mongoose.ClientSession,req:AuthenticatedRequest,action:string,id:string,details:string){
  await AuditLogModel.create([{user_id:req.user?.id||'unknown',user_name:req.user?.name||'User',user_role:req.user?.role||'unknown',action,target_type:'EventRSVP',target_id:id,details,timestamp:new Date().toISOString()}],{session});
}
async function liveParentFilters(userId:string,session?:mongoose.ClientSession){
  const parentIdentity:Record<string,unknown>[]=[{record_id:userId}];
  if(mongoose.Types.ObjectId.isValid(userId))parentIdentity.push({_id:new mongoose.Types.ObjectId(userId)});
  let query=UserModel.findOne({$and:[{$or:parentIdentity},{role:'parent'},{status:'active'}]}).select('record_id linked_id linked_student_ids');
  if(session)query=query.session(session);
  const parent=await query.lean();if(!parent)return null;
  const parentIds=Array.from(new Set([userId,String(parent.record_id||''),String(parent._id||'')].filter(Boolean)));
  const linked=Array.from(new Set([...(Array.isArray(parent.linked_student_ids)?parent.linked_student_ids.map(String):[]),String(parent.linked_id||'')].map(v=>v.trim()).filter(Boolean)));
  if(!linked.length)return [];
  const identity:Record<string,unknown>[]=[{record_id:{$in:linked}}];
  const objectIds=linked.filter(v=>mongoose.Types.ObjectId.isValid(v)).map(v=>new mongoose.Types.ObjectId(v));
  if(objectIds.length)identity.push({_id:{$in:objectIds}});
  return [{$and:[{parent_user_id:{$in:parentIds}},{$or:identity}]}];
}
async function findOwnedStudent(req:AuthenticatedRequest,studentId?:string,session?:mongoose.ClientSession){
 const identity:Record<string,unknown>[]=[];
 if(studentId){
  identity.push({record_id:studentId},{admission_no:studentId});
  if(mongoose.Types.ObjectId.isValid(studentId)&&/^[a-fA-F0-9]{24}$/.test(studentId))identity.push({_id:new mongoose.Types.ObjectId(studentId)});
 }
 if(req.user!.role==='parent'){
  const filters=await liveParentFilters(req.user!.id,session);
  if(!filters||!filters.length||!studentId)return null;
  let query=StudentModel.findOne({$and:[{$or:filters},{$or:identity}]})
   .select('record_id admission_no full_name class_name section academic_status');
  if(session)query=query.session(session);
  return query.lean();
 }

 const userIdentity:Record<string,unknown>[]=[{record_id:req.user!.id}];
 if(mongoose.Types.ObjectId.isValid(req.user!.id)&&/^[a-fA-F0-9]{24}$/.test(req.user!.id))userIdentity.push({_id:new mongoose.Types.ObjectId(req.user!.id)});
 let userQuery=UserModel.findOne({$and:[{$or:userIdentity},{role:'student'},{status:'active'}]}).select('record_id linked_id');
 if(session)userQuery=userQuery.session(session);
 const liveUser=await userQuery.lean();
 if(!liveUser)return null;
 const userIds=Array.from(new Set([req.user!.id,String(liveUser.record_id||''),String((liveUser as any)._id||'')].filter(Boolean)));

 let ownQuery=StudentModel.findOne({user_id:{$in:userIds}})
  .select('record_id admission_no full_name class_name section academic_status user_id');
 if(session)ownQuery=ownQuery.session(session);
 let student=await ownQuery.lean();

 // Prefer the record owned by the live account; only legacy profiles without
 // user_id may fall back to the current database linked_id, never the JWT claim.
 if(!student){
  const liveLinkedId=String(liveUser.linked_id||'').trim();
  if(!liveLinkedId)return null;
  const linkedIdentity:Record<string,unknown>[]=[{record_id:liveLinkedId},{admission_no:liveLinkedId}];
  if(mongoose.Types.ObjectId.isValid(liveLinkedId)&&/^[a-fA-F0-9]{24}$/.test(liveLinkedId))linkedIdentity.push({_id:new mongoose.Types.ObjectId(liveLinkedId)});
  let linkedQuery=StudentModel.findOne({$and:[
   {$or:linkedIdentity},
   {$or:[{user_id:{$exists:false}},{user_id:null},{user_id:{$in:userIds}}]},
  ]}).select('record_id admission_no full_name class_name section academic_status user_id');
  if(session)linkedQuery=linkedQuery.session(session);
  student=await linkedQuery.lean();
 }
 if(!student)return null;
 if(studentId){
  const ownedIds=[student.record_id,(student as any)._id,student.admission_no].filter(Boolean).map(String);
  if(!ownedIds.includes(studentId))return null;
 }
 return student;
}
async function findEvent(eventId:string,session?:mongoose.ClientSession){
  const clauses:Record<string,unknown>[]=[{record_id:eventId}];
  if(mongoose.Types.ObjectId.isValid(eventId))clauses.push({_id:eventId});
  let query=SchoolEventModel.findOne({$or:clauses});
  if(session)query=query.session(session);
  return query.lean();
}
const schoolToday=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Karachi',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const schoolClockMinutes=()=>{const parts=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Karachi',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date());const values=Object.fromEntries(parts.map(part=>[part.type,part.value]));return Number(values.hour)*60+Number(values.minute);};
const eventStartHasPassed=(value:string)=>{const match=value.trim().match(/^(\\d{1,2}):(\\d{2})\\s*(AM|PM)$/i);if(!match)return false;let hour=Number(match[1])%12;if(match[3].toUpperCase()==='PM')hour+=12;const start=hour*60+Number(match[2]);return start<=schoolClockMinutes();};

eventRSVPRouter.get('/student/event-rsvps',authenticateToken,requireExactRole(['student','parent']),async(req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  try{
    let ids:string[]=[];
    if(req.user!.role==='parent'){
      const filters=await liveParentFilters(req.user!.id);
      if(filters===null)return res.status(403).json({error:'An active parent account is required.'});
      if(filters.length){const children=await StudentModel.find({$and:[{$or:filters},{academic_status:'Active'}]}).select('record_id').lean();ids=children.map(s=>String(s.record_id||(s as any)._id));}
    }else{
      const own=await findOwnedStudent(req);
      if(!own||own.academic_status!=='Active')return res.status(403).json({error:'An active linked student profile is required.'});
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
  const session=await mongoose.startSession();
  try{
    let row:any=null;
    await session.withTransaction(async()=>{
      const student=await findOwnedStudent(req,studentId,session);
      if(!student||student.academic_status!=='Active')throw Object.assign(new Error('You may only respond for your own active profile or a verified linked child.'),{status:403});
      const event=await findEvent(eventId,session);
      if(!event)throw Object.assign(new Error('School event not found.'),{status:404});
      const eventDate=String(event.date||'');
      if(event.status==='Completed'||event.status==='Ongoing'||!/^\d{4}-\d{2}-\d{2}$/.test(eventDate)||eventDate<schoolToday()||(eventDate===schoolToday()&&eventStartHasPassed(String(event.time||''))))throw Object.assign(new Error('RSVP is closed for this event.'),{status:409});
      const canonicalStudentId=String(student.record_id||(student as any)._id);
      const canonicalEventId=String(event.record_id||(event as any)._id);
      row=await EventRSVPModel.findOneAndUpdate(
        {event_id:canonicalEventId,student_id:canonicalStudentId},
        {$set:{event_id:canonicalEventId,event_title:String(event.title||''),event_date:eventDate,event_location:String(event.location||''),student_id:canonicalStudentId,student_name:String(student.full_name||''),class_name:String(student.class_name||''),section:String(student.section||''),response,note,responded_by_user_id:req.user!.id,responded_by_name:req.user!.name||'Student/Parent',responded_by_role:req.user!.role as 'student'|'parent'},$setOnInsert:{rsvp_id:'rsvp_'+crypto.randomUUID()}},
        {upsert:true,new:true,setDefaultsOnInsert:true,session},
      );
      if(!row)throw new Error('Unable to save RSVP.');
      await audit(session,req,'Submitted event RSVP',row.rsvp_id,String(event.title||'')+' · '+response+' · '+row.student_name);
    });
    return res.status(200).json({success:true,rsvp:row});
  }catch(error:any){
    if(error?.status)return res.status(error.status).json({error:error.message});
    if(error?.code===11000)return res.status(409).json({error:'An RSVP already exists for this student and event. Refresh and try again.'});
    return res.status(500).json({error:'Unable to save event response. No changes were committed.'});
  }finally{await session.endSession();}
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
