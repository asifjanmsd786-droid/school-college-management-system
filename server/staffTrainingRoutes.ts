import express, { type Response } from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { AuditLogModel, StaffTrainingModel, TeacherModel } from './models/index.ts';

export const staffTrainingRouter = express.Router();
const statuses = ['Planned', 'In Progress', 'Completed', 'Cancelled'] as const;
const clean = (value: unknown, max: number) => String(value ?? '').trim().slice(0, max);
const validDate = (value: unknown) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value + 'T00:00:00Z')) && new Date(value + 'T00:00:00Z').toISOString().slice(0,10) === value;
const ready = (res: Response) => { if (mongoose.connection.readyState === 1) return true; res.status(503).json({ error: 'Staff training service is temporarily unavailable.' }); return false; };
const toDto = (row: any) => ({
  training_id: String(row.training_id), teacher_id: String(row.teacher_id), teacher_name: String(row.teacher_name),
  title: String(row.title), provider: String(row.provider || ''), training_type: String(row.training_type || ''),
  start_date: String(row.start_date), end_date: String(row.end_date), hours: Number(row.hours),
  status: row.status, notes: String(row.notes || ''), created_by_name: String(row.created_by_name || ''),
  created_at: row.created_at ? new Date(row.created_at).toISOString() : undefined,
});
async function audit(req: AuthenticatedRequest, action: string, id: string, details: string) {
  await AuditLogModel.create({ user_id: req.user!.id, user_name: req.user!.name || 'School Admin', user_role: req.user!.role, action, target_type: 'StaffTraining', target_id: id, details, timestamp: new Date().toISOString() });
}
staffTrainingRouter.get('/admin/staff-training', authenticateToken, requireExactRole(['admin', 'super_admin']), async (_req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  try { const rows = await StaffTrainingModel.find({}).sort({ start_date: -1, created_at: -1 }).limit(500).lean(); return res.json({ trainings: rows.map(toDto) }); }
  catch { return res.status(500).json({ error: 'Unable to load staff training records.' }); }
});
staffTrainingRouter.post('/admin/staff-training', authenticateToken, requireExactRole(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  const teacherId = clean(req.body?.teacher_id, 120), title = clean(req.body?.title, 160);
  const start = clean(req.body?.start_date, 10), end = clean(req.body?.end_date, 10), hours = Number(req.body?.hours);
  if (!teacherId || !title || !validDate(start) || !validDate(end) || end < start || !Number.isFinite(hours) || hours < 0.5 || hours > 1000) return res.status(400).json({ error: 'Teacher, title, valid dates and training hours (0.5–1000) are required.' });
  try {
    const teacher = await TeacherModel.findOne({ $or: [{ record_id: teacherId }, ...(mongoose.Types.ObjectId.isValid(teacherId) ? [{ _id: teacherId }] : [])] }).lean();
    if (!teacher) return res.status(404).json({ error: 'Teacher not found.' });
    const id = 'training_' + crypto.randomUUID();
    const row = await StaffTrainingModel.create({ training_id: id, teacher_id: String(teacher.record_id || teacher._id), teacher_name: String(teacher.name || ''), title, provider: clean(req.body?.provider,120), training_type: clean(req.body?.training_type,80) || 'Professional Development', start_date: start, end_date: end, hours, status: 'Planned', notes: clean(req.body?.notes,2000), created_by_user_id: req.user!.id, created_by_name: req.user!.name || 'School Admin' });
    await audit(req, 'Created staff training record', id, String(teacher.name || '') + ' · ' + title);
    return res.status(201).json({ success: true, training: toDto(row) });
  } catch { return res.status(500).json({ error: 'Unable to create staff training record.' }); }
});
staffTrainingRouter.patch('/admin/staff-training/:id', authenticateToken, requireExactRole(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  const status = req.body?.status;
  if (!statuses.includes(status)) return res.status(400).json({ error: 'A valid training status is required.' });
  try {
    const row = await StaffTrainingModel.findOneAndUpdate({ training_id: clean(req.params.id,120) }, { $set: { status } }, { new: true, runValidators: true });
    if (!row) return res.status(404).json({ error: 'Training record not found.' });
    await audit(req, 'Updated staff training status', row.training_id, row.teacher_name + ' · ' + status);
    return res.json({ success: true, training: toDto(row) });
  } catch { return res.status(500).json({ error: 'Unable to update training status.' }); }
});
staffTrainingRouter.delete('/admin/staff-training/:id', authenticateToken, requireExactRole(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  try {
    const id = clean(req.params.id,120), row = await StaffTrainingModel.findOneAndDelete({ training_id: id });
    if (!row) return res.status(404).json({ error: 'Training record not found.' });
    await audit(req, 'Deleted staff training record', id, row.teacher_name + ' · ' + row.title);
    return res.json({ success: true });
  } catch { return res.status(500).json({ error: 'Unable to delete training record.' }); }
});
