import express, { type Response } from 'express';
import mongoose, { type ClientSession } from 'mongoose';
import crypto from 'node:crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { AuditLogModel, ExamAttendanceModel, ExamSeatingPlanModel, TeacherModel } from './models/index.ts';

export const examAttendanceRouter = express.Router();

class ExamAttendanceError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const clean = (value: unknown, max = 160) => String(value ?? '').trim().slice(0, max);

const dto = (row: any) => ({
  attendance_id: String(row.attendance_id),
  plan_id: String(row.plan_id),
  exam_id: String(row.exam_id),
  exam_title: String(row.exam_title),
  exam_date: String(row.exam_date),
  session: row.session,
  room: String(row.room),
  class_name: String(row.class_name),
  section: String(row.section),
  invigilators: (row.invigilators || []).map((item: any) => ({
    teacher_id: String(item.teacher_id),
    teacher_name: String(item.teacher_name),
  })),
  marks: (row.marks || []).map((item: any) => ({
    student_id: String(item.student_id),
    student_name: String(item.student_name),
    roll_no: String(item.roll_no),
    seat_number: String(item.seat_number),
    status: item.status,
    note: String(item.note || ''),
  })),
  recorded_by_name: String(row.recorded_by_name || ''),
  created_at: row.created_at ? new Date(row.created_at).toISOString() : undefined,
});

const ready = (res: Response) => {
  if (mongoose.connection.readyState === 1) return true;
  res.status(503).json({ error: 'Exam attendance service unavailable.' });
  return false;
};

async function audit(session: ClientSession, req: AuthenticatedRequest, action: string, id: string, details: string) {
  await AuditLogModel.create([{
    user_id: req.user!.id,
    user_name: req.user!.name || 'School Admin',
    user_role: req.user!.role,
    action,
    target_type: 'ExamAttendance',
    target_id: id,
    details,
    timestamp: new Date().toISOString(),
  }], { session });
}

function failure(res: Response, error: any) {
  if (error instanceof ExamAttendanceError) return res.status(error.status).json({ error: error.message });
  if (error?.code === 11000) return res.status(409).json({ error: 'An attendance record or invigilator assignment conflicts with another saved record.' });
  return res.status(500).json({ error: 'Unable to save exam attendance. No changes were committed.' });
}

examAttendanceRouter.get(
  '/admin/exam-attendance',
  authenticateToken,
  requireExactRole(['admin', 'super_admin']),
  async (_req: AuthenticatedRequest, res: Response) => {
    if (!ready(res)) return;
    try {
      const [plans, rows] = await Promise.all([
        ExamSeatingPlanModel.find({}).sort({ exam_date: 1, room: 1 }).limit(1000).lean(),
        ExamAttendanceModel.find({}).sort({ exam_date: -1, room: 1 }).limit(1000).lean(),
      ]);
      return res.json({
        plans: plans.map((plan: any) => ({
          plan_id: plan.plan_id,
          exam_id: plan.exam_id,
          exam_title: plan.exam_title,
          exam_date: plan.exam_date,
          session: plan.session,
          room: plan.room,
          class_name: plan.class_name,
          section: plan.section,
          seats: (plan.seats || []).map((seat: any) => ({
            student_id: seat.student_id,
            student_name: seat.student_name,
            roll_no: seat.roll_no,
            seat_number: seat.seat_number,
          })),
        })),
        records: rows.map(dto),
      });
    } catch {
      return res.status(500).json({ error: 'Unable to load exam attendance.' });
    }
  },
);

examAttendanceRouter.put(
  '/admin/exam-attendance/:planId',
  authenticateToken,
  requireExactRole(['admin', 'super_admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ready(res)) return;
    const planId = clean(req.params.planId, 180);
    const marks = Array.isArray(req.body?.marks) ? req.body.marks : [];
    const invigilatorIds = Array.isArray(req.body?.invigilator_ids)
      ? req.body.invigilator_ids.map((value: unknown) => clean(value, 120))
      : [];

    if (
      !planId ||
      invigilatorIds.length > 5 ||
      new Set(invigilatorIds).size !== invigilatorIds.length ||
      invigilatorIds.some((value: string) => !value) ||
      marks.length > 500
    ) {
      return res.status(400).json({ error: 'Provide a valid seating plan, up to five unique invigilators and a valid attendance roster.' });
    }

    const session = await mongoose.startSession();
    try {
      let saved: any = null;
      await session.withTransaction(async () => {
        const plan = await ExamSeatingPlanModel.findOne({ plan_id: planId }).session(session).lean();
        if (!plan) throw new ExamAttendanceError(404, 'Seating plan not found. Create the seating plan first.');
        if (marks.length !== (plan.seats || []).length) {
          throw new ExamAttendanceError(400, 'Attendance must include every student in the seating plan exactly once.');
        }

        const seatById = new Map<string, { student_name: string; roll_no: string; seat_number: string }>(
          (plan.seats || []).map((seat: any) => [
            String(seat.student_id),
            { student_name: String(seat.student_name), roll_no: String(seat.roll_no), seat_number: String(seat.seat_number) },
          ]),
        );
        const seen = new Set<string>();
        const normalized: Array<{
          student_id: string;
          student_name: string;
          roll_no: string;
          seat_number: string;
          status: 'Unmarked' | 'Present' | 'Absent' | 'Late' | 'Excused';
          note: string;
        }> = [];

        for (const raw of marks) {
          const studentId = clean(raw?.student_id, 120);
          const seat = seatById.get(studentId);
          const status = clean(raw?.status, 20);
          if (!seat || seen.has(studentId) || !['Unmarked', 'Present', 'Absent', 'Late', 'Excused'].includes(status)) {
            throw new ExamAttendanceError(400, 'Attendance contains an unknown, duplicate or invalid student status.');
          }
          normalized.push({
            student_id: studentId,
            student_name: seat.student_name,
            roll_no: seat.roll_no,
            seat_number: seat.seat_number,
            status: status as 'Unmarked' | 'Present' | 'Absent' | 'Late' | 'Excused',
            note: clean(raw?.note, 300),
          });
          seen.add(studentId);
        }

        const teachers = invigilatorIds.length
          ? await TeacherModel.find({
              status: 'Active',
              $or: [
                { record_id: { $in: invigilatorIds } },
                { _id: { $in: invigilatorIds.filter((value: string) => mongoose.Types.ObjectId.isValid(value)&&/^[a-fA-F0-9]{24}$/.test(value)).map((value:string)=>new mongoose.Types.ObjectId(value)) } },
              ],
            }).session(session).lean()
          : [];
        const teacherMap = new Map<string, any>();
        for (const teacher of teachers) {
          teacherMap.set(String(teacher.record_id || teacher._id), teacher);
          teacherMap.set(String(teacher._id), teacher);
        }
        if (teachers.length !== invigilatorIds.length) {
          throw new ExamAttendanceError(400, 'All invigilators must be active teacher records.');
        }
        const invigilators = invigilatorIds.map((id: string) => {
          const teacher = teacherMap.get(id);
          if (!teacher) throw new ExamAttendanceError(400, 'All invigilators must be active teacher records.');
          return { teacher_id: id, teacher_name: String(teacher.name) };
        });

        const invigilators = invigilatorIds.map((id: string) => {
          const teacher = teacherMap.get(id);
          if (!teacher) throw new ExamAttendanceError(400, 'All invigilators must be active teacher records.');
          // Persist one canonical identity so record_id and Mongo _id cannot bypass
          // the cross-room unique index for the same teacher.
          return { teacher_id: String(teacher.record_id || teacher._id), teacher_name: String(teacher.name) };
        });
        const canonicalInvigilatorIds=invigilators.map((item:any)=>item.teacher_id);

        if (canonicalInvigilatorIds.length) {
          const clash = await ExamAttendanceModel.findOne({
            plan_id: { $ne: planId },
            exam_date: plan.exam_date,
            session: plan.session,
            'invigilators.teacher_id': { $in: canonicalInvigilatorIds },
          }).session(session).lean();
          if (clash) throw new ExamAttendanceError(409, 'An invigilator is already assigned to another room in this exam session.');
        }

        const existing = await ExamAttendanceModel.findOne({ plan_id: planId }).session(session).select('attendance_id').lean();
        saved = await ExamAttendanceModel.findOneAndUpdate(
          { plan_id: planId },
          {
            $set: {
              exam_id: plan.exam_id,
              exam_title: plan.exam_title,
              exam_date: plan.exam_date,
              session: plan.session,
              room: plan.room,
              class_name: plan.class_name,
              section: plan.section,
              invigilators,
              marks: normalized,
              recorded_by_name: req.user!.name || 'School Admin',
            },
            $setOnInsert: { attendance_id: 'examatt_' + crypto.randomUUID() },
          },
          { new: true, upsert: true, runValidators: true, session },
        );
        if (!saved) throw new ExamAttendanceError(500, 'Unable to confirm saved exam attendance.');
        await audit(
          session,
          req,
          existing ? 'Updated exam attendance' : 'Recorded exam attendance',
          saved.attendance_id,
          plan.exam_title + ' · ' + plan.room,
        );
      });
      return res.json({ success: true, record: dto(saved) });
    } catch (error: any) {
      return failure(res, error);
    } finally {
      await session.endSession();
    }
  },
);
