import express, { type Response } from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { StudentModel, PermissionConsentModel, AuditLogModel } from './models/index.ts';

export const permissionConsentsRouter = express.Router();
const clean = (value: unknown, max: number) => String(value ?? '').trim().slice(0, max);
const types = ['Trip', 'Activity', 'Media', 'Medical', 'Other'] as const;
const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value + 'T00:00:00Z')) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
const ready = (res: Response) => {
  if (mongoose.connection.readyState === 1) return true;
  res.status(503).json({ error: 'Permission and consent service is temporarily unavailable.' });
  return false;
};
async function audit(req: AuthenticatedRequest, action: string, id: string, details: string) {
  await AuditLogModel.create({
    user_id: req.user?.id || 'unknown', user_name: req.user?.name || 'User',
    user_role: req.user?.role || 'unknown', action, target_type: 'PermissionConsent',
    target_id: id, details, timestamp: new Date().toISOString(),
  });
}
async function resolveParentStudent(req: AuthenticatedRequest, studentId: string) {
  const userId = req.user?.id || '';
  const linked = Array.isArray(req.user?.linked_student_ids) ? req.user!.linked_student_ids!.map(String).slice(0, 30) : [];
  const access: Record<string, unknown>[] = [{ parent_user_id: userId }];
  for (const id of linked) access.push({ record_id: id }, ...(mongoose.Types.ObjectId.isValid(id) ? [{ _id: id }] : []));
  const identity: Record<string, unknown>[] = [{ record_id: studentId }];
  if (mongoose.Types.ObjectId.isValid(studentId)) identity.push({ _id: studentId });
  return StudentModel.findOne({ $and: [{ $or: access }, { $or: identity }] })
    .select('record_id full_name class_name section parent_user_id').lean();
}
async function resolveStudentOwnProfile(req: AuthenticatedRequest) {
  const ids = [req.user?.id, req.user?.linked_id].filter((v): v is string => Boolean(v));
  const clauses: Record<string, unknown>[] = ids.flatMap(id => [{ user_id: id }, { record_id: id }]);
  if (req.user?.linked_id && mongoose.Types.ObjectId.isValid(req.user.linked_id)) clauses.push({ _id: req.user.linked_id });
  if (!clauses.length) return null;
  return StudentModel.findOne({ $or: clauses }).select('record_id full_name class_name section').lean();
}

permissionConsentsRouter.get('/student/permission-consents', authenticateToken, requireExactRole(['student', 'parent']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  try {
    if (req.user!.role === 'parent') {
      const linked = Array.isArray(req.user!.linked_student_ids) ? req.user!.linked_student_ids!.map(String).slice(0, 30) : [];
      const clauses: Record<string, unknown>[] = [{ parent_user_id: req.user!.id }];
      if (linked.length) clauses.push({ student_id: { $in: linked } });
      const rows = await PermissionConsentModel.find({ $or: clauses }).sort({ event_date: 1, created_at: -1 }).limit(300).lean();
      return res.json({ consents: rows });
    }
    const student = await resolveStudentOwnProfile(req);
    if (!student) return res.status(403).json({ error: 'An active linked student profile is required.' });
    const studentId = String(student.record_id || (student as any)._id);
    const rows = await PermissionConsentModel.find({ student_id: studentId }).sort({ event_date: 1, created_at: -1 }).limit(200).lean();
    return res.json({ consents: rows });
  } catch { return res.status(500).json({ error: 'Unable to load permission requests.' }); }
});

permissionConsentsRouter.post('/admin/permission-consents', authenticateToken, requireExactRole(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  const studentId = clean(req.body?.student_id, 100);
  const type = clean(req.body?.consent_type, 20);
  const title = clean(req.body?.title, 160);
  const description = clean(req.body?.description, 1200);
  const eventDate = clean(req.body?.event_date, 10);
  const dueDate = clean(req.body?.due_date, 10);
  if (!studentId || !types.includes(type as typeof types[number]) || title.length < 3 || !validDate(eventDate) || !validDate(dueDate) || dueDate < new Date().toISOString().slice(0, 10) || dueDate > eventDate || eventDate < new Date().toISOString().slice(0, 10)) {
    return res.status(400).json({ error: 'Select a student and valid consent type, enter a title, and choose a future response deadline on or before the event date.' });
  }
  try {
    const identity: Record<string, unknown>[] = [{ record_id: studentId }, { admission_no: studentId }];
    if (mongoose.Types.ObjectId.isValid(studentId)) identity.push({ _id: studentId });
    const student = await StudentModel.findOne({ $or: identity }).select('record_id full_name class_name section parent_user_id').lean();
    if (!student) return res.status(404).json({ error: 'Student record not found.' });
    const canonicalId = String(student.record_id || (student as any)._id);
    const duplicate = await PermissionConsentModel.findOne({ student_id: canonicalId, title, event_date: eventDate, status: { $in: ['Pending', 'Granted'] } }).lean();
    if (duplicate) return res.status(409).json({ error: 'An active consent request with this title already exists for this student and event date.' });
    const row = await PermissionConsentModel.create({
      consent_id: 'consent_' + crypto.randomUUID(), student_id: canonicalId,
      student_name: String(student.full_name || ''), class_name: String(student.class_name || ''),
      section: String(student.section || ''), consent_type: type, title, description,
      event_date: eventDate, due_date: dueDate, status: 'Pending',
      parent_user_id: String(student.parent_user_id || ''), parent_name: '',
      parent_response_note: '', created_by_user_id: req.user!.id, created_by_name: req.user!.name || 'School Admin',
    });
    await audit(req, 'Created student permission consent', row.consent_id, title + ' for ' + row.student_name);
    return res.status(201).json({ success: true, consent: row });
  } catch { return res.status(500).json({ error: 'Unable to create permission request.' }); }
});

permissionConsentsRouter.post('/parent/permission-consents/:id/respond', authenticateToken, requireExactRole(['parent']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  const consentId = clean(req.params.id, 120);
  const response = clean(req.body?.response, 20);
  const note = clean(req.body?.note, 600);
  if (!consentId || !['Granted', 'Declined'].includes(response)) return res.status(400).json({ error: 'Choose Grant or Decline.' });
  try {
    const row = await PermissionConsentModel.findOne({ consent_id: consentId });
    if (!row) return res.status(404).json({ error: 'Permission request not found.' });
    const student = await resolveParentStudent(req, row.student_id);
    if (!student) return res.status(403).json({ error: 'You can only respond for a verified linked child.' });
    if (row.status !== 'Pending') return res.status(409).json({ error: 'This permission request has already been answered or closed.' });
    if (row.due_date < new Date().toISOString().slice(0, 10)) return res.status(409).json({ error: 'The response deadline has passed.' });
    row.status = response as 'Granted' | 'Declined';
    row.parent_user_id = req.user!.id;
    row.parent_name = req.user!.name || 'Verified Parent';
    row.parent_response_note = note;
    row.responded_at = new Date();
    await row.save();
    await audit(req, 'Parent responded to permission consent', consentId, response + ' for ' + row.student_name);
    return res.json({ success: true, consent: row });
  } catch { return res.status(500).json({ error: 'Unable to save parent response.' }); }
});

permissionConsentsRouter.patch('/admin/permission-consents/:id/cancel', authenticateToken, requireExactRole(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  try {
    const row = await PermissionConsentModel.findOne({ consent_id: clean(req.params.id, 120) });
    if (!row) return res.status(404).json({ error: 'Permission request not found.' });
    if (row.status !== 'Pending') return res.status(409).json({ error: 'Only pending requests can be cancelled.' });
    row.status = 'Cancelled';
    await row.save();
    await audit(req, 'Cancelled student permission consent', row.consent_id, row.title);
    return res.json({ success: true, consent: row });
  } catch { return res.status(500).json({ error: 'Unable to cancel permission request.' }); }
});

permissionConsentsRouter.get('/admin/permission-consents', authenticateToken, requireExactRole(['admin', 'super_admin']), async (_req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  try {
    const rows = await PermissionConsentModel.find({}).sort({ event_date: 1, created_at: -1 }).limit(1000).lean();
    return res.json({ consents: rows });
  } catch { return res.status(500).json({ error: 'Unable to load consent requests.' }); }
});
