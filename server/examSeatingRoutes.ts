import express,{type Response}from'express';
import mongoose from'mongoose';import crypto from'crypto';
import{authenticateToken,requireExactRole,type AuthenticatedRequest}from'./auth.ts';
import{AuditLogModel,ExamModel,ExamSeatingPlanModel,StudentModel}from'./models/index.ts';
export const examSeatingRouter=express.Router();
const clean=(v:unknown,n:number)=>String(v??'').trim().slice(0,n);
const roomKey=(value:string)=>value.normalize('NFKC').replace(/\s+/g,' ').trim().toLocaleLowerCase('en-US');
const ready=(r:Response)=>{if(mongoose.connection.readyState===1)return true;r.status(503).json({error:'Exam seating service unavailable.'});return false;};
const validDate=(value:string)=>{if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;const parsed=new Date(value+'T00:00:00Z');return Number.isFinite(parsed.getTime())&&parsed.toISOString().slice(0,10)===value;};
const dto=(r:any)=>({plan_id:String(r.plan_id),exam_id:String(r.exam_id),exam_title:String(r.exam_title),exam_date:String(r.exam_date),session:r.session,class_name:String(r.class_name),section:String(r.section),room:String(r.room),capacity:Number(r.capacity),seats:(r.seats||[]).map((s:any)=>({student_id:String(s.student_id),student_name:String(s.student_name),roll_no:String(s.roll_no),seat_number:String(s.seat_number)})),created_by_name:String(r.created_by_name||''),created_at:r.created_at?new Date(r.created_at).toISOString():undefined});
async function audit(session:mongoose.ClientSession,q:AuthenticatedRequest,a:string,id:string,d:string){
 await AuditLogModel.create([{user_id:q.user!.id,user_name:q.user!.name||'School Admin',user_role:q.user!.role,action:a,target_type:'ExamSeatingPlan',target_id:id,details:d,timestamp:new Date().toISOString()}],{session});
}
examSeatingRouter.get('/admin/exam-seating',authenticateToken,requireExactRole(['admin','super_admin']),async(_q:AuthenticatedRequest,r:Response)=>{
 r.set('Cache-Control','private, no-store');if(!ready(r))return;
 try{const rows=await ExamSeatingPlanModel.find({}).sort({exam_date:1,room:1}).limit(1000).lean();return r.json({plans:rows.map(dto)});}
 catch{return r.status(500).json({error:'Unable to load seating plans.'});}
});
examSeatingRouter.post('/admin/exam-seating',authenticateToken,requireExactRole(['admin','super_admin']),async(q:AuthenticatedRequest,r:Response)=>{
 r.set('Cache-Control','private, no-store');if(!ready(r))return;
 const examId=clean(q.body?.exam_id,120),date=clean(q.body?.exam_date,10),sessionName=q.body?.session,className=clean(q.body?.class_name,100),section=clean(q.body?.section,30)||'A',room=clean(q.body?.room,100),capacity=Number(q.body?.capacity),raw=Array.isArray(q.body?.student_ids)?q.body.student_ids:[];
 if(!examId||!validDate(date)||!['Morning','Afternoon'].includes(sessionName)||!className||!room||!Number.isInteger(capacity)||capacity<1||capacity>500||!raw.length||raw.length>capacity)return r.status(400).json({error:'Provide a valid exam, date, session, class, room, capacity and student list within capacity.'});
 const ids=raw.map((x:unknown)=>clean(x,120));
 if(ids.some((x:string)=>!x)||new Set(ids).size!==ids.length)return r.status(400).json({error:'Student list has empty or duplicate IDs.'});
 const key=roomKey(room);
 const session=await mongoose.startSession();
 try{
  let plan:any=null;
  await session.withTransaction(async()=>{
   const examIdentity:Record<string,unknown>[]=[{record_id:examId}];if(mongoose.Types.ObjectId.isValid(examId))examIdentity.push({_id:new mongoose.Types.ObjectId(examId)});
   const exam=await ExamModel.findOne({$or:examIdentity}).session(session).lean();
   if(!exam)throw Object.assign(new Error('Exam not found.'),{status:404});
   if(exam.status==='Completed')throw Object.assign(new Error('Completed exams cannot receive seating plans.'),{status:409});
   if(date<exam.start_date||date>(exam.end_date||exam.start_date))throw Object.assign(new Error('Exam date must fall within exam schedule.'),{status:400});
   if(!exam.classes?.includes('All Classes')&&!exam.classes?.includes(className))throw Object.assign(new Error('Class is not included in this exam.'),{status:400});
   const studentIdentity:Record<string,unknown>[]=[{record_id:{$in:ids}}];
   const objectIds=ids.filter((x:string)=>mongoose.Types.ObjectId.isValid(x)).map((x:string)=>new mongoose.Types.ObjectId(x));
   if(objectIds.length)studentIdentity.push({_id:{$in:objectIds}});
   const students=await StudentModel.find({academic_status:'Active',class_name:className,section,$or:studentIdentity}).session(session).lean();
   if(students.length!==ids.length)throw Object.assign(new Error('All students must be active members of this class and section.'),{status:400});
   const canonicalMap=new Map<string,any>();
   for(const student of students){const canonical=String(student.record_id||(student as any)._id);canonicalMap.set(canonical,student);canonicalMap.set(String((student as any)._id),student);}
   const seats=ids.map((id:string,index:number)=>{const student=canonicalMap.get(id);if(!student)throw Object.assign(new Error('A selected student could not be resolved.'),{status:400});return {student_id:String(student.record_id||(student as any)._id),student_name:String(student.full_name||''),roll_no:String(student.roll_no||''),seat_number:String(index+1)};});
   if(new Set(seats.map((seat:any)=>seat.student_id)).size!==seats.length)throw Object.assign(new Error('The student list contains duplicate student records.'),{status:400});
   const canonicalExamId=String(exam.record_id||(exam as any)._id);
   if(await ExamSeatingPlanModel.findOne({exam_id:canonicalExamId,class_name:className,section}).session(session).select('plan_id').lean())throw Object.assign(new Error('A seating plan already exists for this exam, class and section.'),{status:409});
   if(await ExamSeatingPlanModel.findOne({exam_date:date,session:sessionName,room_key:key}).session(session).select('plan_id').lean())throw Object.assign(new Error('Room is already allocated for this date and session.'),{status:409});
   const canonicalIds=seats.map((seat:any)=>seat.student_id);
   if(await ExamSeatingPlanModel.findOne({exam_date:date,session:sessionName,'seats.student_id':{$in:canonicalIds}}).session(session).select('plan_id').lean())throw Object.assign(new Error('A student already has a seat in another plan for this session.'),{status:409});
   const id='seat_'+crypto.randomUUID();
   const created=await ExamSeatingPlanModel.create([{
    plan_id:id,exam_id:canonicalExamId,exam_title:exam.title,exam_date:date,session:sessionName,class_name:className,section,
    room,room_key:key,capacity,seats,created_by_name:q.user!.name||'School Admin',
   }],{session});
   plan=created[0];
   await audit(session,q,'Created exam seating plan',id,exam.title+' · '+className+' '+section+' · '+room);
  });
  return r.status(201).json({success:true,plan:dto(plan)});
 }catch(error:any){if(error?.status)return r.status(error.status).json({error:error.message});if(error?.code===11000)return r.status(409).json({error:'A conflicting seating plan already exists.'});return r.status(500).json({error:'Unable to create seating plan. No changes were committed.'});}
 finally{await session.endSession();}
});
examSeatingRouter.delete('/admin/exam-seating/:id',authenticateToken,requireExactRole(['admin','super_admin']),async(q:AuthenticatedRequest,r:Response)=>{
 r.set('Cache-Control','private, no-store');if(!ready(r))return;
 const id=clean(q.params.id,150);if(!id)return r.status(400).json({error:'Invalid seating plan ID.'});
 const session=await mongoose.startSession();
 try{
  await session.withTransaction(async()=>{
   const row=await ExamSeatingPlanModel.findOneAndDelete({plan_id:id},{session});
   if(!row)throw Object.assign(new Error('Seating plan not found.'),{status:404});
   await audit(session,q,'Deleted exam seating plan',row.plan_id,row.exam_title+' · '+row.room);
  });
  return r.json({success:true});
 }catch(error:any){if(error?.status)return r.status(error.status).json({error:error.message});return r.status(500).json({error:'Unable to delete seating plan. No changes were committed.'});}
 finally{await session.endSession();}
});
