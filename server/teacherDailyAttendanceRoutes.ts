import express,{type Response} from 'express';
import mongoose,{type ClientSession} from 'mongoose';
import crypto from 'crypto';
import {authenticateToken,requireExactRole,type AuthenticatedRequest} from './auth.ts';
import {UserModel,TeacherModel,TeacherDailyAttendanceModel,TeacherLeaveRequestModel,AuditLogModel} from './models/index.ts';

export const teacherDailyAttendanceRouter=express.Router();
const TZ='Asia/Karachi';
const LATE_AFTER_MINUTES=9*60;
const clean=(v:unknown,max=300)=>String(v??'').trim().slice(0,max);
const dateKey=(d=new Date())=>new Intl.DateTimeFormat('en-CA',{timeZone:TZ,year:'numeric',month:'2-digit',day:'2-digit'}).format(d);
const minutesInPakistan=(d:Date)=>{const p=new Intl.DateTimeFormat('en-GB',{timeZone:TZ,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(d);return Number(p.find(x=>x.type==='hour')?.value||0)*60+Number(p.find(x=>x.type==='minute')?.value||0);};
const ready=(res:Response)=>{if(mongoose.connection.readyState===1)return true;res.status(503).json({error:'Teacher attendance service is temporarily unavailable.'});return false;};
let transactionSupportCache: boolean | null = null;
async function transactionsAvailable(): Promise<boolean> {
 if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) return false;
 if (transactionSupportCache !== null) return transactionSupportCache;
 try {
  const hello = await mongoose.connection.db.admin().command({ hello: 1 });
  transactionSupportCache = Boolean(hello?.setName || hello?.msg === 'isdbgrid');
 } catch {
  transactionSupportCache = false;
 }
 return transactionSupportCache;
}
class AttendanceError extends Error{constructor(public status:number,message:string){super(message);}}
async function liveUser(id:string,roles:string[],session?:ClientSession){
 const ids:Record<string,unknown>[]=[{record_id:id}];if(/^[a-f\d]{24}$/i.test(id))ids.push({_id:new mongoose.Types.ObjectId(id)});
 const q=UserModel.findOne({$and:[{$or:ids},{role:{$in:roles}},{status:'active'}]});
 return (session?q.session(session):q).lean();
}
async function teacherFor(req:AuthenticatedRequest,session?:ClientSession){
 const user=await liveUser(String(req.user?.id||''),['teacher'],session);if(!user)return null;
 const userIds=[String(req.user?.id||''),String(user.record_id||''),String(user._id||'')].filter(Boolean);
 let teacher=await (session?TeacherModel.findOne({user_id:{$in:userIds},status:'Active'}).session(session):TeacherModel.findOne({user_id:{$in:userIds},status:'Active'})).lean();
 const linked=String(user.linked_id||'').trim();
 if(!teacher&&linked){const ids:Record<string,unknown>[]=[{record_id:linked}];if(/^[a-f\d]{24}$/i.test(linked))ids.push({_id:new mongoose.Types.ObjectId(linked)});const q=TeacherModel.findOne({$or:ids,status:'Active'});const candidate=await(session?q.session(session):q).lean();if(candidate&&(!candidate.user_id||userIds.includes(String(candidate.user_id))))teacher=candidate;}
 if(!teacher)return null;
 return {id:String(teacher.record_id||teacher._id),name:String(teacher.name||''),userId:String(user.record_id||user._id)};
}
async function audit(session:ClientSession,req:AuthenticatedRequest,action:string,target:string,details:string){
 await AuditLogModel.create([{user_id:String(req.user?.id||''),user_name:String(req.user?.name||'Teacher'),user_role:'teacher',action,target_type:'TeacherDailyAttendance',target_id:target,details,timestamp:new Date().toISOString()}],{session});
}
function fail(res:Response,error:any,fallback:string){if(error instanceof AttendanceError)return res.status(error.status).json({error:error.message});if(error?.code===11000)return res.status(409).json({error:'Attendance has already been recorded for today.'});return res.status(500).json({error:fallback});}
teacherDailyAttendanceRouter.use((_req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
teacherDailyAttendanceRouter.get('/teacher/daily-attendance',authenticateToken,requireExactRole(['teacher']),async(req:AuthenticatedRequest,res:Response)=>{
 if(!ready(res))return;try{const t=await teacherFor(req);if(!t)return res.status(403).json({error:'An active linked teacher profile is required.'});const today=dateKey();const [record,leave]=await Promise.all([TeacherDailyAttendanceModel.findOne({teacher_id:t.id,date_key:today}).lean(),TeacherLeaveRequestModel.findOne({teacher_id:t.id,status:'Approved',day_keys:today}).select('_id leave_type').lean()]);return res.json({date:today,attendance:record,approved_leave:Boolean(leave),leave_type:leave?.leave_type||null,late_after:'09:00',timezone:TZ});}catch{return res.status(500).json({error:'Unable to load your attendance status.'});}
});
teacherDailyAttendanceRouter.post('/teacher/daily-attendance/check-in',authenticateToken,requireExactRole(['teacher']),async(req:AuthenticatedRequest,res:Response)=>{
 if(!ready(res))return;const note=clean(req.body?.note);
 if(!(await transactionsAvailable()))return res.status(503).json({error:'Teacher check-in requires MongoDB transaction support; no changes were made.'});
 const session=await mongoose.startSession();try{let row:any=null;await session.withTransaction(async()=>{const t=await teacherFor(req,session);if(!t)throw new AttendanceError(403,'An active linked teacher profile is required.');const now=new Date(),day=dateKey(now);const leave=await TeacherLeaveRequestModel.findOne({teacher_id:t.id,status:'Approved',day_keys:day}).session(session).select('_id').lean();if(leave)throw new AttendanceError(409,'You have approved leave for today; check-in is disabled.');const mins=minutesInPakistan(now);const created=await TeacherDailyAttendanceModel.create([{attendance_id:'tatt_'+crypto.randomUUID(),teacher_id:t.id,teacher_user_id:t.userId,teacher_name:t.name,date_key:day,status:mins>LATE_AFTER_MINUTES?'Late':'Present',check_in_at:now,check_out_at:null,check_in_note:note}],{session});row=created[0];await audit(session,req,'Teacher checked in',row.attendance_id,day+' · '+row.status);});return res.status(201).json({success:true,attendance:row});}catch(e:any){return fail(res,e,'Unable to check in. No attendance change was committed.');}finally{await session.endSession();}
});
teacherDailyAttendanceRouter.post('/teacher/daily-attendance/check-out',authenticateToken,requireExactRole(['teacher']),async(req:AuthenticatedRequest,res:Response)=>{
 if(!ready(res))return;const note=clean(req.body?.note);if(!(await transactionsAvailable()))return res.status(503).json({error:'Teacher check-out requires MongoDB transaction support; no changes were made.'});const session=await mongoose.startSession();try{let row:any=null;await session.withTransaction(async()=>{const t=await teacherFor(req,session);if(!t)throw new AttendanceError(403,'An active linked teacher profile is required.');const day=dateKey();row=await TeacherDailyAttendanceModel.findOneAndUpdate({teacher_id:t.id,date_key:day,check_out_at:null,check_in_at:{$exists:true}},{$set:{check_out_at:new Date(),check_out_note:note}},{new:true,session,runValidators:true});if(!row)throw new AttendanceError(409,'Check in first; attendance may already be checked out.');await audit(session,req,'Teacher checked out',row.attendance_id,day);});return res.json({success:true,attendance:row});}catch(e:any){return fail(res,e,'Unable to check out. No attendance change was committed.');}finally{await session.endSession();}
});
teacherDailyAttendanceRouter.post('/admin/teacher-daily-attendance/absence',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
 if(!ready(res))return;const teacherId=clean(req.body?.teacher_id,120),day=clean(req.body?.date_key,10),reason=clean(req.body?.reason,500);
 const valid=(v:string)=>/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
 if(!teacherId||!valid(day)||reason.length<8)return res.status(400).json({error:'Select a teacher and valid date, and provide an absence reason of at least 8 characters.'});
 if(day>dateKey()||(day===dateKey()&&minutesInPakistan(new Date())<17*60))return res.status(409).json({error:'An absence can only be recorded after 17:00 Pakistan time for today, or for a previous date.'});
 if(!(await transactionsAvailable()))return res.status(503).json({error:'Recording teacher absence requires MongoDB transaction support; no changes were made.'});
 const session=await mongoose.startSession();try{let row:any=null;await session.withTransaction(async()=>{
  const admin=await liveUser(String(req.user?.id||''),['admin','super_admin'],session);if(!admin)throw new AttendanceError(403,'An active school administrator account is required.');
  const ids:Record<string,unknown>[]=[{record_id:teacherId}];if(/^[a-f\d]{24}$/i.test(teacherId))ids.push({_id:new mongoose.Types.ObjectId(teacherId)});
  const teacher=await TeacherModel.findOne({$and:[{$or:ids},{status:'Active'}]}).session(session).lean();if(!teacher)throw new AttendanceError(404,'Active teacher profile not found.');
  const id=String(teacher.record_id||teacher._id);
  const leave=await TeacherLeaveRequestModel.findOne({teacher_id:id,status:'Approved',day_keys:day}).session(session).select('_id').lean();if(leave)throw new AttendanceError(409,'Approved leave exists for this date; absence cannot be marked.');
  const existing=await TeacherDailyAttendanceModel.findOne({teacher_id:id,date_key:day}).session(session).select('_id').lean();if(existing)throw new AttendanceError(409,'Attendance already exists for this teacher and date.');
  const created=await TeacherDailyAttendanceModel.create([{attendance_id:'tatt_'+crypto.randomUUID(),teacher_id:id,teacher_user_id:String(teacher.user_id||id),teacher_name:String(teacher.name||''),date_key:day,status:'Absent',check_in_at:null,check_out_at:null,check_in_note:reason}],{session});row=created[0];
  await AuditLogModel.create([{user_id:String(req.user?.id||''),user_name:String(req.user?.name||'Admin'),user_role:String(req.user?.role||'admin'),action:'Admin recorded teacher absence',target_type:'TeacherDailyAttendance',target_id:row.attendance_id,details:day+' · '+reason,timestamp:new Date().toISOString()}],{session});
 });return res.status(201).json({success:true,attendance:row});}catch(e:any){return fail(res,e,'Unable to record absence. No attendance change was committed.');}finally{await session.endSession();}
});
teacherDailyAttendanceRouter.get('/admin/teacher-daily-attendance',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
 if(!ready(res))return;try{const admin=await liveUser(String(req.user?.id||''),['admin','super_admin']);if(!admin)return res.status(403).json({error:'An active school administrator account is required.'});const start=clean(req.query.start_date,10)||dateKey(),end=clean(req.query.end_date,10)||dateKey();const valid=(v:string)=>/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;if(!valid(start)||!valid(end)||start>end||Date.parse(end+'T00:00:00Z')-Date.parse(start+'T00:00:00Z')>31*86400000)return res.status(400).json({error:'Choose a valid date range of up to 32 days.'});const [teachers,rows,leaveRows]=await Promise.all([TeacherModel.find({status:{$in:['Active','On Leave']}}).select('record_id name status').sort({name:1}).limit(2000).lean(),TeacherDailyAttendanceModel.find({date_key:{$gte:start,$lte:end}}).sort({date_key:-1,teacher_name:1}).limit(10000).lean(),TeacherLeaveRequestModel.find({status:'Approved',day_keys:{$elemMatch:{$gte:start,$lte:end}}}).select('teacher_id day_keys').limit(20000).lean()]);const leaveMap=new Map<string,number>();for(const l of leaveRows)leaveMap.set(String(l.teacher_id),(leaveMap.get(String(l.teacher_id))||0)+(Array.isArray(l.day_keys)?l.day_keys.filter((d: string)=>d>=start&&d<=end).length:0));const attendance=teachers.map(t=>({teacher_id:String(t.record_id||t._id),teacher_name:t.name,status:t.status,records:rows.filter(r=>r.teacher_id===String(t.record_id||t._id)),approved_leave_days:leaveMap.get(String(t.record_id||t._id))||0}));return res.json({range:{start_date:start,end_date:end},summary:{teachers:teachers.length,check_ins:rows.filter(r=>Boolean(r.check_in_at)).length,late:rows.filter(r=>r.status==='Late').length,absent:rows.filter(r=>r.status==='Absent').length,checked_out:rows.filter(r=>Boolean(r.check_out_at)).length,approved_leave_days:Array.from(leaveMap.values()).reduce((a,b)=>a+b,0)},rows,attendance,notes:{absence:'Missing check-ins are never automatically marked. An administrator may explicitly record an absence with a reason after the cutoff.',timezone:TZ,late_threshold:'09:00 Pakistan time'}});}catch{return res.status(500).json({error:'Unable to load teacher attendance report.'});}
});
