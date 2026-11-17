import express, { type Response } from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { StudentModel, StudentFeedbackModel, AuditLogModel } from './models/index.ts';

export const studentFeedbackRouter = express.Router();
const clean = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max);
const categories = ['Academic','Facilities','Transport','Safety','Staff','Other'] as const;
const statuses = ['UnderReview','Resolved','Dismissed'] as const;
const ready = (res: Response) => {
  if (mongoose.connection.readyState === 1) return true;
  res.status(503).json({ error: 'Student feedback service is temporarily unavailable.' });
  return false;
};
async function audit(req: AuthenticatedRequest, action: string, id: string, details: string) {
  await AuditLogModel.create({
    user_id: req.user?.id || 'unknown', user_name: req.user?.name || 'User',
    user_role: req.user?.role || 'unknown', action, target_type: 'StudentFeedback',
    target_id: id, details, timestamp: new Date().toISOString(),
  });
}
async function findOwnedStudent(req: AuthenticatedRequest, studentId: string) {
  const access: Record<string, unknown>[] = [];
  if (req.user!.role === 'parent') {
    access.push({ parent_user_id: req.user!.id });
    const linked = Array.isArray(req.user!.linked_student_ids) ? req.user!.linked_student_ids!.map(String).slice(0, 30) : [];
    for (const id of linked) access.push({ record_id: id }, ...(mongoose.Types.ObjectId.isValid(id) ? [{ _id: id }] : []));
  } else {
    for (const id of [req.user!.id, req.user!.linked_id].filter((v): v is string => Boolean(v))) {
      access.push({ user_id: id }, { record_id: id }, ...(mongoose.Types.ObjectId.isValid(id) ? [{ _id: id }] : []));
    }
  }
  const identity: Record<string, unknown>[] = [{ record_id: studentId }, { admission_no: studentId }];
  if (mongoose.Types.ObjectId.isValid(studentId)) identity.push({ _id: studentId });
  if (!access.length) return null;
  return StudentModel.findOne({ $and: [{ $or: access }, { $or: identity }] })
    .select('record_id full_name class_name section').lean();
}

studentFeedbackRouter.get('/student/feedback', authenticateToken, requireExactRole(['student','parent']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  try {
    const rows = await StudentFeedbackModel.find({ submitted_by_user_id: req.user!.id })
      .sort({ created_at: -1 }).limit(100).lean();
    return res.json({ feedback: rows });
  } catch { return res.status(500).json({ error: 'Unable to load submitted feedback.' }); }
});

studentFeedbackRouter.post('/student/feedback', authenticateToken, requireExactRole(['student','parent']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  const studentId = clean(req.body?.student_id, 100);
  const category = clean(req.body?.category, 20);
  const subject = clean(req.body?.subject, 120);
  const message = clean(req.body?.message, 3000);
  if (!studentId || !categories.includes(category as typeof categories[number]) || subject.length < 4 || message.length < 10) {
    return res.status(400).json({ error: 'Select a linked student and category, provide a subject of at least 4 characters and message of at least 10 characters.' });
  }
  try {
    const student = await findOwnedStudent(req, studentId);
    if (!student) return res.status(403).json({ error: 'You may only submit feedback for your own profile or a verified linked child.' });
    const row = await StudentFeedbackModel.create({
      feedback_id: 'feedback_' + crypto.randomUUID(),
      student_id: String(student.record_id || (student as any)._id),
      student_name: String(student.full_name || ''), class_name: String(student.class_name || ''),
      section: String(student.section || ''), submitted_by_user_id: req.user!.id,
      submitted_by_name: req.user!.name || 'Student/Parent',
      submitted_by_role: req.user!.role as 'student' | 'parent',
      category, subject, message, status: 'Submitted',
    });
    await audit(req, 'Submitted student feedback', row.feedback_id, category + ' · ' + subject);
    return res.status(201).json({ success: true, feedback: row });
  } catch { return res.status(500).json({ error: 'Unable to submit feedback.' }); }
});

studentFeedbackRouter.get('/admin/feedback', authenticateToken, requireExactRole(['admin','super_admin']), async (_req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  try {
    const rows = await StudentFeedbackModel.find({}).sort({ created_at: -1 }).limit(1000).lean();
    return res.json({ feedback: rows });
  } catch { return res.status(500).json({ error: 'Unable to load feedback queue.' }); }
});

studentFeedbackRouter.patch('/admin/feedback/:id/review', authenticateToken, requireExactRole(['admin','super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  const id = clean(req.params.id, 120);
  const status = clean(req.body?.status, 20);
  const response = clean(req.body?.admin_response, 1500);
  if (!id || !statuses.includes(status as typeof statuses[number])) return res.status(400).json({ error: 'Choose Under Review, Resolved or Dismissed.' });
  if (status === 'Resolved' && response.length < 3) return res.status(400).json({ error: 'A response is required when resolving feedback.' });
  try {
    const row = await StudentFeedbackModel.findOne({ feedback_id: id });
    if (!row) return res.status(404).json({ error: 'Feedback not found.' });
    if (row.status === 'Resolved' || row.status === 'Dismissed') return res.status(409).json({ error: 'Closed feedback cannot be changed.' });
    row.status = status as typeof statuses[number];
    row.admin_response = response;
    row.reviewed_by_user_id = req.user!.id;
    row.reviewed_by_name = req.user!.name || 'School Admin';
    row.reviewed_at = new Date();
    await row.save();
    await audit(req, 'Reviewed student feedback', id, status + ' · ' + row.subject);
    return res.json({ success: true, feedback: row });
  } catch { return res.status(500).json({ error: 'Unable to review feedback.' }); }
});
