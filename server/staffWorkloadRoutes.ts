import express, { type Response } from 'express';
import mongoose from 'mongoose';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { UserModel, TeacherModel, TimetableModel, TeacherLeaveRequestModel, StaffTrainingModel, StaffPerformanceReviewModel } from './models/index.ts';

export const staffWorkloadRouter = express.Router();
const validDate = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value+'T00:00:00Z')) && new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
const clean = (value: unknown, max = 120) => String(value ?? '').trim().slice(0,max);
const pakistanToday = () => new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Karachi',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const dateDaysAgo = (date:string, days:number) => new Date(Date.parse(date+'T00:00:00Z')-days*86400000).toISOString().slice(0,10);
const timeMinutes = (value: unknown): number | null => {
  const match = String(value ?? '').trim().match(/^(\d{1,2}):(\d{2})(?:\s*(AM|PM))?$/i);
  if(!match)return null;
  let hours=Number(match[1]),minutes=Number(match[2]);
  if(minutes>59||hours>23)return null;
  const suffix=(match[3]||'').toUpperCase();
  if(suffix){if(hours<1||hours>12)return null;hours=hours%12+(suffix==='PM'?12:0);}
  return hours*60+minutes;
};
const intervalDuration = (start: unknown, end: unknown): number | null => {
  const parsedStart=timeMinutes(start),parsedEnd=timeMinutes(end);
  if(parsedStart===null||parsedEnd===null)return null;
  let startMinutes=parsedStart,endMinutes=parsedEnd;
  // Match the school timetable convention for unsuffixed afternoon times.
  const startHasMeridiem=/\s*(?:AM|PM)$/i.test(String(start??'').trim());
  const endHasMeridiem=/\s*(?:AM|PM)$/i.test(String(end??'').trim());
  if(!startHasMeridiem&&startMinutes>=60&&startMinutes<420)startMinutes+=720;
  if(!endHasMeridiem&&endMinutes>=60&&endMinutes<420&&startMinutes>=420&&startMinutes<1080)endMinutes+=720;
  return endMinutes>startMinutes?endMinutes-startMinutes:null;
};
const ready = (res:Response) => {if(mongoose.connection.readyState===1)return true;res.status(503).json({error:'Staff analytics service is temporarily unavailable.'});return false;};
staffWorkloadRouter.use(authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response,next)=>{
  res.set('Cache-Control','private, no-store');
  if(!ready(res))return;
  try{
    const id=String(req.user?.id||'');
    const identity:Record<string,unknown>[]=[{record_id:id}];
    if(mongoose.Types.ObjectId.isValid(id)&&/^[a-fA-F0-9]{24}$/.test(id))identity.push({_id:new mongoose.Types.ObjectId(id)});
    const admin=await UserModel.findOne({$and:[{$or:identity},{role:{$in:['admin','super_admin']}},{status:'active'}]}).select('_id').lean();
    if(!admin)return res.status(403).json({error:'An active school administrator account is required.'});
    return next();
  }catch{return res.status(503).json({error:'Unable to verify administrator access.'});}
});

staffWorkloadRouter.get('/admin/staff-workload-analytics',async(req:AuthenticatedRequest,res:Response)=>{
  if(!ready(res))return;
  const today=pakistanToday();
  const start=typeof req.query.start_date==='string'?clean(req.query.start_date,10):dateDaysAgo(today,29);
  const end=typeof req.query.end_date==='string'?clean(req.query.end_date,10):today;
  if(!validDate(start)||!validDate(end)||start>end||Date.parse(end+'T00:00:00Z')-Date.parse(start+'T00:00:00Z')>366*86400000)
    return res.status(400).json({error:'Choose a valid date range of no more than 367 calendar days.'});
  try{
    const [teachers,timetable,leaves,training,reviews]=await Promise.all([
      TeacherModel.find({status:{$in:['Active','On Leave']}}).select('record_id name subject classes status').sort({name:1}).limit(2000).lean(),
      TimetableModel.find({}).select('teacher_name subject start_time end_time day').limit(10000).lean(),
      TeacherLeaveRequestModel.find({status:{$in:['Approved','Pending']},day_keys:{$elemMatch:{$gte:start,$lte:end}}}).select('teacher_id status day_keys total_days').limit(20000).lean(),
      StaffTrainingModel.find({status:'Completed',start_date:{$lte:end},end_date:{$gte:start}}).select('teacher_id hours').limit(20000).lean(),
      StaffPerformanceReviewModel.find({}).select('teacher_id overall_score created_at review_period').sort({created_at:-1}).limit(20000).lean(),
    ]);
    const teacherNameCounts=new Map<string,number>();
    for(const teacher of teachers){
      const key=String(teacher.name||'').trim().toLocaleLowerCase();
      if(key)teacherNameCounts.set(key,(teacherNameCounts.get(key)||0)+1);
    }
    const ambiguousTimetableNames=new Set(timetable
      .map(slot=>String(slot.teacher_name||'').trim().toLocaleLowerCase())
      .filter(name=>Boolean(name)&&(teacherNameCounts.get(name)||0)>1));
    const rows=teachers.map(teacher=>{
      const id=String(teacher.record_id||teacher._id);
      const teacherName=String(teacher.name||'').trim().toLocaleLowerCase();
      // Timetable currently stores teacher_name, not a stable teacher profile ID.
      // Never attribute a shared name's slots to multiple teacher profiles.
      const slots=(teacherNameCounts.get(teacherName)===1)
        ?timetable.filter(slot=>String(slot.teacher_name||'').trim().toLocaleLowerCase()===teacherName)
        :[];
      let weeklyMinutes=0,validSlots=0;
      for(const slot of slots){const duration=intervalDuration(slot.start_time,slot.end_time);if(duration!==null){weeklyMinutes+=duration;validSlots++;}}
      const teacherLeaves=leaves.filter(row=>String(row.teacher_id)===id);
      const approvedLeaveDays=teacherLeaves.filter(row=>row.status==='Approved').reduce((sum,row)=>sum+(Array.isArray(row.day_keys)?row.day_keys.filter(day=>day>=start&&day<=end).length:0),0);
      const pendingLeaveRequests=teacherLeaves.filter(row=>row.status==='Pending').length;
      const completedTrainingHours=training.filter(row=>String(row.teacher_id)===id).reduce((sum,row)=>sum+Number(row.hours||0),0);
      const teacherReviews=reviews.filter(row=>String(row.teacher_id)===id);
      const latest=teacherReviews[0];
      return {
        teacher_id:id,teacher_name:String(teacher.name||''),subject:String(teacher.subject||''),classes:Array.isArray(teacher.classes)?teacher.classes:[],status:String(teacher.status||'Active'),
        weekly_timetable_sessions:validSlots,weekly_timetable_hours:Number((weeklyMinutes/60).toFixed(2)),
        approved_leave_days:approvedLeaveDays,pending_leave_requests:pendingLeaveRequests,
        completed_training_hours:Number(completedTrainingHours.toFixed(2)),review_count:teacherReviews.length,
        latest_performance_score:latest?Number(latest.overall_score):null,latest_review_period:latest?String(latest.review_period||''):'',
      };
    });
    const totalWeeklyHours=rows.reduce((sum,row)=>sum+row.weekly_timetable_hours,0);
    const totalApprovedLeaveDays=rows.reduce((sum,row)=>sum+row.approved_leave_days,0);
    const totalPending=rows.reduce((sum,row)=>sum+row.pending_leave_requests,0);
    const totalTraining=rows.reduce((sum,row)=>sum+row.completed_training_hours,0);
    const scored=rows.filter(row=>row.latest_performance_score!==null);
    const avgScore=scored.length?Number((scored.reduce((sum,row)=>sum+(row.latest_performance_score||0),0)/scored.length).toFixed(2)):null;
    return res.json({
      range:{start_date:start,end_date:end},summary:{active_staff:rows.filter(row=>row.status==='Active').length,on_leave_staff:rows.filter(row=>row.status==='On Leave').length,total_weekly_timetable_hours:Number(totalWeeklyHours.toFixed(2)),approved_leave_days:totalApprovedLeaveDays,pending_leave_requests:totalPending,completed_training_hours:Number(totalTraining.toFixed(2)),average_latest_performance_score:avgScore,ambiguous_timetable_teacher_names:ambiguousTimetableNames.size},
      rows,
      data_notes:{teacher_daily_attendance:'not_tracked',workload_source:'weekly timetable slots matched by unique active teacher name; ambiguous names are excluded',leave_source:'approved and pending teacher leave requests',training_source:'completed training records overlapping the selected date range',performance_source:'latest admin performance review per teacher'},
    });
  }catch{return res.status(500).json({error:'Unable to calculate staff workload analytics.'});}
});
