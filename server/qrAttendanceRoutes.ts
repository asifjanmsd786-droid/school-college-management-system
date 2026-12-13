import express, { type Response } from 'express';
import mongoose, { type ClientSession } from 'mongoose';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { authenticateToken, getJwtSecret, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { createCardAttendanceQr, verifyCardAttendanceQr } from './cardAttendanceQr.ts';
import { getArrivalAttendanceStatus } from './attendanceAbsencePolicy.ts';
import { getTeacherAssignmentScopes, isTeacherAssignedToClassSection } from './teacherHomeworkAccess.ts';
import { AuditLogModel } from './models/AuditLog.ts';
import { AttendanceModel } from './models/Attendance.ts';
import { NotificationModel } from './models/Notification.ts';
import { ParentModel } from './models/Parent.ts';
import { QrAttendanceTokenModel } from './models/QrAttendanceToken.ts';
import { StudentModel } from './models/Student.ts';
import { TeacherModel } from './models/Teacher.ts';
import { UserModel } from './models/User.ts';

export const qrAttendanceRouter = express.Router();
qrAttendanceRouter.use((_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});

type JsonBody = Record<string, unknown>;

class QrAttendanceOperationError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'QrAttendanceOperationError';
  }
}

function bodyOf(req: AuthenticatedRequest): JsonBody {
  return req.body && typeof req.body === 'object' ? req.body as JsonBody : {};
}

function clean(value: unknown, maxLength = 120): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

function schoolToday(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Karachi',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const values = new Map(parts.map(part => [part.type, part.value]));
  return `${values.get('year')}-${values.get('month')}-${values.get('day')}`;
}

function codeOf(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  return typeof error.code === 'number' ? error.code : undefined;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : '';
}

function respondWithFailure(res: Response, error: unknown, fallback: string) {
  if (error instanceof QrAttendanceOperationError) return res.status(error.status).json({ error: error.message });
  if (codeOf(error) === 11000) {
    return res.status(409).json({ error: 'Attendance already exists or this QR token has already been issued or used.' });
  }
  if (/Transaction numbers are only allowed|replica set|mongos/i.test(messageOf(error))) {
    return res.status(503).json({ error: 'QR attendance requires MongoDB replica-set or sharded-cluster transaction support.' });
  }
  return res.status(500).json({ error: fallback });
}

async function supportsTransactions(): Promise<boolean> {
  try {
    const hello = await mongoose.connection.db?.admin().command({ hello: 1 });
    return Boolean(hello && (typeof hello.setName === 'string' || hello.msg === 'isdbgrid'));
  } catch {
    return false;
  }
}

async function writeAudit(
  session: ClientSession,
  req: AuthenticatedRequest,
  action: string,
  studentId: string,
  details: string
): Promise<void> {
  await AuditLogModel.create([{
    user_id: req.user?.id || 'unknown',
    user_name: req.user?.name || 'Teacher',
    user_role: req.user?.role || 'teacher',
    action,
    target_type: 'Attendance',
    target_id: studentId,
    details,
    timestamp: new Date().toISOString(),
  }], { session });
}


qrAttendanceRouter.get(
  '/admin/students/:id/attendance-card-qr',
  authenticateToken,
  requireExactRole(['super_admin', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (mongoose.connection.readyState !== 1) {
      return res.status(503).json({ error: 'Attendance service is unavailable.' });
    }
    const studentId = clean(req.params.id, 80);
    if (!/^[A-Za-z0-9_-]{2,80}$/.test(studentId)) {
      return res.status(400).json({ error: 'A valid student record ID is required.' });
    }
    try {
      const student = await StudentModel.findOne({
        record_id: studentId,
        academic_status: 'Active',
      }).select('record_id card_qr_revision').lean();
      if (!student?.record_id) return res.status(404).json({ error: 'Active student record not found.' });
      const revision = Number(student.card_qr_revision || 0);
      return res.json({
        qr_value: createCardAttendanceQr(student.record_id, revision, getJwtSecret()),
        revision,
      });
    } catch {
      return res.status(500).json({ error: 'Unable to issue the student ID card QR.' });
    }
  }
);

qrAttendanceRouter.post(
  '/admin/students/:id/attendance-card-qr/regenerate',
  authenticateToken,
  requireExactRole(['super_admin', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (mongoose.connection.readyState !== 1) {
      return res.status(503).json({ error: 'Attendance service is unavailable. No card QR was changed.' });
    }
    if (!(await supportsTransactions())) {
      return res.status(503).json({ error: 'Card QR regeneration requires MongoDB transaction support.' });
    }
    const studentId = clean(req.params.id, 80);
    if (!/^[A-Za-z0-9_-]{2,80}$/.test(studentId)) {
      return res.status(400).json({ error: 'A valid student record ID is required.' });
    }
    const session = await mongoose.startSession();
    try {
      let qrValue = '';
      let revision = 0;
      await session.withTransaction(async () => {
        const currentStudent = await StudentModel.findOne({
          record_id: studentId,
          academic_status: 'Active',
        }).session(session).lean();
        if (!currentStudent?.record_id) {
          throw new QrAttendanceOperationError(404, 'Active student record not found.');
        }
        const currentRevision = Number(currentStudent.card_qr_revision || 0);
        const updatedStudent = await StudentModel.findOneAndUpdate(
          {
            record_id: studentId,
            academic_status: 'Active',
            $or: [
              { card_qr_revision: currentRevision },
              { card_qr_revision: { $exists: false } },
            ],
          },
          { $inc: { card_qr_revision: 1 } },
          { returnDocument: 'after', session },
        ).lean();
        if (!updatedStudent) {
          throw new QrAttendanceOperationError(409, 'The student card QR changed concurrently. Please retry.');
        }
        revision = Number(updatedStudent.card_qr_revision || currentRevision + 1);
        qrValue = createCardAttendanceQr(studentId, revision, getJwtSecret());
        await writeAudit(
          session,
          req,
          'STUDENT_ATTENDANCE_CARD_QR_REISSUED',
          studentId,
          `Regenerated the attendance QR for student ${studentId}; previous printed cards are now invalid.`,
        );
      });
      return res.json({ qr_value: qrValue, revision, message: 'Student attendance QR regenerated. Previous card QR is revoked.' });
    } catch (error: unknown) {
      return respondWithFailure(res, error, 'Unable to regenerate the student ID card QR. No changes were committed.');
    } finally {
      await session.endSession();
    }
  }
);

qrAttendanceRouter.post(
  '/student/attendance/qr-token',
  authenticateToken,
  requireExactRole(['student']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (mongoose.connection.readyState !== 1) {
      return res.status(503).json({ error: 'Attendance service is unavailable. No QR token was created.' });
    }
    if (!(await supportsTransactions())) {
      return res.status(503).json({ error: 'Live QR attendance requires MongoDB replica-set or sharded-cluster transaction support.' });
    }

    const session = await mongoose.startSession();
    try {
      let qrValue = '';
      let expiresAtIso = '';
      await session.withTransaction(async () => {
        const userIdFilters: Record<string, unknown>[] = [{ record_id: req.user!.id }];
        if (mongoose.Types.ObjectId.isValid(req.user!.id) && /^[a-fA-F0-9]{24}$/.test(req.user!.id)) {
          userIdFilters.push({ _id: new mongoose.Types.ObjectId(req.user!.id) });
        }
        const liveUser = await UserModel.findOne({ $or: userIdFilters }).select('record_id').session(session).lean();
        const userIds = Array.from(new Set([
          req.user!.id,
          String(liveUser?.record_id || ''),
          liveUser?._id ? liveUser._id.toString() : '',
        ].filter(Boolean)));
        const studentIdentity: Record<string, unknown>[] = [{ user_id: { $in: userIds } }];
        if (req.user?.linked_id) studentIdentity.push({ record_id: req.user.linked_id });
        const student = await StudentModel.findOne({ $or: studentIdentity }).session(session).lean();
        if (!student || !student.record_id || student.academic_status !== 'Active') {
          throw new QrAttendanceOperationError(404, 'Your active student profile is not linked to this account.');
        }

        const revision = Number(student.qr_token_revision || 0);
        const claimedStudent = await StudentModel.findOneAndUpdate(
          { record_id: student.record_id, $or: [{ qr_token_revision: revision }, { qr_token_revision: { $exists: false } }] },
          { $inc: { qr_token_revision: 1 } },
          { returnDocument: 'after', session },
        ).lean();
        if (!claimedStudent) {
          throw new QrAttendanceOperationError(409, 'A QR token is being refreshed. Please try again.');
        }

        const unusedTokens = await QrAttendanceTokenModel.find({
          student_id: student.record_id,
          is_used: false,
          expires_at: { $gt: new Date() },
        }).session(session).limit(2).lean();
        if (unusedTokens.length > 1) {
          throw new QrAttendanceOperationError(409, 'Multiple active QR tokens need administrator review before a new token can be issued.');
        }
        if (unusedTokens.length === 1) {
          await QrAttendanceTokenModel.findOneAndUpdate(
            { _id: unusedTokens[0]._id, is_used: false },
            { $set: { is_used: true, used_at: new Date() } },
            { session },
          );
        }

        const rawToken = randomBytes(32).toString('base64url');
        const tokenHash = createHash('sha256').update(rawToken).digest('hex');
        const expiresAt = new Date(Date.now() + 90_000);
        expiresAtIso = expiresAt.toISOString();
        await QrAttendanceTokenModel.create([{
          token_hash: tokenHash,
          student_id: student.record_id,
          issued_by_user_id: req.user!.id,
          expires_at: expiresAt,
          is_used: false,
        }], { session });
        await writeAudit(
          session, req, 'LIVE_ATTENDANCE_QR_ISSUED', student.record_id,
          `Issued a short-lived attendance QR for ${student.full_name}.`
        );
        qrValue = `SHW-ATTENDANCE:${rawToken}`;
      });

      return res.status(201).json({
        qr_value: qrValue,
        expires_at: expiresAtIso,
        expires_in_seconds: 90,
      });
    } catch (error: unknown) {
      return respondWithFailure(res, error, 'Unable to generate a live attendance QR. No changes were committed.');
    } finally {
      await session.endSession();
    }
  }
);

qrAttendanceRouter.post(
  '/teacher/attendance/qr-checkin',
  authenticateToken,
  requireExactRole(['teacher']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (mongoose.connection.readyState !== 1) {
      return res.status(503).json({ error: 'Attendance service is unavailable. No attendance was recorded.' });
    }
    if (!(await supportsTransactions())) {
      return res.status(503).json({ error: 'Atomic QR attendance requires MongoDB replica-set or sharded-cluster transaction support.' });
    }

    const body = bodyOf(req);
    const rawValue = clean(body.qr_value, 160);
    const date = clean(body.date, 10);
    const isCardQr = rawValue.startsWith('SHW-IDCARD:');
    const cardPayload = isCardQr ? verifyCardAttendanceQr(rawValue, getJwtSecret()) : null;
    if ((isCardQr && !cardPayload) || (!isCardQr && !/^SHW-ATTENDANCE:[A-Za-z0-9_-]{43}$/.test(rawValue))) {
      return res.status(400).json({ error: 'A valid student attendance QR is required.' });
    }
    if (date !== schoolToday()) {
      return res.status(400).json({ error: 'QR check-in can only mark attendance for the current school date.' });
    }

    const teacherUserFilters: Record<string, unknown>[] = [{ record_id: req.user!.id }];
    if (mongoose.Types.ObjectId.isValid(req.user!.id) && /^[a-fA-F0-9]{24}$/.test(req.user!.id)) {
      teacherUserFilters.push({ _id: new mongoose.Types.ObjectId(req.user!.id) });
    }
    const liveTeacherUser = await UserModel.findOne({ $or: teacherUserFilters }).select('record_id').lean();
    const teacherUserIds = Array.from(new Set([
      req.user!.id,
      String(liveTeacherUser?.record_id || ''),
      liveTeacherUser?._id ? liveTeacherUser._id.toString() : '',
    ].filter(Boolean)));
    const teacherIdentity: Record<string, unknown>[] = [{ user_id: { $in: teacherUserIds } }];
    if (req.user?.linked_id) teacherIdentity.push({ record_id: req.user.linked_id });
    const teacher = await TeacherModel.findOne({
      $or: teacherIdentity,
      status: 'Active',
    }).lean();
    if (!teacher) return res.status(404).json({ error: 'Active teacher profile is not linked to this account.' });

    const teacherIds = Array.from(new Set([teacher.record_id || '', teacher.user_id || '', req.user!.id].filter(Boolean)));
    const assignmentScopes = await getTeacherAssignmentScopes(teacherIds);
    const rawToken = isCardQr ? '' : rawValue.slice('SHW-ATTENDANCE:'.length);
    const tokenHash = isCardQr ? '' : createHash('sha256').update(rawToken).digest('hex');
    const session = await mongoose.startSession();

    try {
      let responseRecord: Record<string, unknown> | null = null;
      let attendanceStatus: 'Present' | 'Late' = 'Present';
      await session.withTransaction(async () => {
        let studentId = '';
        if (cardPayload) {
          const cardStudent = await StudentModel.findOne({
            record_id: cardPayload.studentId,
            academic_status: 'Active',
          }).select('record_id card_qr_revision').session(session).lean();
          if (!cardStudent?.record_id || Number(cardStudent.card_qr_revision || 0) !== cardPayload.revision) {
            throw new QrAttendanceOperationError(409, 'This student ID card QR has been revoked or is no longer valid. Contact the school office.');
          }
          studentId = cardPayload.studentId;
        } else {
          const token = await QrAttendanceTokenModel.findOne({
            token_hash: tokenHash,
            is_used: false,
            expires_at: { $gt: new Date() },
          }).session(session).lean();
          if (!token) throw new QrAttendanceOperationError(409, 'This QR has expired or has already been used. Ask the student to refresh it.');
          studentId = token.student_id;
        }

        const student = await StudentModel.findOne({
          record_id: studentId,
          academic_status: 'Active',
        }).session(session).lean();
        if (!student || !student.record_id) throw new QrAttendanceOperationError(404, 'Active student record not found for this QR.');
        if (!isTeacherAssignedToClassSection(
          teacher.classes || [],
          assignmentScopes,
          student.class_name,
          student.section || 'A',
        )) {
          throw new QrAttendanceOperationError(403, 'You are not assigned to this student class and section.');
        }

        const existing = await AttendanceModel.findOne({
          student_id: student.record_id,
          date,
        }).session(session).select('_id status').lean();
        if (existing && existing.status !== 'Absent') {
          throw new QrAttendanceOperationError(409, 'Attendance is already recorded for this student today.');
        }

        if (!cardPayload) {
          const consumed = await QrAttendanceTokenModel.findOneAndUpdate(
            {
              token_hash: tokenHash,
              student_id: student.record_id,
              is_used: false,
              expires_at: { $gt: new Date() },
            },
            { $set: { is_used: true, used_at: new Date(), used_by_teacher_user_id: req.user!.id } },
            { returnDocument: 'after', session },
          ).lean();
          if (!consumed) throw new QrAttendanceOperationError(409, 'This QR has already been used or has expired.');
        }

        const checkInAt = new Date();
        const arrivalStatus = getArrivalAttendanceStatus(checkInAt);
        attendanceStatus = arrivalStatus;
        const attendanceRemarks = existing?.status === 'Absent'
          ? (arrivalStatus === 'Late'
            ? 'Student arrived after the 09:00 Asia/Karachi absence cutoff; attendance updated to Late.'
            : 'Earlier absence mark corrected after student arrived before the 09:00 cutoff.')
          : (cardPayload ? 'Student ID card QR check-in' : 'One-time live QR check-in');
        const record = existing?.status === 'Absent'
          ? await AttendanceModel.findOneAndUpdate(
              { student_id: student.record_id, date, status: 'Absent' },
              {
                $set: {
                  status: arrivalStatus,
                  remarks: attendanceRemarks,
                  marked_by: teacher.name,
                  check_in_at: checkInAt,
                  check_in_method: 'qr',
                },
              },
              { returnDocument: 'after', session },
            ).lean()
          : (await AttendanceModel.create([{
              record_id: `att_qr_${randomUUID()}`,
              student_id: student.record_id,
              student_name: student.full_name,
              class_name: student.class_name,
              section: student.section || 'A',
              date,
              status: arrivalStatus,
              remarks: attendanceRemarks,
              marked_by: teacher.name,
              check_in_at: checkInAt,
              check_in_method: 'qr',
            }], { session }))[0];
        if (!record) throw new QrAttendanceOperationError(409, 'Attendance changed while this QR was being checked in. Please scan again.');
        responseRecord = {
          id: record.record_id || String(record._id),
          student_id: record.student_id,
          student_name: record.student_name,
          class_name: record.class_name,
          section: record.section,
          date: record.date,
          status: record.status,
          marked_by: record.marked_by || '',
          check_in_at: record.check_in_at instanceof Date ? record.check_in_at.toISOString() : String(record.check_in_at || checkInAt.toISOString()),
          check_in_method: 'qr',
        };

        const parentProfiles = await ParentModel.find({
          $or: [
            { linked_students: student.record_id },
            ...(student.parent_user_id ? [{ record_id: student.parent_user_id }] : []),
          ],
        })
          .select('user_id')
          .session(session)
          .lean();
        const parentUserIds = Array.from(new Set(
          parentProfiles.map(parent => String(parent.user_id || '')).filter(Boolean)
        ));
        if (parentUserIds.length > 0) {
          await NotificationModel.create(parentUserIds.map(userId => ({
            user_id: userId,
            role: 'parent',
            title: arrivalStatus === 'Late' ? 'Student arrived late' : 'Student arrived at school',
            message: `${student.full_name} arrived in ${student.class_name} / ${student.section || 'A'} at ${new Intl.DateTimeFormat('en-PK', { timeZone: 'Asia/Karachi', hour: '2-digit', minute: '2-digit', hour12: true }).format(checkInAt)}. Attendance status: ${arrivalStatus}.`,
            read: false,
            link: '/parent/attendance',
          })), { session });
        }

        await writeAudit(
          session, req, cardPayload ? 'STUDENT_CARD_QR_ATTENDANCE_CHECKIN' : 'LIVE_QR_ATTENDANCE_CHECKIN', student.record_id,
          `Marked ${student.full_name} ${arrivalStatus.toLowerCase()} in ${student.class_name} / ${student.section} on ${date} using ${cardPayload ? 'student ID card QR' : 'live student QR'}.`
        );
      });

      return res.status(201).json({
        success: true,
        message: isCardQr ? `Student ID card scanned. Attendance marked ${attendanceStatus.toLowerCase()}.` : `Attendance marked ${attendanceStatus.toLowerCase()}.`,
        record: responseRecord,
      });
    } catch (error: unknown) {
      return respondWithFailure(res, error, 'Unable to process QR attendance. No changes were committed.');
    } finally {
      await session.endSession();
    }
  }
);
