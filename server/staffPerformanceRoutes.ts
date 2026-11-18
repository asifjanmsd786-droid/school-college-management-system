import express, { type Response } from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { AuditLogModel, StaffPerformanceReviewModel, TeacherModel } from './models/index.ts';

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
async function audit(req: AuthenticatedRequest, action: string, id: string, details: string) {
  await AuditLogModel.create({ user_id: req.user!.id, user_name: req.user!.name || 'School Admin', user_role: req.user!.role, action, target_type: 'StaffPerformanceReview', target_id: id, details, timestamp: new Date().toISOString() });
}

staffPerformanceRouter.get('/admin/staff-performance-reviews', authenticateToken, requireExactRole(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  try {
    const filter: Record<string, unknown> = {};
    if (typeof req.query.teacher_id === 'string' && req.query.teacher_id.trim()) filter.teacher_id = clean(req.query.teacher_id, 120);
    const rows = await StaffPerformanceReviewModel.find(filter).sort({ created_at: -1 }).limit(500).lean();
    return res.json({ reviews: rows.map(toDto) });
  } catch { return res.status(500).json({ error: 'Unable to load staff performance reviews.' }); }
});

staffPerformanceRouter.post('/admin/staff-performance-reviews', authenticateToken, requireExactRole(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  const teacherId = clean(req.body?.teacher_id, 120);
  const period = clean(req.body?.review_period, 80);
  const ratings = req.body?.ratings;
  if (!teacherId || !period || !ratings || typeof ratings !== 'object' || Array.isArray(ratings)) return res.status(400).json({ error: 'Teacher, review period and all five ratings are required.' });
  const normalized: Record<string, number> = {};
  for (const key of ratingKeys) {
    const value = Number(ratings[key]);
    if (!Number.isInteger(value) || value < 1 || value > 5) return res.status(400).json({ error: 'Each performance rating must be a whole number from 1 to 5.' });
    normalized[key] = value;
  }
  try {
    const teacher = await TeacherModel.findOne({ $or: [{ record_id: teacherId }, ...(mongoose.Types.ObjectId.isValid(teacherId) ? [{ _id: teacherId }] : [])] }).lean();
    if (!teacher) return res.status(404).json({ error: 'Teacher not found.' });
    const overall = Number((ratingKeys.reduce((sum, key) => sum + normalized[key], 0) / ratingKeys.length).toFixed(2));
    const reviewId = 'staffreview_' + crypto.randomUUID();
    const row = await StaffPerformanceReviewModel.create({
      review_id: reviewId, teacher_id: String(teacher.record_id || teacher._id), teacher_name: String(teacher.name || ''),
      subject: String(teacher.subject || ''), review_period: period, ratings: normalized, overall_score: overall,
      strengths: clean(req.body?.strengths, 2000), improvement_areas: clean(req.body?.improvement_areas, 2000),
      goals: clean(req.body?.goals, 2000), confidential_note: clean(req.body?.confidential_note, 2000),
      reviewed_by_user_id: req.user!.id, reviewed_by_name: req.user!.name || 'School Admin',
    });
    await audit(req, 'Created staff performance review', reviewId, teacher.name + ' · ' + period + ' · ' + overall + '/5');
    return res.status(201).json({ success: true, review: toDto(row) });
  } catch { return res.status(500).json({ error: 'Unable to save staff performance review.' }); }
});

staffPerformanceRouter.delete('/admin/staff-performance-reviews/:id', authenticateToken, requireExactRole(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  try {
    const id = clean(req.params.id, 120);
    const row = await StaffPerformanceReviewModel.findOneAndDelete({ review_id: id });
    if (!row) return res.status(404).json({ error: 'Performance review not found.' });
    await audit(req, 'Deleted staff performance review', id, row.teacher_name + ' · ' + row.review_period);
    return res.json({ success: true });
  } catch { return res.status(500).json({ error: 'Unable to delete staff performance review.' }); }
});
