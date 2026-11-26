import express, { type Response } from 'express';
import mongoose, { type ClientSession } from 'mongoose';
import crypto from 'node:crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { AuditLogModel, ExamIncidentModel, ExamSeatingPlanModel } from './models/index.ts';

export const examIncidentRouter = express.Router();

class ExamIncidentError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const clean = (value: unknown, max: number) =>
  typeof value === 'string' ? value.replace(/\0/g, '').trim().slice(0, max) : '';

const ready = (res: Response) => {
  if (mongoose.connection.readyState === 1) return true;
  res.status(503).json({ error: 'Exam incident service unavailable.' });
  return false;
};

const dto = (row: any) => ({
  incident_id: String(row.incident_id),
  plan_id: String(row.plan_id),
  exam_id: String(row.exam_id),
  exam_title: String(row.exam_title),
  exam_date: String(row.exam_date),
  session: row.session,
  room: String(row.room),
  class_name: String(row.class_name),
  section: String(row.section),
  category: row.category,
  severity: row.severity,
  title: String(row.title),
  description: String(row.description),
  involved_student_id: String(row.involved_student_id || ''),
  involved_student_name: String(row.involved_student_name || ''),
  action_taken: String(row.action_taken || ''),
  status: row.status,
  resolution_note: String(row.resolution_note || ''),
  reported_by_user_id: String(row.reported_by_user_id),
  reported_by_name: String(row.reported_by_name),
  reviewed_by_name: String(row.reviewed_by_name || ''),
  created_at: row.created_at ? new Date(row.created_at).toISOString() : undefined,
  updated_at: row.updated_at ? new Date(row.updated_at).toISOString() : undefined,
});

async function audit(
  session: ClientSession,
  req: AuthenticatedRequest,
  action: string,
  incidentId: string,
  details: string,
) {
  await AuditLogModel.create([{
    user_id: req.user!.id,
    user_name: req.user!.name || 'School Admin',
    user_role: req.user!.role,
    action,
    target_type: 'ExamIncident',
    target_id: incidentId,
    details,
    timestamp: new Date().toISOString(),
  }], { session });
}

function failure(res: Response, error: any, fallback: string) {
  if (error instanceof ExamIncidentError) {
    return res.status(error.status).json({ error: error.message });
  }
  if (error?.code === 11000) {
    return res.status(409).json({ error: 'Incident identifier conflict; refresh and try again.' });
  }
  return res.status(500).json({ error: fallback });
}

examIncidentRouter.get(
  '/admin/exam-incidents',
  authenticateToken,
  requireExactRole(['admin', 'super_admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ready(res)) return;
    try {
      const filter: Record<string, string> = {};
      const status = clean(req.query.status, 20);
      const severity = clean(req.query.severity, 20);
      if (status) filter.status = status;
      if (severity) filter.severity = severity;
      const rows = await ExamIncidentModel.find(filter).sort({ created_at: -1 }).limit(500).lean();
      return res.json({ incidents: rows.map(dto) });
    } catch {
      return res.status(500).json({ error: 'Unable to load exam incidents.' });
    }
  },
);

examIncidentRouter.post(
  '/admin/exam-incidents',
  authenticateToken,
  requireExactRole(['admin', 'super_admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ready(res)) return;
    const planId = clean(req.body?.plan_id, 150);
    const category = clean(req.body?.category, 40);
    const severity = clean(req.body?.severity, 20);
    const title = clean(req.body?.title, 120);
    const description = clean(req.body?.description, 3000);
    const studentId = clean(req.body?.involved_student_id, 120);
    const actionTaken = clean(req.body?.action_taken, 1500);

    if (
      !planId ||
      !['Malpractice', 'DisruptiveBehaviour', 'UnauthorizedMaterial', 'Safety', 'Medical', 'Other'].includes(category) ||
      !['Low', 'Medium', 'High', 'Critical'].includes(severity) ||
      title.length < 4 ||
      description.length < 10
    ) {
      return res.status(400).json({ error: 'Provide a valid seating plan, category, severity, title and incident description.' });
    }

    const session = await mongoose.startSession();
    try {
      let createdIncident: any = null;
      await session.withTransaction(async () => {
        const plan = await ExamSeatingPlanModel.findOne({ plan_id: planId }).session(session).lean();
        if (!plan) throw new ExamIncidentError(404, 'Exam seating plan not found.');

        let student: any = null;
        if (studentId) {
          student = (plan.seats || []).find((seat: any) => String(seat.student_id) === studentId);
          if (!student) throw new ExamIncidentError(400, 'Involved student must belong to the selected seating plan.');
        }

        const incidentId = 'incident_' + crypto.randomUUID();
        const rows = await ExamIncidentModel.create([{
          incident_id: incidentId,
          plan_id: plan.plan_id,
          exam_id: plan.exam_id,
          exam_title: plan.exam_title,
          exam_date: plan.exam_date,
          session: plan.session,
          room: plan.room,
          class_name: plan.class_name,
          section: plan.section,
          category,
          severity,
          title,
          description,
          involved_student_id: studentId,
          involved_student_name: student?.student_name || '',
          action_taken: actionTaken,
          status: 'Open',
          reported_by_user_id: req.user!.id,
          reported_by_name: req.user!.name || 'School Admin',
        }], { session });
        createdIncident = rows[0];
        await audit(session, req, 'Reported exam incident', incidentId, plan.exam_title + ' · ' + title + ' · ' + severity);
      });
      return res.status(201).json({ success: true, incident: dto(createdIncident) });
    } catch (error: any) {
      return failure(res, error, 'Unable to report exam incident. No changes were committed.');
    } finally {
      await session.endSession();
    }
  },
);

examIncidentRouter.patch(
  '/admin/exam-incidents/:id/review',
  authenticateToken,
  requireExactRole(['admin', 'super_admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ready(res)) return;
    const incidentId = clean(req.params.id, 150);
    const status = clean(req.body?.status, 20);
    const actionTaken = clean(req.body?.action_taken, 1500);
    const resolutionNote = clean(req.body?.resolution_note, 1500);
    if (
      !['UnderReview', 'Resolved', 'Dismissed'].includes(status) ||
      (status === 'Resolved' && resolutionNote.length < 5)
    ) {
      return res.status(400).json({ error: 'Choose a valid review status; resolved incidents require a resolution note.' });
    }

    const session = await mongoose.startSession();
    try {
      let updatedIncident: any = null;
      await session.withTransaction(async () => {
        const updates: Record<string, unknown> = { status, reviewed_by_name: req.user!.name || 'School Admin' };
        if (actionTaken) updates.action_taken = actionTaken;
        if (resolutionNote) updates.resolution_note = resolutionNote;

        updatedIncident = await ExamIncidentModel.findOneAndUpdate(
          { incident_id: incidentId, status: { $in: ['Open', 'UnderReview'] } },
          { $set: updates },
          { new: true, runValidators: true, session },
        );
        if (!updatedIncident) throw new ExamIncidentError(404, 'Open incident not found or already reviewed.');
        await audit(
          session,
          req,
          'Reviewed exam incident',
          incidentId,
          status + ' · ' + (resolutionNote || actionTaken || 'No note'),
        );
      });
      return res.json({ success: true, incident: dto(updatedIncident) });
    } catch (error: any) {
      return failure(res, error, 'Unable to update exam incident. No changes were committed.');
    } finally {
      await session.endSession();
    }
  },
);
