import express, { type Response } from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { StudentModel, StudentDocumentRequestModel, AuditLogModel } from './models/index.ts';

export const studentDocumentRequestsRouter = express.Router();
const clean = (value: unknown, max: number) => String(value ?? '').trim().slice(0, max);
const allowedTypes = ['Bonafide Certificate', 'Character Certificate', 'Fee Certificate', 'Academic Transcript', 'Transfer Certificate', 'Other'] as const;
const allowedStatuses = ['Approved', 'Rejected', 'Ready', 'Issued'] as const;

function dbReady(res: Response) {
  if (mongoose.connection.readyState === 1) return true;
  res.status(503).json({ error: 'Document request service is temporarily unavailable because the database is offline.' });
  return false;
}
async function audit(req: AuthenticatedRequest, action: string, requestId: string, details: string) {
  await AuditLogModel.create({
    user_id: req.user?.id || 'unknown', user_name: req.user?.name || 'User',
    user_role: req.user?.role || 'unknown', action, target_type: 'StudentDocumentRequest',
    target_id: requestId, details, timestamp: new Date().toISOString(),
  });
}
async function resolveOwnedStudent(req: AuthenticatedRequest, studentId: string) {
  const user = req.user;
  if (!user) return null;
  const clauses: Record<string, unknown>[] = [];
  if (user.role === 'student') {
    clauses.push({ user_id: user.id });
    if (user.linked_id) clauses.push({ record_id: user.linked_id });
  } else if (user.role === 'parent') {
    clauses.push({ parent_user_id: user.id });
    const linkedIds = Array.isArray(user.linked_student_ids) ? user.linked_student_ids.map(String).slice(0, 20) : [];
    for (const id of linkedIds) {
      clauses.push({ record_id: id });
      if (mongoose.Types.ObjectId.isValid(id)) clauses.push({ _id: id });
    }
  }
  if (!clauses.length) return null;
  const idClauses: Record<string, unknown>[] = [{ record_id: studentId }];
  if (mongoose.Types.ObjectId.isValid(studentId)) idClauses.push({ _id: studentId });
  return StudentModel.findOne({ $and: [{ $or: clauses }, { $or: idClauses }] })
    .select('record_id full_name class_name section user_id parent_user_id').lean();
}

studentDocumentRequestsRouter.get('/student/document-requests', authenticateToken, requireExactRole(['student', 'parent']), async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  try {
    const rows = await StudentDocumentRequestModel.find({ requested_by_user_id: req.user!.id })
      .sort({ created_at: -1 }).limit(100).lean();
    return res.json({ requests: rows });
  } catch { return res.status(500).json({ error: 'Unable to load your document requests.' }); }
});

studentDocumentRequestsRouter.post('/student/document-requests', authenticateToken, requireExactRole(['student', 'parent']), async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  const studentId = clean(req.body?.student_id, 100);
  const documentType = clean(req.body?.document_type, 60);
  const purpose = clean(req.body?.purpose, 800);
  const copies = Number(req.body?.copies ?? 1);
  if (!studentId || !allowedTypes.includes(documentType as typeof allowedTypes[number]) || purpose.length < 5 || !Number.isInteger(copies) || copies < 1 || copies > 5) {
    return res.status(400).json({ error: 'Select a valid linked student and document type, explain the purpose (at least 5 characters), and request 1–5 copies.' });
  }
  try {
    const student = await resolveOwnedStudent(req, studentId);
    if (!student) return res.status(403).json({ error: 'You may only request documents for your own profile or a verified linked child.' });
    const duplicate = await StudentDocumentRequestModel.findOne({
      requested_by_user_id: req.user!.id, student_id: String(student.record_id || student._id),
      document_type: documentType, status: { $in: ['Pending', 'Approved', 'Ready'] },
    }).lean();
    if (duplicate) return res.status(409).json({ error: 'An active request for this document already exists.' });
    const requestId = 'docreq_' + crypto.randomUUID();
    const row = await StudentDocumentRequestModel.create({
      request_id: requestId, student_id: String(student.record_id || student._id),
      student_name: String(student.full_name || ''), class_name: String(student.class_name || ''),
      section: String(student.section || ''), requested_by_user_id: req.user!.id,
      requested_by_name: req.user!.name || 'Student/Parent', requested_by_role: req.user!.role,
      document_type: documentType, purpose, copies, status: 'Pending',
    });
    await audit(req, 'Created student document request', requestId, documentType + ' for ' + row.student_name);
    return res.status(201).json({ success: true, request: row });
  } catch (error: any) {
    if (error?.code === 11000) return res.status(409).json({ error: 'An active request for this document already exists.' });
    return res.status(500).json({ error: 'Unable to submit the document request.' });
  }
});

studentDocumentRequestsRouter.get('/admin/document-requests', authenticateToken, requireExactRole(['admin', 'super_admin']), async (_req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  try {
    const rows = await StudentDocumentRequestModel.find({}).sort({ created_at: -1 }).limit(500).lean();
    return res.json({ requests: rows });
  } catch { return res.status(500).json({ error: 'Unable to load document requests.' }); }
});

studentDocumentRequestsRouter.patch('/admin/document-requests/:id', authenticateToken, requireExactRole(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  const requestId = clean(req.params.id, 100);
  const status = clean(req.body?.status, 20);
  const note = clean(req.body?.admin_note, 1000);
  if (!requestId || !allowedStatuses.includes(status as typeof allowedStatuses[number])) {
    return res.status(400).json({ error: 'Choose a valid request status.' });
  }
  if (status === 'Rejected' && note.length < 3) return res.status(400).json({ error: 'A reason is required when rejecting a request.' });
  try {
    const row = await StudentDocumentRequestModel.findOne({ request_id: requestId });
    if (!row) return res.status(404).json({ error: 'Document request not found.' });
    if (row.status === 'Rejected' || row.status === 'Issued') return res.status(409).json({ error: 'This request is already closed.' });
    const transitions: Record<string, string[]> = {
      Pending: ['Approved', 'Rejected'], Approved: ['Ready', 'Rejected'], Ready: ['Issued', 'Rejected'],
    };
    if (!transitions[row.status]?.includes(status)) return res.status(409).json({ error: 'This status transition is not allowed.' });
    row.status = status as typeof row.status;
    row.admin_note = note;
    row.reviewed_by_user_id = req.user!.id;
    row.reviewed_by_name = req.user!.name || 'School Admin';
    row.reviewed_at = new Date();
    if (status === 'Issued') row.issued_at = new Date();
    await row.save();
    await audit(req, 'Updated student document request', requestId, status + (note ? ': ' + note : ''));
    return res.json({ success: true, request: row });
  } catch { return res.status(500).json({ error: 'Unable to update the document request.' }); }
});
