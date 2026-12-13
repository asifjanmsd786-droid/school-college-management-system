import mongoose from 'mongoose';
import { AnnouncementModel } from '../models/Announcement.ts';
import { AttendanceModel } from '../models/Attendance.ts';
import { AuditLogModel } from '../models/AuditLog.ts';
import { NotificationModel } from '../models/Notification.ts';
import { ParentModel } from '../models/Parent.ts';
import { StudentModel } from '../models/Student.ts';
import { getSchoolClock, isAbsenceSweepDue } from '../attendanceAbsencePolicy.ts';

export interface AttendanceAbsenceSweepResult {
  completed: boolean;
  processedCount: number;
  reason?: 'not_due' | 'database_unavailable' | 'transactions_unsupported' | 'school_closed' | 'parent_not_linked';
}

function isDuplicateKeyError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
}

async function supportsTransactions(): Promise<boolean> {
  try {
    const hello = await mongoose.connection.db?.admin().command({ hello: 1 });
    return Boolean(hello && (typeof hello.setName === 'string' || hello.msg === 'isdbgrid'));
  } catch {
    return false;
  }
}

export async function runAttendanceAbsenceSweep(now = new Date()): Promise<AttendanceAbsenceSweepResult> {
  const clock = getSchoolClock(now);
  if (!isAbsenceSweepDue(now)) {
    return { completed: false, processedCount: 0, reason: 'not_due' };
  }
  if (mongoose.connection.readyState !== 1) {
    return { completed: false, processedCount: 0, reason: 'database_unavailable' };
  }
  if (!(await supportsTransactions())) {
    return { completed: false, processedCount: 0, reason: 'transactions_unsupported' };
  }

  const schoolHoliday = await AnnouncementModel.exists({
    category: 'Holiday',
    date: clock.date,
    published: true,
  });
  if (schoolHoliday) {
    return { completed: true, processedCount: 0, reason: 'school_closed' };
  }

  let processedCount = 0;
  let hadFailure = false;
  let hadPendingParentLink = false;
  const students = StudentModel.find({ academic_status: 'Active' })
    .select('record_id full_name class_name section parent_user_id')
    .lean()
    .cursor({ batchSize: 100 });

  for await (const student of students) {
    if (!student.record_id) continue;
    const session = await mongoose.startSession();
    try {
      let notificationQueued = false;
      await session.withTransaction(async () => {
        notificationQueued = false;
        const existing = await AttendanceModel.findOne({
          student_id: student.record_id,
          date: clock.date,
        }).session(session).select('_id status absence_notified_at').lean();
        if (existing && (existing.status !== 'Absent' || existing.absence_notified_at)) return;

        const parentProfiles = await ParentModel.find({
          $or: [
            { linked_students: student.record_id },
            ...(student.parent_user_id ? [{ record_id: student.parent_user_id }] : []),
          ],
        }).select('user_id').session(session).lean();
        const parentUserIds = Array.from(new Set(
          parentProfiles.map(parent => String(parent.user_id || '')).filter(Boolean)
        ));

        if (parentUserIds.length === 0) {
          hadPendingParentLink = true;
          if (!existing) {
            await AttendanceModel.create([{
              record_id: `att_auto_absent_${student.record_id}_${clock.date}`,
              student_id: student.record_id,
              student_name: student.full_name,
              class_name: student.class_name,
              section: student.section || 'A',
              date: clock.date,
              status: 'Absent',
              remarks: 'Automatic absence cutoff at 09:00 Asia/Karachi; arrival not recorded by cutoff.',
              marked_by: 'Attendance Scheduler',
            }], { session });
            await AuditLogModel.create([{
              user_id: 'system:attendance-scheduler',
              user_name: 'Attendance Scheduler',
              user_role: 'system',
              action: 'AUTOMATIC_ABSENCE_MARKED',
              target_type: 'Attendance',
              target_id: student.record_id,
              details: `Automatically marked ${student.full_name} absent at the 09:00 Asia/Karachi cutoff on ${clock.date}; parent alert is pending a linked parent account.`,
              timestamp: now.toISOString(),
            }], { session });
          }
          return;
        }

        if (existing) {
          const notificationClaim = await AttendanceModel.findOneAndUpdate(
            {
              student_id: student.record_id,
              date: clock.date,
              status: 'Absent',
              $or: [
                { absence_notified_at: { $exists: false } },
                { absence_notified_at: null },
              ],
            },
            { $set: { absence_notified_at: now } },
            { returnDocument: 'after', session },
          ).lean();
          if (!notificationClaim) return;
        } else {
          await AttendanceModel.create([{
            record_id: `att_auto_absent_${student.record_id}_${clock.date}`,
            student_id: student.record_id,
            student_name: student.full_name,
            class_name: student.class_name,
            section: student.section || 'A',
            date: clock.date,
            status: 'Absent',
            remarks: 'Automatic absence cutoff at 09:00 Asia/Karachi; arrival not recorded by cutoff.',
            marked_by: 'Attendance Scheduler',
            absence_notified_at: now,
          }], { session });
        }
        notificationQueued = true;

        await NotificationModel.create(parentUserIds.map(userId => ({
          user_id: userId,
          role: 'parent',
          title: 'Student not marked present by 9:00 AM',
          message: `${student.full_name} has not been marked present at Shawan School & College by 9:00 AM today (${clock.date}). Please contact the school to confirm.`,
          read: false,
          link: '/parent/attendance',
        })), { session });

        await AuditLogModel.create([{
          user_id: 'system:attendance-scheduler',
          user_name: 'Attendance Scheduler',
          user_role: 'system',
          action: existing ? 'ABSENCE_PARENT_ALERT_ISSUED' : 'AUTOMATIC_ABSENCE_MARKED',
          target_type: 'Attendance',
          target_id: student.record_id,
          details: existing
            ? `Issued the 09:00 Asia/Karachi parent absence alert for ${student.full_name} on ${clock.date}.`
            : `Automatically marked ${student.full_name} absent at the 09:00 Asia/Karachi cutoff on ${clock.date}.`,
          timestamp: now.toISOString(),
        }], { session });

      });
      if (notificationQueued) processedCount += 1;
    } catch (error: unknown) {
      if (!isDuplicateKeyError(error)) {
        hadFailure = true;
        console.warn('[Attendance Scheduler] One student absence could not be processed; it will be retried.');
      }
    } finally {
      await session.endSession();
    }
  }

  return {
    completed: !hadFailure && !hadPendingParentLink,
    processedCount,
    ...(hadPendingParentLink ? { reason: 'parent_not_linked' as const } : {}),
  };
}

export function startAttendanceAbsenceScheduler(): () => void {
  console.info('[Attendance Scheduler] Started; daily cutoff is 09:00 Asia/Karachi, excluding Sundays and published holidays.');
  let running = false;
  let lastCompletedDate = '';
  const run = async () => {
    const now = new Date();
    const clock = getSchoolClock(now);
    if (running || lastCompletedDate === clock.date || !isAbsenceSweepDue(now)) return;
    running = true;
    try {
      const result = await runAttendanceAbsenceSweep(now);
      if (result.completed) {
        lastCompletedDate = clock.date;
        if (result.processedCount > 0) {
          console.info(`[Attendance Scheduler] Processed ${result.processedCount} absence notification(s) for ${clock.date}.`);
        } else if (result.reason === 'school_closed') {
          console.info(`[Attendance Scheduler] Skipped ${clock.date}; a published Holiday announcement is active.`);
        }
      }
    } catch {
      console.warn('[Attendance Scheduler] Daily absence sweep failed and will retry.');
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => { void run(); }, 60_000);
  timer.unref();
  void run();
  return () => clearInterval(timer);
}
