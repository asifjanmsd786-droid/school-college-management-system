import express, { type Response } from 'express';
import mongoose, { type ClientSession } from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { UserModel, StudentModel, AttendanceModel, AttendanceCorrectionRequestModel, AuditLogModel } from './models/index.ts';

export const attendanceCorrectionRouter = express.Router();
attendanceCorrectionRouter.use((_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  res.set('Vary','Cookie, Authorization');
  next();
});
const clean = (value: unknown, max: number) => String(value ?? '').trim().slice(0, max);
const statuses = ['Present', 'Absent', 'Late', 'Leave'] as const;
const validDate = (value: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(Date.parse(value + 'T00:00:00Z')) &&
  new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;

// Attendance dates follow the school's Pakistan Standard Time calendar, not the
// server's UTC date (which can still be yesterday during the local early morning).
const schoolToday = () => {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Karachi',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return values.year + '-' + values.month + '-' + values.day;
};

class CorrectionRouteError extends Error {
  constructor(public statusCode: number, message: string) {
    super(message);
  }
}

const ready = (res: Response) => {
  if (mongoose.connection.readyState === 1) return true;
  res.status(503).json({ error: 'Attendance correction service is temporarily unavailable.' });
  return false;
};

let transactionSupportCache: boolean | null = null;

async function ensureTransactionSupport(res: Response): Promise<boolean> {
  if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) {
    res.status(503).json({ error: 'Attendance correction service is temporarily unavailable.' });
    return false;
  }
  if (transactionSupportCache === null) {
    try {
      const hello = await mongoose.connection.db.admin().command({ hello: 1 });
      transactionSupportCache = Boolean(hello?.setName || hello?.msg === 'isdbgrid');
    } catch {
      transactionSupportCache = false;
    }
  }
  if (!transactionSupportCache) {
    res.status(503).json({
      error: 'Attendance correction requires MongoDB replica-set or sharded-cluster transaction support.',
    });
    return false;
  }
  return true;
}

let transactionCollectionsReady: Promise<void> | null = null;

async function prepareTransactionCollections() {
  // This helper is restricted to the isolated localhost integration-test database.
  // Never perform collection/index DDL from an authenticated API request in a
  // deployed environment; production rollout is an explicit operator migration.
  const isIsolatedTestDatabase =
    ['127.0.0.1', 'localhost'].includes(String(mongoose.connection.host || '')) &&
    /^school_mgmt_it_attendance_corrections_\d+$/.test(String(mongoose.connection.name || ''));
  if (!isIsolatedTestDatabase) return;

  if (!transactionCollectionsReady) {
    transactionCollectionsReady = (async () => {
      const db = mongoose.connection.db;
      if (!db) throw new Error('MongoDB database connection is not ready.');
      const collectionNames = [
        AttendanceCorrectionRequestModel.collection.collectionName,
        AttendanceModel.collection.collectionName,
        AuditLogModel.collection.collectionName,
      ];
      for (const name of collectionNames) {
        try {
          await db.createCollection(name);
        } catch (error: any) {
          if (error?.code !== 48 && error?.codeName !== 'NamespaceExists') throw error;
        }
      }
      await db.collection(AttendanceCorrectionRequestModel.collection.collectionName).createIndex(
        { student_id: 1, date: 1 },
        {
          unique: true,
          partialFilterExpression: { status: 'Pending' },
          name: 'student_id_1_date_1_pending_unique',
        },
      );
    })();
  }
  try {
    await transactionCollectionsReady;
  } catch (error) {
    transactionCollectionsReady = null;
    throw error;
  }
}

async function audit(
  req: AuthenticatedRequest,
  action: string,
  id: string,
  details: string,
  session: ClientSession,
  actor?: any,
) {
  const entry = new AuditLogModel({
    user_id: String(actor?.record_id || actor?._id || req.user?.id || 'unknown'),
    user_name: actor?.name || req.user?.name || 'User',
    user_role: req.user?.role || 'unknown',
    action,
    target_type: 'AttendanceCorrectionRequest',
    target_id: id,
    details,
    timestamp: new Date().toISOString(),
  });
  await entry.save({ session });
}
async function findLiveActor(userId:string,roles:string[],session?:ClientSession){
 const identity:Record<string,unknown>[]=[{record_id:userId}];
 if(mongoose.Types.ObjectId.isValid(userId)&&/^[a-fA-F0-9]{24}$/.test(userId))identity.push({_id:new mongoose.Types.ObjectId(userId)});
 let query=UserModel.findOne({$and:[{$or:identity},{role:{$in:roles}},{status:'active'}]});
 if(session)query=query.session(session);
 return query.lean();
}

async function getLiveParentOwnershipFilters(userId: string, session?: ClientSession) {
  const parentClauses: Record<string, unknown>[] = [{ record_id: userId }];
  if (mongoose.Types.ObjectId.isValid(userId)) {
    parentClauses.push({ _id: new mongoose.Types.ObjectId(userId) });
  }
  let parentQuery = UserModel.findOne({
    $and: [{ $or: parentClauses }, { role: 'parent' }, { status: 'active' }],
  }).select('record_id linked_id linked_student_ids');
  if (session) parentQuery = parentQuery.session(session);
  const parent = await parentQuery.lean();
  if (!parent) return null;

  // An active parent with no linked children is valid and should receive an
  // empty history response. null is reserved for a missing/non-parent account.
  // Require both live sides of the relationship. The User document is updated
  // first during unlink, so stale JWT claims cannot preserve access while the
  // Student.parent_user_id cleanup is completing.
  const parentIds = Array.from(new Set([
    userId,
    String(parent.record_id || ''),
    String(parent._id || ''),
  ].filter(Boolean)));
  const linkedStudentIds = Array.from(new Set([
    ...(Array.isArray(parent.linked_student_ids) ? parent.linked_student_ids.map(String) : []),
    String(parent.linked_id || ''),
  ].map(value => value.trim()).filter(Boolean)));
  if (!linkedStudentIds.length) return [];

  const studentIdentity: Record<string, unknown>[] = [{ record_id: { $in: linkedStudentIds } }, { admission_no: { $in: linkedStudentIds } }];
  const objectIds = linkedStudentIds
    .filter(id => mongoose.Types.ObjectId.isValid(id))
    .map(id => new mongoose.Types.ObjectId(id));
  if (objectIds.length) studentIdentity.push({ _id: { $in: objectIds } });

  return [{
    $and: [
      { parent_user_id: { $in: parentIds } },
      { $or: studentIdentity },
    ],
  }];
}

async function findOwnedStudent(
  req: AuthenticatedRequest,
  studentId?: string,
  session?: ClientSession,
) {
  const identity: Record<string, unknown>[] = [];
  if (studentId) {
    identity.push({ record_id: studentId }, { admission_no: studentId });
    if (mongoose.Types.ObjectId.isValid(studentId) && /^[a-fA-F0-9]{24}$/.test(studentId)) {
      identity.push({ _id: new mongoose.Types.ObjectId(studentId) });
    }
  }
  if (req.user!.role === 'parent') {
    const filters = await getLiveParentOwnershipFilters(req.user!.id, session);
    if (!filters || !filters.length || !studentId) return null;
    let query = StudentModel.findOne({ $and: [{ $or: filters }, { $or: identity }] })
      .select('record_id full_name class_name section admission_no academic_status');
    if (session) query = query.session(session);
    return query.lean();
  }

  const userIdentity: Record<string, unknown>[] = [{ record_id: req.user!.id }];
  if (mongoose.Types.ObjectId.isValid(req.user!.id) && /^[a-fA-F0-9]{24}$/.test(req.user!.id)) {
    userIdentity.push({ _id: new mongoose.Types.ObjectId(req.user!.id) });
  }
  let userQuery = UserModel.findOne({
    $and: [{ $or: userIdentity }, { role: 'student' }, { status: 'active' }],
  }).select('record_id linked_id');
  if (session) userQuery = userQuery.session(session);
  const liveUser = await userQuery.lean();
  if (!liveUser) return null;
  const userIds = Array.from(new Set([
    req.user!.id,
    String(liveUser.record_id || ''),
    String((liveUser as any)._id || ''),
  ].filter(Boolean)));

  let ownQuery = StudentModel.findOne({ user_id: { $in: userIds } })
    .select('record_id full_name class_name section admission_no academic_status user_id');
  if (session) ownQuery = ownQuery.session(session);
  let student = await ownQuery.lean();

  // Use the live account's current link only for legacy profiles without user_id.
  // A stale JWT linked_id must never widen student ownership.
  if (!student) {
    const liveLinkedId = String(liveUser.linked_id || '').trim();
    if (!liveLinkedId) return null;
    const linkedIdentity: Record<string, unknown>[] = [{ record_id: liveLinkedId }, { admission_no: liveLinkedId }];
    if (mongoose.Types.ObjectId.isValid(liveLinkedId) && /^[a-fA-F0-9]{24}$/.test(liveLinkedId)) {
      linkedIdentity.push({ _id: new mongoose.Types.ObjectId(liveLinkedId) });
    }
    let linkedQuery = StudentModel.findOne({
      $and: [
        { $or: linkedIdentity },
        { $or: [{ user_id: { $exists: false } }, { user_id: null }, { user_id: { $in: userIds } }] },
      ],
    }).select('record_id full_name class_name section admission_no academic_status user_id');
    if (session) linkedQuery = linkedQuery.session(session);
    student = await linkedQuery.lean();
  }
  if (!student) return null;
  if (studentId) {
    const ownedIds = [student.record_id, (student as any)._id, student.admission_no].filter(Boolean).map(String);
    if (!ownedIds.includes(studentId)) return null;
  }
  return student;
}
attendanceCorrectionRouter.get(
  '/student/attendance-corrections',
  authenticateToken,
  requireExactRole(['student', 'parent']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ready(res)) return;
    try {
      let ids: string[] = [];
      if (req.user!.role === 'parent') {
        const ownershipFilters = await getLiveParentOwnershipFilters(req.user!.id);
        if (ownershipFilters === null) return res.status(403).json({ error: 'An active parent account is required.' });
        if (ownershipFilters.length) {
          const children = await StudentModel.find({ $and: [{ $or: ownershipFilters }, { academic_status: 'Active' }] }).select('record_id').lean();
          ids = children.map(student => String(student.record_id || student._id));
        }
      } else {
        const own = await findOwnedStudent(req);
        if (!own || own.academic_status !== 'Active') return res.status(403).json({ error: 'An active linked student profile is required.' });
        ids = [String(own.record_id || own._id)];
      }
      const historyFilter: Record<string, unknown> = { student_id: { $in: ids } };
      // Parents can review the full correction history for currently linked children,
      // including requests submitted by the student. Students see only their own submissions.
      if (req.user!.role === 'student') historyFilter.requested_by_user_id = req.user!.id;
      const requestedPage=Number(req.query.page??1),requestedPageSize=Number(req.query.page_size??20);
      if(!Number.isSafeInteger(requestedPage)||requestedPage<1||!Number.isSafeInteger(requestedPageSize)||requestedPageSize<1||requestedPageSize>100)return res.status(400).json({error:'Page must be positive and page_size must be between 1 and 100.'});
      const page=requestedPage,pageSize=requestedPageSize;
      const[rows,total]=await Promise.all([
        AttendanceCorrectionRequestModel.find(historyFilter).sort({created_at:-1,_id:-1}).skip((page-1)*pageSize).limit(pageSize).lean(),
        AttendanceCorrectionRequestModel.countDocuments(historyFilter),
      ]);
      return res.json({requests:rows,pagination:{page,page_size:pageSize,total,total_pages:Math.ceil(total/pageSize)}});
    } catch {
      return res.status(500).json({ error: 'Unable to load attendance correction requests.' });
    }
  },
);

attendanceCorrectionRouter.post(
  '/student/attendance-corrections',
  authenticateToken,
  requireExactRole(['student', 'parent']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ready(res)) return;
    const studentId = clean(req.body?.student_id, 100);
    const date = clean(req.body?.date, 10);
    const requested = clean(req.body?.requested_status, 20);
    const reason = clean(req.body?.reason, 1200);
    if (
      !studentId ||
      !validDate(date) ||
      date > schoolToday() ||
      !statuses.includes(requested as typeof statuses[number]) ||
      reason.length < 10
    ) {
      return res.status(400).json({
        error: 'Choose a linked student, past or current date, valid attendance status and reason of at least 10 characters.',
      });
    }
    const daysOld = Math.floor((Date.parse(schoolToday() + 'T00:00:00Z') - Date.parse(date + 'T00:00:00Z')) / 86400000);
    if (daysOld > 14) {
      return res.status(400).json({ error: 'Attendance corrections can only be requested within 14 days of the attendance date.' });
    }

    if (!(await ensureTransactionSupport(res))) return;
    const session = await mongoose.startSession();
    try {
      await prepareTransactionCollections();
      let created: any = null;
      await session.withTransaction(async () => {
        const student = await findOwnedStudent(req, studentId, session);
        if (!student || student.academic_status !== 'Active') {
          throw new CorrectionRouteError(403, 'You may only request corrections for your own profile or a verified linked child.');
        }
        const canonicalId = String(student.record_id || student._id);
        const studentIdAliases = Array.from(new Set([
          canonicalId,
          String(student._id || ''),
          String(student.admission_no || ''),
        ].map(value => value.trim()).filter(Boolean)));
        const existingMatches = await AttendanceModel.find({
          student_id: { $in: studentIdAliases },
          date,
        }).limit(2).session(session).lean();
        if (existingMatches.length > 1) {
          throw new CorrectionRouteError(409, 'Multiple attendance records match this student and date. Ask an administrator to reconcile the records before requesting a correction.');
        }
        const existing = existingMatches[0] || null;
        const currentStatus = String(existing?.status || 'Missing');
        if (currentStatus === requested) {
          throw new CorrectionRouteError(409, 'The attendance record already has the requested status.');
        }
        const pending = await AttendanceCorrectionRequestModel.findOne({
          student_id: canonicalId,
          date,
          status: 'Pending',
        }).session(session).lean();
        if (pending) {
          throw new CorrectionRouteError(409, 'A pending correction request already exists for this student and date.');
        }

        created = new AttendanceCorrectionRequestModel({
          request_id: 'attcorr_' + crypto.randomUUID(),
          student_id: canonicalId,
          student_name: String(student.full_name || ''),
          class_name: String(student.class_name || ''),
          section: String(student.section || ''),
          date,
          current_status: currentStatus,
          requested_status: requested,
          reason,
          requested_by_user_id: req.user!.id,
          requested_by_name: req.user!.name || 'Student/Parent',
          requested_by_role: req.user!.role as 'student' | 'parent',
          status: 'Pending',
        });
        await created.save({ session });
        await audit(req, 'Submitted attendance correction request', created.request_id, date + ' · ' + currentStatus + ' → ' + requested, session);
      });
      return res.status(201).json({ success: true, request: created });
    } catch (error: any) {
      if (error instanceof CorrectionRouteError) return res.status(error.statusCode).json({ error: error.message });
      if (error?.code === 11000) {
        return res.status(409).json({ error: 'A pending correction request already exists for this student and date.' });
      }
      return res.status(500).json({ error: 'Unable to submit attendance correction request.' });
    } finally {
      await session.endSession();
    }
  },
);

attendanceCorrectionRouter.patch(
  '/student/attendance-corrections/:id/cancel',
  authenticateToken,
  requireExactRole(['student', 'parent']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ready(res)) return;
    if (!(await ensureTransactionSupport(res))) return;
    const session = await mongoose.startSession();
    try {
      await prepareTransactionCollections();
      let updated: any = null;
      await session.withTransaction(async () => {
        const requestId = clean(req.params.id, 120);
        const row = await AttendanceCorrectionRequestModel.findOne({
          request_id: requestId,
          requested_by_user_id: req.user!.id,
          status: 'Pending',
        }).session(session);
        if (!row) throw new CorrectionRouteError(404, 'Pending correction request not found.');
        const student = await findOwnedStudent(req, row.student_id, session);
        if (!student || student.academic_status !== 'Active') throw new CorrectionRouteError(403, 'You no longer have access to this active student record.');

        updated = await AttendanceCorrectionRequestModel.findOneAndUpdate(
          { _id: row._id, requested_by_user_id: req.user!.id, status: 'Pending' },
          { $set: { status: 'Withdrawn' } },
          { session, returnDocument: 'after' },
        );
        if (!updated) throw new CorrectionRouteError(409, 'This correction request has already been reviewed or cancelled.');
        await audit(req, 'Cancelled attendance correction request', row.request_id, row.date, session);
      });
      return res.json({ success: true, request: updated });
    } catch (error: any) {
      if (error instanceof CorrectionRouteError) return res.status(error.statusCode).json({ error: error.message });
      return res.status(500).json({ error: 'Unable to cancel correction request.' });
    } finally {
      await session.endSession();
    }
  },
);

attendanceCorrectionRouter.get(
  '/admin/attendance-corrections',
  authenticateToken,
  requireExactRole(['admin', 'super_admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ready(res)) return;
    try {
      const admin=await findLiveActor(req.user!.id,['admin','super_admin']);
      if(!admin)return res.status(403).json({error:'An active administrator account is required.'});
      const requestedPage = Number(req.query.page ?? 1);
      const requestedPageSize = Number(req.query.page_size ?? 20);
      if(!Number.isSafeInteger(requestedPage)||requestedPage<1||!Number.isSafeInteger(requestedPageSize)||requestedPageSize<1||requestedPageSize>50)return res.status(400).json({error:'Page must be positive and page_size must be between 1 and 50.'});
      const page = requestedPage;
      const pageSize = requestedPageSize;
      const status = clean(req.query.status, 20);
      const allowedStatuses = ['Pending', 'Approved', 'Rejected', 'Withdrawn'];
      if (status && status !== 'All' && !allowedStatuses.includes(status)) {
        return res.status(400).json({ error: 'Invalid attendance correction status filter.' });
      }

      const filter: Record<string, unknown> = {};
      if (status && status !== 'All') filter.status = status;
      const [rows, total, groupedCounts] = await Promise.all([
        AttendanceCorrectionRequestModel.find(filter)
          .sort({ created_at: -1, _id: -1 })
          .skip((page - 1) * pageSize)
          .limit(pageSize)
          .lean(),
        AttendanceCorrectionRequestModel.countDocuments(filter),
        AttendanceCorrectionRequestModel.aggregate([
          { $group: { _id: '$status', count: { $sum: 1 } } },
        ]),
      ]);
      const counts: Record<string, number> = {
        Pending: 0,
        Approved: 0,
        Rejected: 0,
        Withdrawn: 0,
      };
      for (const item of groupedCounts) {
        if (allowedStatuses.includes(String(item._id))) counts[String(item._id)] = item.count;
      }
      return res.json({
        requests: rows,
        pagination: {
          page,
          page_size: pageSize,
          total,
          total_pages: Math.ceil(total / pageSize),
        },
        counts,
      });
    } catch {
      return res.status(500).json({ error: 'Unable to load correction queue.' });
    }
  },
);

attendanceCorrectionRouter.get(
  '/admin/attendance-corrections/:id/audit',
  authenticateToken,
  requireExactRole(['admin', 'super_admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ready(res)) return;
    try {
      const admin=await findLiveActor(req.user!.id,['admin','super_admin']);
      if(!admin)return res.status(403).json({error:'An active administrator account is required.'});
      const id = clean(req.params.id, 120);
      if (!id) return res.status(400).json({ error: 'A correction request ID is required.' });
      const requestExists = await AttendanceCorrectionRequestModel.exists({ request_id: id });
      if (!requestExists) return res.status(404).json({ error: 'Correction request not found.' });
      const entries = await AuditLogModel.find({
        target_type: 'AttendanceCorrectionRequest',
        target_id: id,
      })
        .select('user_name user_role action details timestamp')
        .sort({ timestamp: -1, _id: -1 })
        .limit(50)
        .lean();
      return res.json({ entries });
    } catch {
      return res.status(500).json({ error: 'Unable to load correction audit history.' });
    }
  },
);

attendanceCorrectionRouter.patch(
  '/admin/attendance-corrections/:id/review',
  authenticateToken,
  requireExactRole(['admin', 'super_admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ready(res)) return;
    const id = clean(req.params.id, 120);
    const status = clean(req.body?.status, 20);
    const note = clean(req.body?.review_note, 1000);
    if (!id || !['Approved', 'Rejected'].includes(status)) return res.status(400).json({ error: 'Choose Approve or Reject.' });
    if (status === 'Rejected' && note.length < 3) return res.status(400).json({ error: 'A reason is required when rejecting a correction request.' });

    if (!(await ensureTransactionSupport(res))) return;
    const session = await mongoose.startSession();
    try {
      await prepareTransactionCollections();
      let reviewed: any = null;
      await session.withTransaction(async () => {
        const admin=await findLiveActor(req.user!.id,['admin','super_admin'],session);
        if(!admin)throw new CorrectionRouteError(403,'An active administrator account is required.');
        const row = await AttendanceCorrectionRequestModel.findOne({ request_id: id }).session(session);
        if (!row) throw new CorrectionRouteError(404, 'Correction request not found.');
        if (row.status !== 'Pending') throw new CorrectionRouteError(409, 'Only pending correction requests can be reviewed.');

        if (status === 'Approved') {
          const studentClauses: Record<string, unknown>[] = [{ record_id: row.student_id }];
          if (mongoose.Types.ObjectId.isValid(row.student_id)) studentClauses.push({ _id: row.student_id });
          const student = await StudentModel.findOne({ $or: studentClauses })
            .select('record_id admission_no full_name class_name section academic_status')
            .session(session)
            .lean();
          if (!student || student.academic_status !== 'Active') throw new CorrectionRouteError(409, 'Student record is no longer active; correction cannot be applied.');

          const canonicalStudentId = String(student.record_id || student._id);
          const attendanceStudentIds = Array.from(new Set([
            canonicalStudentId,
            String(student._id || ''),
            String(student.admission_no || ''),
            row.student_id,
          ].map(value => value.trim()).filter(Boolean)));
          const latestAttendanceMatches = await AttendanceModel.find({
            student_id: { $in: attendanceStudentIds },
            date: row.date,
          }).limit(2).session(session).lean();
          if (latestAttendanceMatches.length > 1) {
            throw new CorrectionRouteError(409, 'Multiple attendance records match this student and date. Ask an administrator to reconcile the records before approving this correction.');
          }
          const latestAttendance = latestAttendanceMatches[0] || null;
          const latestStatus = String(latestAttendance?.status || 'Missing');
          if (latestStatus !== row.current_status) {
            throw new CorrectionRouteError(409, 'The attendance record changed after this request was submitted. Refresh and submit a new request if correction is still needed.');
          }
          if (latestStatus === row.requested_status) {
            throw new CorrectionRouteError(409, 'Attendance already has the requested status.');
          }

          const attendanceValues = {
            student_id: canonicalStudentId,
            student_name: String(student.full_name || row.student_name),
            class_name: String(student.class_name || row.class_name),
            section: String(student.section || row.section),
            date: row.date,
            status: row.requested_status,
            remarks: 'Approved attendance correction: ' + row.reason,
            marked_by: 'Admin Correction · ' + (req.user!.name || 'School Admin'),
          };
          if (latestAttendance) {
            const changed = await AttendanceModel.findOneAndUpdate(
              { _id: latestAttendance._id, status: row.current_status },
              { $set: attendanceValues },
              { session, returnDocument: 'after' },
            );
            if (!changed) throw new CorrectionRouteError(409, 'Attendance changed while this correction was being reviewed.');
          } else {
            await AttendanceModel.create([{ ...attendanceValues, record_id: 'att_corr_' + crypto.randomUUID() }], { session });
          }
        }

        reviewed = await AttendanceCorrectionRequestModel.findOneAndUpdate(
          { _id: row._id, status: 'Pending' },
          {
            $set: {
              status,
              review_note: note,
              reviewed_by_user_id: String(admin.record_id||admin._id),
              reviewed_by_name: admin.name || 'School Admin',
              reviewed_at: new Date(),
            },
          },
          { session, returnDocument: 'after' },
        );
        if (!reviewed) throw new CorrectionRouteError(409, 'This correction request has already been reviewed.');
        await audit(req, 'Reviewed attendance correction request', id, status + ' · ' + row.date, session, admin);
      });
      return res.json({ success: true, request: reviewed });
    } catch (error: any) {
      if (error instanceof CorrectionRouteError) return res.status(error.statusCode).json({ error: error.message });
      if (error?.code === 11000) return res.status(409).json({ error: 'Attendance already has a record for this student and date.' });
      return res.status(500).json({ error: 'Unable to review attendance correction request.' });
    } finally {
      await session.endSession();
    }
  },
);
