import express, { type Response } from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { StudentModel, StudentSupportRequestModel, AuditLogModel } from './models/index.ts';

export const studentSupportRequestsRouter = express.Router();
const clean = (value: unknown, max: number) => String(value ?? '').trim().slice(0, max);
const types = ['Scholarship','FeeConcession'] as const;
const validAcademicYear = (value: string) => /^20\d{2}-20\d{2}$/.test(value) && Number(value.slice(5)) === Number(value.slice(0,4)) + 1;
const ready = (res: Response) => { if (mongoose.connection.readyState === 1) return true; res.status(503).json({ error: 'Student support request service is temporarily unavailable.' }); return false; };
async function audit(req: AuthenticatedRequest, action: string, id: string, details: string) {
  await AuditLogModel.create({ user_id:req.user?.id||'unknown',user_name:req.user?.name||'User',user_role:req.user?.role||'unknown',action,target_type:'StudentSupportRequest',target_id:id,details,timestamp:new Date().toISOString() });
}
async function findOwnedStudent(req: AuthenticatedRequest, studentId: string) {
  const ids = Array.isArray(req.user?.linked_student_ids) ? req.user!.linked_student_ids!.map(String).slice(0,30) : [];
  const access: Record<string, unknown>[] = [];
  if (req.user!.role === 'parent') {
    access.push({ parent_user_id: req.user!.id });
    for (const id of ids) access.push({ record_id:id }, ...(mongoose.Types.ObjectId.isValid(id)?[{_id:id}]:[]));
  } else {
    const ownIds = [req.user!.id, req.user!.linked_id].filter((v): v is string => Boolean(v));
    for (const id of ownIds) access.push({ user_id:id }, { record_id:id }, ...(mongoose.Types.ObjectId.isValid(id)?[{_id:id}]:[]));
  }
  const identity: Record<string, unknown>[] = [{record_id:studentId},{admission_no:studentId}];
  if (mongoose.Types.ObjectId.isValid(studentId)) identity.push({_id:studentId});
  if (!access.length) return null;
  return StudentModel.findOne({$and:[{$or:access},{$or:identity}]}).select('record_id full_name class_name section').lean();
}

studentSupportRequestsRouter.get('/student/support-requests', authenticateToken, requireExactRole(['student','parent']), async (req: AuthenticatedRequest,res: Response) => {
  if (!ready(res)) return;
  try {
    if (req.user!.role === 'parent') {
      const ids = Array.isArray(req.user!.linked_student_ids) ? req.user!.linked_student_ids!.map(String).slice(0,30) : [];
      const children = await StudentModel.find({parent_user_id:req.user!.id}).select('record_id').lean();
      const studentIds = Array.from(new Set([...ids,...children.map(s=>String(s.record_id||(s as any)._id))]));
      const rows = await StudentSupportRequestModel.find({student_id:{$in:studentIds},requested_by_user_id:req.user!.id}).sort({created_at:-1}).limit(100).lean();
      return res.json({requests:rows});
    }
    const student = await findOwnedStudent(req, String(req.user!.linked_id || req.user!.id));
    if (!student) return res.status(403).json({error:'An active linked student profile is required.'});
    const studentId = String(student.record_id || (student as any)._id);
    const rows = await StudentSupportRequestModel.find({student_id:studentId,requested_by_user_id:req.user!.id}).sort({created_at:-1}).limit(100).lean();
    return res.json({requests:rows});
  } catch { return res.status(500).json({error:'Unable to load your support requests.'}); }
});

studentSupportRequestsRouter.post('/student/support-requests', authenticateToken, requireExactRole(['student','parent']), async (req: AuthenticatedRequest,res: Response) => {
  if (!ready(res)) return;
  const studentId=clean(req.body?.student_id,100), type=clean(req.body?.request_type,20), year=clean(req.body?.academic_year,9);
  const reason=clean(req.body?.reason,1200), support=clean(req.body?.requested_support,500);
  if (!studentId || !types.includes(type as typeof types[number]) || !validAcademicYear(year) || reason.length<10) return res.status(400).json({error:'Select a valid linked student and request type, provide a valid academic year, and explain the need in at least 10 characters.'});
  try {
    const student=await findOwnedStudent(req,studentId);
    if (!student) return res.status(403).json({error:'You may only apply for your own profile or a verified linked child.'});
    const canonicalId=String(student.record_id||(student as any)._id);
    const duplicate=await StudentSupportRequestModel.findOne({student_id:canonicalId,academic_year:year,request_type:type,status:{$in:['Pending','Approved']}}).lean();
    if (duplicate) return res.status(409).json({error:'An active request of this type already exists for this student and academic year.'});
    const row=await StudentSupportRequestModel.create({
      request_id:'support_'+crypto.randomUUID(),student_id:canonicalId,student_name:String(student.full_name||''),
      class_name:String(student.class_name||''),section:String(student.section||''),
      requested_by_user_id:req.user!.id,requested_by_name:req.user!.name||'Student/Parent',
      requested_by_role:req.user!.role as 'student'|'parent',request_type:type,academic_year:year,
      reason,requested_support:support,status:'Pending',
    });
    await audit(req,'Submitted student support request',row.request_id,type+' · '+year+' · '+row.student_name);
    return res.status(201).json({success:true,request:row});
  } catch { return res.status(500).json({error:'Unable to submit support request.'}); }
});

studentSupportRequestsRouter.patch('/student/support-requests/:id/withdraw', authenticateToken, requireExactRole(['student','parent']), async (req: AuthenticatedRequest,res: Response) => {
  if (!ready(res)) return;
  try {
    const row=await StudentSupportRequestModel.findOne({request_id:clean(req.params.id,120),requested_by_user_id:req.user!.id,status:'Pending'});
    if (!row) return res.status(404).json({error:'Pending support request not found.'});
    const student=await findOwnedStudent(req,row.student_id);
    if (!student) return res.status(403).json({error:'You no longer have access to this student record.'});
    row.status='Withdrawn'; await row.save();
    await audit(req,'Withdrew student support request',row.request_id,row.request_type+' · '+row.academic_year);
    return res.json({success:true,request:row});
  } catch { return res.status(500).json({error:'Unable to withdraw support request.'}); }
});

studentSupportRequestsRouter.get('/admin/support-requests', authenticateToken, requireExactRole(['admin','super_admin']), async (_req: AuthenticatedRequest,res: Response) => {
  if (!ready(res)) return;
  try { const rows=await StudentSupportRequestModel.find({}).sort({created_at:-1}).limit(1000).lean(); return res.json({requests:rows}); }
  catch { return res.status(500).json({error:'Unable to load support requests.'}); }
});

studentSupportRequestsRouter.patch('/admin/support-requests/:id/review', authenticateToken, requireExactRole(['admin','super_admin']), async (req: AuthenticatedRequest,res: Response) => {
  if (!ready(res)) return;
  const id=clean(req.params.id,120), status=clean(req.body?.status,20), note=clean(req.body?.review_note,1000);
  if (!id || !['Approved','Rejected'].includes(status)) return res.status(400).json({error:'Choose Approve or Reject.'});
  if (status==='Rejected' && note.length<3) return res.status(400).json({error:'A reason is required when rejecting a request.'});
  try {
    const row=await StudentSupportRequestModel.findOne({request_id:id});
    if (!row) return res.status(404).json({error:'Support request not found.'});
    if (row.status!=='Pending') return res.status(409).json({error:'Only pending requests can be reviewed.'});
    row.status=status as 'Approved'|'Rejected'; row.review_note=note;
    row.reviewed_by_user_id=req.user!.id; row.reviewed_by_name=req.user!.name||'School Admin'; row.reviewed_at=new Date();
    await row.save();
    await audit(req,'Reviewed student support request',id,status+' · '+row.request_type);
    return res.json({success:true,request:row});
  } catch { return res.status(500).json({error:'Unable to review support request.'}); }
});
