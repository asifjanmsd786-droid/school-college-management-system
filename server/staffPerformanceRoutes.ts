import express, { type Response } from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { AuditLogModel, StaffPerformanceReviewModel, TeacherModel, UserModel } from './models/index.ts';

export const staffPerformanceRouter = express.Router();
const clean = (value: unknown, max: number) => String(value ?? '').trim().slice(0, max);
const ready = (res: Response) => {
  if (mongoose.connection.readyState === 1) return true;
  res.status(503).json({ error: 'Staff performance service is temporarily unavailable.' });
  return false;
};
const ratingKeys = ['teaching_quality', 'punctuality', 'classroom_management', 'student_engagement', 'professional_development'] as const;
const toDto = (row: any) => ({
  review_id: String(row.review_id), teacher_id: String(row.teacher_id), teacher_name: String(row.teacher_name),
  subject: String(row.subject || ''), review_period: String(row.review_period),
  ratings: Object.fromEntries(ratingKeys.map(key => [key, Number(row.ratings?.[key] || 1)])),
  overall_score: Number(row.overall_score), strengths: String(row.strengths || ''),
  improvement_areas: String(row.improvement_areas || ''), goals: String(row.goals || ''),
  confidential_note: String(row.confidential_note || ''), reviewed_by_name: String(row.reviewed_by_name || ''),
  created_at: row.created_at ? new Date(row.created_at).toISOString() : undefined,
});
async function audit(session:mongoose.ClientSession,req:AuthenticatedRequest,action:string,id:string,details:string){
  await AuditLogModel.create([{user_id:req.user!.id,user_name:req.user!.name||'School Admin',user_role:req.user!.role,action,target_type:'StaffPerformanceReview',target_id:id,details,timestamp:new Date().toISOString()}],{session});
}


// Revalidate the live administrator account on every request; JWT role alone is insufficient.
staffPerformanceRouter.use('/admin/staff-performance-reviews', authenticateToken, requireExactRole(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response, next) => {
  try {
    const rawId = req.user?.id || '';
    const clauses: any[] = [{ record_id: rawId }];
    if (mongoose.Types.ObjectId.isValid(rawId)) clauses.push({ _id: rawId });
    const admin = await UserModel.findOne({ $or: clauses }).select('role status').lean();
    if (!admin || !['admin', 'super_admin'].includes(String(admin.role)) || admin.status !== 'active') {
      return res.status(403).json({ error: 'An active administrator account is required.' });
    }
    return next();
  } catch { return res.status(503).json({ error: 'Administrator access could not be verified.' }); }
});

staffPerformanceRouter.get('/admin/staff-performance-reviews', authenticateToken, requireExactRole(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control','private, no-store');
  if (!ready(res)) return;
  try {
    const filter: Record<string, unknown> = {};
    if (typeof req.query.teacher_id === 'string' && req.query.teacher_id.trim()) filter.teacher_id = clean(req.query.teacher_id, 120);
    const rows = await StaffPerformanceReviewModel.find(filter).sort({ created_at: -1 }).limit(500).lean();
    return res.json({ reviews: rows.map(toDto) });
  } catch { return res.status(500).json({ error: 'Unable to load staff performance reviews.' }); }
});

staffPerformanceRouter.post('/admin/staff-performance-reviews',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
  res.set('Cache-Control','private, no-store');
  if(!ready(res))return;
  const teacherId=clean(req.body?.teacher_id,120),period=clean(req.body?.review_period,80),ratings=req.body?.ratings;
  if(!teacherId||period.length<3||!ratings||typeof ratings!=='object'||Array.isArray(ratings))return res.status(400).json({error:'Teacher, a review period of at least 3 characters and all five ratings are required.'});
  const normalized:Record<string,number>={};
  for(const key of ratingKeys){const value=Number(ratings[key]);if(!Number.isInteger(value)||value<1||value>5)return res.status(400).json({error:'Each performance rating must be a whole number from 1 to 5.'});normalized[key]=value;}
  const session=await mongoose.startSession();
  try{
    let dto:any=null;
    await session.withTransaction(async()=>{
      const teacher=await TeacherModel.findOne({$and:[{$or:[{record_id:teacherId},...(mongoose.Types.ObjectId.isValid(teacherId)?[{_id:teacherId}]:[])]},{status:'Active'}]}).session(session).lean();
      if(!teacher)throw Object.assign(new Error('Teacher not found.'),{status:404});
      const overall=Number((ratingKeys.reduce((sum,key)=>sum+normalized[key],0)/ratingKeys.length).toFixed(2));
      const reviewId='staffreview_'+crypto.randomUUID();
      const created=await StaffPerformanceReviewModel.create([{
        review_id:reviewId,teacher_id:String(teacher.record_id||teacher._id),teacher_name:String(teacher.name||''),
        subject:String(teacher.subject||''),review_period:period,ratings:normalized,overall_score:overall,
        strengths:clean(req.body?.strengths,2000),improvement_areas:clean(req.body?.improvement_areas,2000),
        goals:clean(req.body?.goals,2000),confidential_note:clean(req.body?.confidential_note,2000),
        reviewed_by_user_id:req.user!.id,reviewed_by_name:req.user!.name||'School Admin',
      }],{session});
      dto=toDto(created[0]);
      await audit(session,req,'Created staff performance review',reviewId,String(teacher.name||'')+' · '+period+' · '+overall+'/5');
    });
    return res.status(201).json({success:true,review:dto});
  }catch(error:any){if(error?.status)return res.status(error.status).json({error:error.message});if(error?.code===11000)return res.status(409).json({error:'This staff performance review already exists.'});return res.status(500).json({error:'Unable to save staff performance review. No changes were committed.'});}
  finally{await session.endSession();}
});

staffPerformanceRouter.delete('/admin/staff-performance-reviews/:id',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
  res.set('Cache-Control','private, no-store');
  if(!ready(res))return;
  const id=clean(req.params.id,120);
  if(!id)return res.status(400).json({error:'Invalid performance review ID.'});
  const session=await mongoose.startSession();
  try{
    await session.withTransaction(async()=>{
      const row=await StaffPerformanceReviewModel.findOneAndDelete({review_id:id},{session});
      if(!row)throw Object.assign(new Error('Performance review not found.'),{status:404});
      await audit(session,req,'Deleted staff performance review',id,row.teacher_name+' · '+row.review_period);
    });
    return res.json({success:true});
  }catch(error:any){if(error?.status)return res.status(error.status).json({error:error.message});return res.status(500).json({error:'Unable to delete staff performance review. No changes were committed.'});}
  finally{await session.endSession();}
});
