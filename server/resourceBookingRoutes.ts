import express, { type Response } from 'express';
import mongoose, { type ClientSession } from 'mongoose';
import crypto from 'node:crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { ResourceBookingModel, TeacherModel, TimetableModel, UserModel, AuditLogModel } from './models/index.ts';

export const resourceBookingRouter = express.Router();
resourceBookingRouter.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); res.set('Vary', 'Cookie, Authorization'); next(); });
resourceBookingRouter.use(authenticateToken, requireExactRole(['admin', 'super_admin']));

class BookingOperationError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
const clean = (value: unknown, max: number) => String(value ?? '').trim().slice(0, max);
const validDate = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};
const validTime = (value: string) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
const toMinutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
const overlaps = (aStart: number, aEnd: number, bStart: string, bEnd: string) => aStart < toMinutes(bEnd) && toMinutes(bStart) < aEnd;
const schoolClock = () => {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
  return Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, part.value])) as Record<string, string>;
};
const dayForDate = (date: string) => new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Karachi', weekday: 'long' }).format(new Date(date + 'T12:00:00+05:00'));
const makeSlots = (start: number, end: number) => {
  const slots: string[] = [];
  for (let minute = start; minute < end; minute += 15) slots.push(String(minute).padStart(4, '0'));
  return slots;
};
const ready = (res: Response) => {
  if (mongoose.connection.readyState === 1) return true;
  res.status(503).json({ error: 'Resource booking is temporarily unavailable because the database is offline.' });
  return false;
};
async function audit(session: ClientSession, req: AuthenticatedRequest, action: string, bookingId: string, details: string) {
  await AuditLogModel.create([{
    user_id: req.user!.id, user_name: req.user!.name || 'School Admin', user_role: req.user!.role,
    action, target_type: 'ResourceBooking', target_id: bookingId, details, timestamp: new Date().toISOString(),
  }], { session });
}
function failure(res: Response, error: any, fallback: string) {
  if (error instanceof BookingOperationError) return res.status(error.status).json({ error: error.message });
  if (error?.code === 11000 || error?.code === 112 || error?.hasErrorLabel?.('TransientTransactionError')) {
    return res.status(409).json({ error: 'This resource or teacher already has a booking in an overlapping time slot.' });
  }
  return res.status(500).json({ error: fallback });
}

resourceBookingRouter.get('/admin/resource-bookings', async (_req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  try {
    const bookings = await ResourceBookingModel.find({}).sort({ booking_date: 1, start_time: 1 }).limit(1000).lean();
    return res.json({ bookings });
  } catch {
    return res.status(500).json({ error: 'Unable to load resource bookings.' });
  }
});

resourceBookingRouter.post('/admin/resource-bookings', async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  const resource = clean(req.body?.resource, 120);
  const purpose = clean(req.body?.purpose, 120);
  const date = clean(req.body?.booking_date, 10);
  const startTime = clean(req.body?.start_time, 5);
  const endTime = clean(req.body?.end_time, 5);
  const className = clean(req.body?.class_name, 120);
  const requestedTeacherId = clean(req.body?.teacher_id, 100);
  if (!resource || !purpose || !validDate(date) || !validTime(startTime) || !validTime(endTime)) {
    return res.status(400).json({ error: 'Resource, purpose, valid date and start/end times are required.' });
  }
  const start = toMinutes(startTime), end = toMinutes(endTime);
  if (start >= end || start % 15 !== 0 || end % 15 !== 0) {
    return res.status(400).json({ error: 'Choose a positive time range in 15-minute increments.' });
  }
  const clock = schoolClock();
  const today = clock.year + '-' + clock.month + '-' + clock.day;
  const currentTime = clock.hour + ':' + clock.minute;
  if (date < today || (date === today && startTime <= currentTime)) {
    return res.status(400).json({ error: 'Bookings must start in the future in Pakistan local time.' });
  }
  const slots = makeSlots(start, end);
  const resourceKey = resource.toLowerCase();
  const day = dayForDate(date);
  const session = await mongoose.startSession();
  try {
    let createdBooking: any = null;
    await session.withTransaction(async () => {
      let teacher: any = null;
      if (requestedTeacherId) {
        const clauses: Record<string, unknown>[] = [{ record_id: requestedTeacherId }];
        if (/^[a-fA-F0-9]{24}$/.test(requestedTeacherId)) clauses.push({ _id: new mongoose.Types.ObjectId(requestedTeacherId) });
        teacher = await TeacherModel.findOne({ $or: clauses, status: 'Active' }).session(session).lean();
        if (!teacher) throw new BookingOperationError(404, 'Select an active teacher from the current staff list.');
        const teacherAliases = Array.from(new Set([
          String(teacher.record_id || ''), String(teacher._id || ''), String(teacher.user_id || ''),
        ].filter(Boolean)));
        const userAliases: Record<string, unknown>[] = [];
        if (teacher.user_id) {
          userAliases.push({ record_id: String(teacher.user_id) });
          if (/^[a-fA-F0-9]{24}$/.test(String(teacher.user_id))) userAliases.push({ _id: new mongoose.Types.ObjectId(String(teacher.user_id)) });
        }
        if (teacherAliases.length) userAliases.push({ linked_id: { $in: teacherAliases } });
        const activeTeacherAccount = userAliases.length
          ? await UserModel.findOne({ $and: [{ $or: userAliases }, { role: 'teacher' }, { status: 'active' }] }).session(session).select('_id').lean()
          : null;
        if (!activeTeacherAccount) throw new BookingOperationError(404, 'The selected teacher does not have an active school account.');
      }
      const teacherId = teacher ? String(teacher.record_id || teacher._id) : undefined;
      const teacherName = teacher ? String(teacher.name || '') : '';
      const timetable = await TimetableModel.find({ day }).select('room teacher_name start_time end_time').session(session).limit(1000).lean();
      const timetableConflict = timetable.find(entry =>
        ((String(entry.room || '').trim().toLowerCase() === resourceKey) ||
          (teacherName && String(entry.teacher_name || '').trim().toLowerCase() === teacherName.toLowerCase())) &&
        overlaps(start, end, String(entry.start_time || ''), String(entry.end_time || ''))
      );
      if (timetableConflict) {
        throw new BookingOperationError(409, 'This resource or teacher conflicts with the existing timetable.');
      }
      const resourceConflict = await ResourceBookingModel.findOne({
        resource_key: resourceKey, booking_date: date, status: 'Booked', minute_slots: { $in: slots },
      }).session(session).select('_id').lean();
      if (resourceConflict) throw new BookingOperationError(409, 'This resource is already booked for part of the selected time range.');
      if (teacherId) {
        const teacherConflict = await ResourceBookingModel.findOne({
          teacher_key: teacherId.toLowerCase(), booking_date: date, status: 'Booked', minute_slots: { $in: slots },
        }).session(session).select('_id').lean();
        if (teacherConflict) throw new BookingOperationError(409, 'This teacher already has another resource booking at that time.');
      }
      const bookingId = 'booking_' + crypto.randomUUID();
      const rows = await ResourceBookingModel.create([{
        booking_id: bookingId, resource, resource_key: resourceKey, purpose, booking_date: date,
        start_time: startTime, end_time: endTime, minute_slots: slots, class_name: className,
        ...(teacherId ? { teacher_id: teacherId, teacher_key: teacherId.toLowerCase() } : {}),
        teacher_name: teacherName, status: 'Booked',
        created_by_user_id: req.user!.id, created_by_name: req.user!.name || 'School Admin',
      }], { session });
      createdBooking = rows[0];
      await audit(session, req, 'Created resource booking', bookingId, resource + ' · ' + date + ' ' + startTime + '–' + endTime);
    });
    return res.status(201).json({ success: true, booking: createdBooking });
  } catch (error: any) {
    return failure(res, error, 'Unable to create resource booking. No changes were committed.');
  } finally {
    await session.endSession();
  }
});

resourceBookingRouter.patch('/admin/resource-bookings/:id/cancel', async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  const bookingId = clean(req.params.id, 120);
  const session = await mongoose.startSession();
  try {
    let updated: any = null;
    await session.withTransaction(async () => {
      updated = await ResourceBookingModel.findOneAndUpdate(
        { booking_id: bookingId, status: 'Booked' },
        { $set: { status: 'Cancelled' } },
        { new: true, session },
      );
      if (!updated) throw new BookingOperationError(404, 'Active booking not found.');
      await audit(session, req, 'Cancelled resource booking', bookingId, updated.resource + ' · ' + updated.booking_date);
    });
    return res.json({ success: true, booking: updated });
  } catch (error: any) {
    return failure(res, error, 'Unable to cancel resource booking. No changes were committed.');
  } finally {
    await session.endSession();
  }
});
