import express, { type Response } from 'express';
import mongoose, { type ClientSession } from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { StudentModel, StudentDocumentRequestModel, AuditLogModel } from './models/index.ts';

export const studentDocumentRequestsRouter = express.Router();
const clean = (value: unknown, max: number) => String(value ?? '').trim().slice(0, max);
const allowedTypes = ['Bonafide Certificate', 'Character Certificate', 'Fee Certificate', 'Academic Transcript', 'Transfer Certificate', 'Other'] as const;
const allowedStatuses = ['Approved', 'Rejected', 'Ready', 'Issued'] as const;

class DocumentRequestError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

function dbReady(res: Response) {
  if (mongoose.connection.readyState === 1) return true;
  res.status(503).json({ error: 'Document request service is temporarily unavailable because the database is offline.' });
  return false;
}
async function audit(session: ClientSession, req: AuthenticatedRequest, action: string, requestId: string, details: string) {
  await AuditLogModel.create([{
    user_id: req.user?.id || 'unknown', user_name: req.user?.name || 'User',
    user_role: req.user?.role || 'unknown', action, target_type: 'StudentDocumentRequest',
    target_id: requestId, details, timestamp: new Date().toISOString(),
  }], { session });
}
function failure(res: Response, error: any, fallback: string) {
  if (error instanceof DocumentRequestError) return res.status(error.status).json({ error: error.message });
  if (error?.code === 11000) return res.status(409).json({ error: 'An active request for this document already exists.' });
  return res.status(500).json({ error: fallback });
}

async function resolveOwnedStudent(req: AuthenticatedRequest, studentId: string, session?: ClientSession) {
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
  let query = StudentModel.findOne({ $and: [{ $or: clauses }, { $or: idClauses }] })
    .select('record_id full_name class_name section user_id parent_user_id');
  if (session) query = query.session(session);
  return query.lean();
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
  const session = await mongoose.startSession();
  try {
    const requestId = 'docreq_' + crypto.randomUUID();
    let row: any = null;
    await session.withTransaction(async () => {
      const student = await resolveOwnedStudent(req, studentId, session);
      if (!student) throw new DocumentRequestError(403, 'You may only request documents for your own profile or a verified linked child.');
      const canonicalStudentId = String(student.record_id || student._id);
      const duplicate = await StudentDocumentRequestModel.findOne({
        requested_by_user_id: req.user!.id, student_id: canonicalStudentId,
        document_type: documentType, status: { $in: ['Pending', 'Approved', 'Ready'] },
      }).session(session).select('_id').lean();
      if (duplicate) throw new DocumentRequestError(409, 'An active request for this document already exists.');
      const created = await StudentDocumentRequestModel.create([{
        request_id: requestId, student_id: canonicalStudentId,
        student_name: String(student.full_name || ''), class_name: String(student.class_name || ''),
        section: String(student.section || ''), requested_by_user_id: req.user!.id,
        requested_by_name: req.user!.name || 'Student/Parent', requested_by_role: req.user!.role,
        document_type: documentType, purpose, copies, status: 'Pending',
      }], { session });
      row = created[0];
      await audit(session, req, 'Created student document request', requestId, documentType + ' for ' + row.student_name);
    });
    return res.status(201).json({ success: true, request: row });
  } catch (error: any) {
    return failure(res, error, 'Unable to submit the document request. No changes were committed.');
  } finally { await session.endSession(); }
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
  const session = await mongoose.startSession();
  try {
    let row: any = null;
    await session.withTransaction(async () => {
      const current = await StudentDocumentRequestModel.findOne({ request_id: requestId }).session(session);
      if (!current) throw new DocumentRequestError(404, 'Document request not found.');
      const transitions: Record<string, string[]> = {
        Pending: ['Approved', 'Rejected'], Approved: ['Ready', 'Rejected'], Ready: ['Issued', 'Rejected'],
      };
      if (!transitions[current.status]?.includes(status)) throw new DocumentRequestError(409, 'This status transition is not allowed or the request has already changed.');
      const now = new Date();
      row = await StudentDocumentRequestModel.findOneAndUpdate(
        { request_id: requestId, status: current.status },
        { $set: {
          status, admin_note: note, reviewed_by_user_id: req.user!.id,
          reviewed_by_name: req.user!.name || 'School Admin', reviewed_at: now,
          ...(status === 'Issued' ? { issued_at: now } : {}),
        } },
        { new: true, runValidators: true, session },
      );
      if (!row) throw new DocumentRequestError(409, 'This request has already changed. Refresh and try again.');
      await audit(session, req, 'Updated student document request', requestId, status + (note ? ': ' + note : ''));
    });
    return res.json({ success: true, request: row });
  } catch (error: any) {
    return failure(res, error, 'Unable to update the document request. No changes were committed.');
  } finally { await session.endSession(); }
});
