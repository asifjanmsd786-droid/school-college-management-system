import express, { type Response } from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { AuditLogModel, ExamAttendanceModel, ExamSeatingPlanModel, TeacherModel } from './models/index.ts';

export const examAttendanceRouter = express.Router();
const clean = (v: unknown, max = 160) => String(v ?? '').trim().slice(0, max);
const dto = (r: any) => ({
  attendance_id: String(r.attendance_id), plan_id: String(r.plan_id), exam_id: String(r.exam_id),
  exam_title: String(r.exam_title), exam_date: String(r.exam_date), session: r.session,
  room: String(r.room), class_name: String(r.class_name), section: String(r.section),
  invigilators: (r.invigilators || []).map((x: any) => ({ teacher_id: String(x.teacher_id), teacher_name: String(x.teacher_name) })),
  marks: (r.marks || []).map((x: any) => ({ student_id: String(x.student_id), student_name: String(x.student_name), roll_no: String(x.roll_no), seat_number: String(x.seat_number), status: x.status, note: String(x.note || '') })),
  recorded_by_name: String(r.recorded_by_name || ''), created_at: r.created_at ? new Date(r.created_at).toISOString() : undefined,
});
const ready = (res: Response) => {
  if (mongoose.connection.readyState === 1) return true;
  res.status(503).json({ error: 'Exam attendance service unavailable.' });
  return false;
};
async function audit(req: AuthenticatedRequest, action: string, id: string, details: string) {
  await AuditLogModel.create({ user_id: req.user!.id, user_name: req.user!.name || 'School Admin', user_role: req.user!.role, action, target_type: 'ExamAttendance', target_id: id, details, timestamp: new Date().toISOString() });
}
examAttendanceRouter.get('/admin/exam-attendance', authenticateToken, requireExactRole(['admin', 'super_admin']), async (_req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  try {
    const [plans, rows] = await Promise.all([
      ExamSeatingPlanModel.find({}).sort({ exam_date: 1, room: 1 }).limit(1000).lean(),
      ExamAttendanceModel.find({}).sort({ exam_date: -1, room: 1 }).limit(1000).lean(),
    ]);
    return res.json({ plans: plans.map((p: any) => ({ plan_id: p.plan_id, exam_id: p.exam_id, exam_title: p.exam_title, exam_date: p.exam_date, session: p.session, room: p.room, class_name: p.class_name, section: p.section, seats: p.seats.map((s: any) => ({ student_id: s.student_id, student_name: s.student_name, roll_no: s.roll_no, seat_number: s.seat_number })) })), records: rows.map(dto) });
  } catch { return res.status(500).json({ error: 'Unable to load exam attendance.' }); }
});
examAttendanceRouter.put('/admin/exam-attendance/:planId', authenticateToken, requireExactRole(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  const planId = clean(req.params.planId, 180);
  const marks = Array.isArray(req.body?.marks) ? req.body.marks : [];
  const invigilatorIds = Array.isArray(req.body?.invigilator_ids) ? req.body.invigilator_ids.map((x: unknown) => clean(x, 120)) : [];
  if (!planId || invigilatorIds.length > 5 || new Set(invigilatorIds).size !== invigilatorIds.length || invigilatorIds.some((x: string) => !x) || marks.length > 500) return res.status(400).json({ error: 'Provide a valid seating plan, up to five unique invigilators and a valid attendance roster.' });
  try {
    const plan = await ExamSeatingPlanModel.findOne({ plan_id: planId }).lean();
    if (!plan) return res.status(404).json({ error: 'Seating plan not found. Create the seating plan first.' });
    if (marks.length !== plan.seats.length) return res.status(400).json({ error: 'Attendance must include every student in the seating plan exactly once.' });
    const seatById = new Map<string, { student_name: string; roll_no: string; seat_number: string }>(plan.seats.map((s: any) => [String(s.student_id), { student_name: String(s.student_name), roll_no: String(s.roll_no), seat_number: String(s.seat_number) }] as [string, { student_name: string; roll_no: string; seat_number: string }]));
    const seen = new Set<string>();
    const normalized: Array<{ student_id: string; student_name: string; roll_no: string; seat_number: string; status: 'Unmarked' | 'Present' | 'Absent' | 'Late' | 'Excused'; note: string }> = [];
    for (const raw of marks) {
      const id = clean(raw?.student_id, 120), seat = seatById.get(id), status = clean(raw?.status, 20);
      if (!seat || seen.has(id) || !['Unmarked', 'Present', 'Absent', 'Late', 'Excused'].includes(status)) return res.status(400).json({ error: 'Attendance contains an unknown, duplicate or invalid student status.' });
      const note = clean(raw?.note, 300);
      normalized.push({ student_id: id, student_name: seat.student_name, roll_no: seat.roll_no, seat_number: seat.seat_number, status: status as 'Unmarked' | 'Present' | 'Absent' | 'Late' | 'Excused', note });
      seen.add(id);
    }
    const teachers = invigilatorIds.length ? await TeacherModel.find({ status: 'Active', $or: [{ record_id: { $in: invigilatorIds } }, { _id: { $in: invigilatorIds.filter((x: string) => mongoose.Types.ObjectId.isValid(x)) } }] }).lean() : [];
    const teacherMap = new Map<string, any>();
    for (const t of teachers) { teacherMap.set(String(t.record_id || t._id), t); teacherMap.set(String(t._id), t); }
    if (teachers.length !== invigilatorIds.length) return res.status(400).json({ error: 'All invigilators must be active teacher records.' });
    const invigilators = invigilatorIds.map((id: string) => { const t = teacherMap.get(id); return { teacher_id: id, teacher_name: String(t.name) }; });
    if (invigilatorIds.length) {
      const clash = await ExamAttendanceModel.findOne({ plan_id: { $ne: planId }, exam_date: plan.exam_date, session: plan.session, 'invigilators.teacher_id': { $in: invigilatorIds } }).lean();
      if (clash) return res.status(409).json({ error: 'An invigilator is already assigned to another room in this exam session.' });
    }
    const existing = await ExamAttendanceModel.findOne({ plan_id: planId }).lean();
    const row = await ExamAttendanceModel.findOneAndUpdate({ plan_id: planId }, {
      $set: { exam_id: plan.exam_id, exam_title: plan.exam_title, exam_date: plan.exam_date, session: plan.session, room: plan.room, class_name: plan.class_name, section: plan.section, invigilators, marks: normalized, recorded_by_name: req.user!.name || 'School Admin' },
      $setOnInsert: { attendance_id: 'examatt_' + crypto.randomUUID() },
    }, { new: true, upsert: true, runValidators: true });
    if (!row) return res.status(500).json({ error: 'Unable to confirm saved exam attendance.' });
    await audit(req, existing ? 'Updated exam attendance' : 'Recorded exam attendance', row.attendance_id, plan.exam_title + ' · ' + plan.room);
    return res.json({ success: true, record: dto(row) });
  } catch (err: any) {
    if (err?.code === 11000) return res.status(409).json({ error: 'An attendance record or invigilator assignment conflicts with another saved record.' });
    return res.status(500).json({ error: 'Unable to save exam attendance.' });
  }
});
