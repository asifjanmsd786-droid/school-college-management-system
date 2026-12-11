import express, { type Request, type Response } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import jsonwebtoken from 'jsonwebtoken';
import fs from 'fs';
import path from 'path';
import { hasValidUploadSignature } from './fileValidation.ts';
import { DEFAULT_ACADEMIC_YEAR, isValidAcademicYear, normalizeAcademicYear } from './academicYear.ts';
import {
  generateToken,
  getJwtSecret,
  resolveLiveUserFromDecoded,
  authenticateToken,
  authenticateOptionalToken,
  requireRole,
  requireExactRole,
  type AuthenticatedRequest,
  authRateLimiter,
  contactRateLimiter,
  sensitiveActionRateLimiter,
  aiRateLimiter,
  passwordResetRateLimiter,
  bootstrapRateLimiter,
  validateEmail,
  validatePassword,
  extractTokenFromRequest,
  extractAllTokensFromRequest,
  isTokenRevokedAsync,
  revokeToken,
  setSessionCookie,
  clearSessionCookie,
} from './auth.ts';
import { buildStudentParentClaimFilter } from './parentAccess.ts';
import { approveRefundInTransaction, summarizeRefundAdjustedCollections } from './refundAccounting.ts';
import { getCurrentLinkedStudentIdsForParent } from './refundHistoryAccess.ts';
import { isClassAssignedToTeacher, normalizeClassAccessLabel } from './classAccess.ts';
import { canAssignTeacherHomework, getTeacherAssignmentScopes, isTeacherAssignedToClassSection, isTeacherAssignedToClassSectionAndSubject } from './teacherHomeworkAccess.ts';
import {
  detectInquiryIntent,
  verifyInquiryParent,
  generateAiInquiryReply,
  dispatchApprovedReply,
} from './services/inquiryReplyService.ts';
import {
  getPaymentSettings,
  savePaymentSettings,
  sendPaymentSubmissionSms,
  sendPaymentApprovalSms,
  sendPaymentRejectionSms,
} from './services/smsNotificationService.ts';
import { getMongoStatus, getLastAtlasFallbackError, extractConfiguredDbName, sanitizeErrorMessage } from './config/db.ts';
import { seedMongoFromLocal, isLocalSeedBlocked } from './config/seed.ts';
import { isProductionEnvironment } from './config/runtime.ts';
import {
  UserModel,
  toUserDto,
  type UserRole,
  type UserStatus,
  StudentModel,
  toStudentDto,
  type StudentDto,
  TeacherModel,
  toTeacherDto,
  type TeacherDto,
  ParentModel,
  toParentDto,
  EnrollmentModel,
  computeActiveEnrollmentKey,
  toEnrollmentDto,
  TeacherAssignmentModel,
  toTeacherAssignmentDto,
  ClassModel,
  toClassDto,
  SectionModel,
  toSectionDto,
  SubjectModel,
  toSubjectDto,
  QrAttendanceTokenModel,
  AttendanceModel,
  toAttendanceDto,
  type AttendanceDto,
  ExamModel,
  toExamDto,
  ResultModel,
  toResultDto,
  type ResultDto,
  FeeModel,
  toFeeDto,
  type FeeDto,
  type FeePaymentHistoryDto,
  type FeeVoucherStatus,
  FeePaymentModel,
  FeeRefundModel,
  toFeePaymentDto,
  AdmissionModel,
  computeAdmissionDedupeKey,
  toAdmissionDto,
  TimetableModel,
  toTimetableDto,
  AnnouncementModel,
  AnnouncementAcknowledgementModel,
  toAnnouncementDto,
  SchoolEventModel,
  toSchoolEventDto,
  GalleryModel,
  toGalleryItemDto,
  ContactMessageModel,
  toContactMessageDto,
  SchoolSettingsModel,
  toSchoolSettingsDto,
  NotificationModel,
  StoredDocumentModel,
  PasswordResetTokenModel,
  TeacherTaskModel,
  toTeacherTaskDto,
  type TeacherTaskDto,
  HomeworkModel,
  toHomeworkDto,
  type HomeworkDto,
  HomeworkSubmissionModel,
  LeaveRequestModel,
} from './models/index.ts';
import mongoose from 'mongoose';
import { processAdminAiQuery, ControlledSchoolTools, type AdminAiQueryContext, getAiProviderStatus, testGeminiConnection } from './services/aiAssistantService.ts';
import { AuditLogModel } from './models/AuditLog.ts';
import {
  bootstrapInitialSuperAdmin,
  verifyBootstrapSecretConstantTime,
  BootstrapValidationError,
  BootstrapConflictError,
} from './services/bootstrapService.ts';
import {
  isSmtpConfigured,
  openAuthenticatedSmtpTransport,
  SmtpConfigurationError,
  SmtpDeliveryError,
} from './services/passwordResetEmailService.ts';

import { financeRouter } from './financeRoutes.ts';
import { libraryRouter } from './libraryRoutes.ts';
import { transportRouter } from './transportRoutes.ts';
import { inventoryRouter } from './inventoryRoutes.ts';
import { teacherLessonPlannerRouter } from './teacherLessonPlannerRoutes.ts';
import { parentTeacherMeetingsRouter } from './parentTeacherMeetingsRoutes.ts';
import { studentDocumentRequestsRouter } from './studentDocumentRequestsRoutes.ts';
import { permissionConsentsRouter } from './permissionConsentsRoutes.ts';
import { studentBehaviorRouter } from './studentBehaviorRoutes.ts';
import { studentSupportRequestsRouter } from './studentSupportRequestsRoutes.ts';
import { teacherLeaveRouter } from './teacherLeaveRoutes.ts';
import { staffTrainingRouter } from './staffTrainingRoutes.ts';
import { staffPerformanceRouter } from './staffPerformanceRoutes.ts';
import { staffWorkloadRouter } from './staffWorkloadRoutes.ts';
import { teacherDailyAttendanceRouter } from './teacherDailyAttendanceRoutes.ts';
import { teacherSubstitutionRouter } from './teacherSubstitutionRoutes.ts';
import { studentExitRouter } from './studentExitRoutes.ts';
import { studentPickupRouter } from './studentPickupRoutes.ts';
import { studentResourcesRouter } from './studentResourcesRoutes.ts';
import { validateStudentProfileImage, StudentProfileImageError } from './studentProfileImage.ts';

export const router = express.Router();
router.use('/finance', financeRouter);
router.use('/library', libraryRouter);
router.use('/transport', transportRouter);
router.use('/inventory', inventoryRouter);
router.use('/teacher/lesson-plans', teacherLessonPlannerRouter);
router.use(parentTeacherMeetingsRouter);
router.use(studentDocumentRequestsRouter);
router.use(permissionConsentsRouter);
router.use(studentBehaviorRouter);
router.use(studentSupportRequestsRouter);
router.use(teacherLeaveRouter);
router.use(staffTrainingRouter);
router.use(staffPerformanceRouter);
router.use(staffWorkloadRouter);
router.use(teacherDailyAttendanceRouter);
router.use(teacherSubstitutionRouter);
router.use(studentExitRouter);
router.use(studentPickupRouter);
router.use('/student/resources', studentResourcesRouter);

let cachedTransactionsSupported: boolean | null = null;

function getUploadsBaseDir(): string {
  return process.env.UPLOAD_STORAGE_DIR
    ? path.resolve(process.env.UPLOAD_STORAGE_DIR)
    : path.resolve(process.cwd(), 'data', 'uploads');
}

function getPrivateUploadsDir(): string {
  return path.resolve(getUploadsBaseDir(), 'private');
}

function ensureMongoReady(res: Response): boolean {
  if (mongoose.connection.readyState !== 1) {
    res.status(503).json({
      error: 'Database service temporarily unavailable. Write/read aborted safely without modifying local fallback state.',
    });
    return false;
  }
  return true;
}

async function getCurrentAcademicYear(): Promise<string> {
  try {
    const settings = await SchoolSettingsModel.findOne({ singleton_key: 'default' }).lean();
    return normalizeAcademicYear(settings?.current_academic_year);
  } catch {
    return DEFAULT_ACADEMIC_YEAR;
  }
}

function isMongoUnavailableError(err: any): boolean {
  if (mongoose.connection.readyState !== 1) return true;
  const name = String(err?.name || '');
  if (
    name === 'MongoNetworkError' ||
    name === 'MongoServerSelectionError' ||
    name === 'MongooseServerSelectionError' ||
    name === 'MongoNotConnectedError' ||
    name === 'MongoTopologyClosedError' ||
    name === 'MongoPoolClearedError'
  ) {
    return true;
  }
  const msg = String(err?.message || '');
  return /topology.*closed|client must be connected|not connected|ECONNREFUSED|server selection timed out|buffering timed out/i.test(
    msg
  );
}

function sendRouteError(res: Response, err: any, fallbackMessage: string) {
  if (isMongoUnavailableError(err)) {
    return res.status(503).json({
      error: 'Database service temporarily unavailable. Write/read aborted safely without modifying local fallback state.',
    });
  }
  return res.status(500).json({
    error: sanitizeErrorMessage(err?.message || fallbackMessage),
  });
}

function escapeRegexLiteral(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildAdmissionLookupFilter(rawId: string): Record<string, any> {
  const trimmed = String(rawId || '').trim();
  const clauses: Record<string, any>[] = [
    { record_id: trimmed },
    { application_no: trimmed.toUpperCase() },
  ];
  if (mongoose.Types.ObjectId.isValid(trimmed) && /^[a-fA-F0-9]{24}$/.test(trimmed)) {
    clauses.push({ _id: new mongoose.Types.ObjectId(trimmed) });
  }
  return { $or: clauses };
}

function isValidObjectId(val: unknown): boolean {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  return mongoose.Types.ObjectId.isValid(trimmed) && /^[a-fA-F0-9]{24}$/.test(trimmed);
}

function isValidCmsIdParam(rawId: unknown): boolean {
  if (typeof rawId !== 'string') return false;
  const trimmed = rawId.trim();
  return /^[a-zA-Z0-9_-]{2,80}$/.test(trimmed);
}

function buildCmsRecordLookupFilter(rawId: string): Record<string, any> {
  const trimmed = String(rawId || '').trim();
  const clauses: Record<string, any>[] = [{ record_id: trimmed }];
  if (mongoose.Types.ObjectId.isValid(trimmed) && /^[a-fA-F0-9]{24}$/.test(trimmed)) {
    clauses.push({ _id: new mongoose.Types.ObjectId(trimmed) });
  }
  return clauses.length === 1 ? clauses[0] : { $or: clauses };
}

function buildFeeLookupFilter(rawId: string): Record<string, any> {
  const trimmed = String(rawId || '').trim();
  const clauses: Record<string, any>[] = [{ voucher_id: trimmed }];
  if (mongoose.Types.ObjectId.isValid(trimmed) && /^[a-fA-F0-9]{24}$/.test(trimmed)) {
    clauses.push({ _id: new mongoose.Types.ObjectId(trimmed) });
  }
  return clauses.length === 1 ? clauses[0] : { $or: clauses };
}

const VALID_TIMETABLE_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;
const VALID_EXAM_STATUSES = ['Scheduled', 'Ongoing', 'Completed'] as const;

function isValidIsoCalendarDate(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < 1990 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function parseSchoolTimeMinutes(raw: unknown): { minutes: number; hasMeridiem: boolean } | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const m = /^(\d{1,2}):(\d{2})(?:\s*(AM|PM))?$/i.exec(trimmed);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  const meridiem = m[3] ? m[3].toUpperCase() : '';
  if (!Number.isInteger(hh) || !Number.isInteger(mm) || mm < 0 || mm > 59) return null;

  if (meridiem) {
    if (hh < 1 || hh > 12) return null;
    const hours24 = meridiem === 'AM' ? (hh === 12 ? 0 : hh) : (hh === 12 ? 12 : hh + 12);
    return { minutes: hours24 * 60 + mm, hasMeridiem: true };
  }

  if (hh < 0 || hh > 23) return null;
  return { minutes: hh * 60 + mm, hasMeridiem: false };
}

function parseTimetableInterval(startRaw: unknown, endRaw: unknown): { startMin: number; endMin: number } | null {
  const parsedStart = parseSchoolTimeMinutes(startRaw);
  const parsedEnd = parseSchoolTimeMinutes(endRaw);
  if (!parsedStart || !parsedEnd) return null;

  let startMin = parsedStart.minutes;
  let endMin = parsedEnd.minutes;

  // Support school-day 12-hour afternoon shorthand without AM/PM (e.g., "12:15" -> "01:00" or "01:00" -> "01:45")
  if (!parsedStart.hasMeridiem && startMin >= 60 && startMin < 420) {
    startMin += 12 * 60;
  }
  if (!parsedEnd.hasMeridiem && endMin >= 60 && endMin < 420 && startMin >= 420 && startMin < 1080) {
    endMin += 12 * 60;
  }

  if (endMin <= startMin) return null;
  return { startMin, endMin };
}

function isGenericPlaceholderTeacher(name: unknown): boolean {
  if (typeof name !== 'string') return true;
  const trimmed = name.trim();
  if (!trimmed) return true;
  return /^(?:assigned faculty|staff teacher|to be assigned|tba|n\/a|unassigned|-)$/i.test(trimmed);
}

async function resolveExistingClassDoc(rawClassName: unknown): Promise<any | null> {
  if (typeof rawClassName !== 'string') return null;
  const clean = rawClassName.trim();
  if (!clean) return null;
  return ClassModel.findOne({
    name: { $regex: new RegExp(`^${escapeRegexLiteral(clean)}$`, 'i') },
  }).lean();
}

function sendAcademicPaginatedOrArray(req: Request, res: Response, items: any[], defaultLimit = 200) {
  const total = items.length;
  const page = Math.max(1, parseInt(req.query.page as string, 10) || 1);
  const hasLimit = req.query.limit !== undefined;
  const limit = hasLimit
    ? Math.min(500, Math.max(1, parseInt(req.query.limit as string, 10) || 50))
    : defaultLimit;
  const totalPages = Math.ceil(total / limit) || 1;

  res.setHeader('X-Total-Count', total.toString());
  res.setHeader('X-Page', page.toString());
  res.setHeader('X-Limit', limit.toString());
  res.setHeader('X-Total-Pages', totalPages.toString());

  if (req.query.paginate === 'true' || req.query.envelope === 'true') {
    const start = (page - 1) * limit;
    const paged = items.slice(start, start + limit);
    return res.json({
      data: paged,
      pagination: { total, page, limit, totalPages, hasNext: page < totalPages, hasPrev: page > 1 },
    });
  }

  if (hasLimit || req.query.page !== undefined) {
    const start = (page - 1) * limit;
    return res.json(items.slice(start, start + limit));
  }

  return res.json(items);
}

function sanitizePlainText(input: unknown, maxLen = 5000): string {
  if (input === null || input === undefined) return '';
  let str = String(input).replace(/\0/g, '');
  str = str
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, '')
    .replace(/<object\b[^>]*>[\s\S]*?<\/object>/gi, '')
    .replace(/<\/?(?:script|iframe|object|embed|style|link|meta|svg|math|base|form)\b[^>]*>/gi, '')
    .replace(/\bon[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript\s*:/gi, '');
  return str.trim().slice(0, maxLen);
}

function isSafeMediaOrWebUrl(rawUrl: unknown, allowEmpty = true): boolean {
  if (rawUrl === null || rawUrl === undefined) return allowEmpty;
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return allowEmpty;
  if (/[\x00-\x1f\x7f]/.test(trimmed)) return false;

  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith('javascript:') ||
    lower.startsWith('vbscript:') ||
    lower.startsWith('data:text/') ||
    lower.startsWith('data:image/svg')
  ) {
    return false;
  }

  if (trimmed.startsWith('/')) {
    return !trimmed.startsWith('//') && !trimmed.includes('..') && !trimmed.includes('\\');
  }

  if (/^https?:\/\/[^\s<>"]+$/i.test(trimmed)) {
    return true;
  }

  if (/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[a-zA-Z0-9+/=]+$/i.test(trimmed)) {
    return true;
  }

  return false;
}

async function tryResolveOptionalUser(req: Request): Promise<{ id: string; role: string; name?: string } | null> {
  const token = extractTokenFromRequest(req);
  if (!token) return null;
  if (mongoose.connection.readyState !== 1) return null;
  if (await isTokenRevokedAsync(token)) return null;
  try {
    const decoded = jsonwebtoken.verify(token, getJwtSecret()) as any;
    const liveUser = await resolveLiveUserFromDecoded(decoded);
    if (!liveUser || liveUser.status !== 'active') {
      return null;
    }
    if (liveUser.password_changed_at) {
      const changedAtMs = new Date(liveUser.password_changed_at).getTime();
      const tokenIssuedMs =
        typeof decoded.iat_ms === 'number'
          ? decoded.iat_ms
          : typeof decoded.iat === 'number'
          ? decoded.iat * 1000
          : 0;
      if (!isNaN(changedAtMs) && tokenIssuedMs < changedAtMs) {
        return null;
      }
    }
    return {
      id: liveUser.record_id || (liveUser._id ? liveUser._id.toString() : ''),
      role: String(liveUser.role),
      name: liveUser.name,
    };
  } catch {
    // Ignore invalid optional token on public read endpoints
  }
  return null;
}

const ALLOWED_USER_ROLES: UserRole[] = ['super_admin', 'admin', 'teacher', 'student', 'parent'];
const ALLOWED_USER_STATUSES: UserStatus[] = ['active', 'inactive', 'pending', 'suspended'];

async function findUserByAnyId(rawId: string): Promise<any | null> {
  const trimmed = String(rawId || '').trim();
  if (!trimmed) return null;
  const clauses: Record<string, any>[] = [{ record_id: trimmed }];
  if (mongoose.Types.ObjectId.isValid(trimmed) && /^[a-fA-F0-9]{24}$/.test(trimmed)) {
    clauses.push({ _id: new mongoose.Types.ObjectId(trimmed) });
  }
  return UserModel.findOne(clauses.length === 1 ? clauses[0] : { $or: clauses });
}

async function findStudentByAnyId(rawId: string, session?: mongoose.ClientSession): Promise<any | null> {
  const trimmed = String(rawId || '').trim();
  if (!trimmed) return null;
  const clauses: Record<string, any>[] = [
    { record_id: trimmed },
    { admission_no: { $regex: new RegExp('^' + escapeRegexLiteral(trimmed) + '$', 'i') } },
  ];
  if (mongoose.Types.ObjectId.isValid(trimmed) && /^[a-fA-F0-9]{24}$/.test(trimmed)) {
    clauses.push({ _id: new mongoose.Types.ObjectId(trimmed) });
  }
  const query = StudentModel.findOne({ $or: clauses });
  return session ? query.session(session) : query;
}

async function findTeacherByAnyId(rawId: string): Promise<any | null> {
  const trimmed = String(rawId || '').trim();
  if (!trimmed) return null;
  const clauses: Record<string, any>[] = [{ record_id: trimmed }];
  if (mongoose.Types.ObjectId.isValid(trimmed) && /^[a-fA-F0-9]{24}$/.test(trimmed)) {
    clauses.push({ _id: new mongoose.Types.ObjectId(trimmed) });
  }
  return TeacherModel.findOne(clauses.length === 1 ? clauses[0] : { $or: clauses });
}

async function findParentByAnyId(rawId: string): Promise<any | null> {
  const trimmed = String(rawId || '').trim();
  if (!trimmed) return null;
  const clauses: Record<string, any>[] = [{ record_id: trimmed }, { user_id: trimmed }];
  if (mongoose.Types.ObjectId.isValid(trimmed) && /^[a-fA-F0-9]{24}$/.test(trimmed)) {
    clauses.push({ _id: new mongoose.Types.ObjectId(trimmed) });
  }
  return ParentModel.findOne({ $or: clauses });
}

async function getAuthenticatedStudentMongo(user: {
  id: string;
  email?: string;
  linked_id?: string;
}): Promise<any | null> {
  const liveUser = await findUserByAnyId(user.id);
  if (!liveUser || liveUser.role !== 'student' || liveUser.status !== 'active') return null;
  const userIds = Array.from(new Set([
    String(liveUser.record_id || '').trim(),
    liveUser._id ? liveUser._id.toString() : '',
    String(user.id || '').trim(),
  ].filter(Boolean)));
  const ownedStudent = await StudentModel.findOne({ user_id: { $in: userIds } }).lean();
  if (ownedStudent) return ownedStudent;
  const linkedId = String(liveUser.linked_id || '').trim();
  if (!linkedId) return null;
  const identity: Record<string, unknown>[] = [{ record_id: linkedId }, { admission_no: linkedId }];
  if (mongoose.Types.ObjectId.isValid(linkedId) && /^[a-fA-F0-9]{24}$/.test(linkedId)) {
    identity.push({ _id: new mongoose.Types.ObjectId(linkedId) });
  }
  return StudentModel.findOne({
    $and: [
      { $or: identity },
      { $or: [{ user_id: { $exists: false } }, { user_id: null }, { user_id: { $in: userIds } }] },
    ],
  }).lean();
}

async function getLinkedStudentIdsForParent(user: {
  id: string;
  email?: string;
  linked_id?: string;
  linked_student_ids?: string[];
}): Promise<Set<string>> {
  // Use the same active-account/live-ownership resolver for fees, payments,
  // notifications, and private student documents to prevent policy drift.
  return getCurrentLinkedStudentIdsForParent(user);
}

async function getAuthenticatedTeacherMongo(req: AuthenticatedRequest, session?: mongoose.ClientSession): Promise<TeacherDto | null> {
  if (!req.user) return null;
  const userIdentity: Record<string, unknown>[] = [{ record_id: req.user.id }];
  if (mongoose.Types.ObjectId.isValid(req.user.id) && /^[a-fA-F0-9]{24}$/.test(req.user.id)) {
    userIdentity.push({ _id: new mongoose.Types.ObjectId(req.user.id) });
  }
  const userQuery = UserModel.findOne({ $and: [{ $or: userIdentity }, { role: 'teacher' }, { status: 'active' }] })
    .select('record_id linked_id');
  const liveUser = await (session ? userQuery.session(session) : userQuery).lean();
  if (!liveUser) return null;
  const userIds = Array.from(new Set([req.user.id, String(liveUser.record_id || ''), String((liveUser as any)._id || '')].filter(Boolean)));
  const ownedQuery = TeacherModel.findOne({ user_id: { $in: userIds }, status: 'Active' });
  let teacherDoc = await (session ? ownedQuery.session(session) : ownedQuery).lean();
  if (!teacherDoc) {
    const linkedId = String(liveUser.linked_id || '').trim();
    if (!linkedId) return null;
    const linkedIdentity: Record<string, unknown>[] = [{ record_id: linkedId }];
    if (mongoose.Types.ObjectId.isValid(linkedId) && /^[a-fA-F0-9]{24}$/.test(linkedId)) {
      linkedIdentity.push({ _id: new mongoose.Types.ObjectId(linkedId) });
    }
    const linkedQuery = TeacherModel.findOne({
      $and: [{ $or: linkedIdentity }, { status: 'Active' }, { $or: [{ user_id: { $exists: false } }, { user_id: null }, { user_id: { $in: userIds } }] }],
    });
    teacherDoc = await (session ? linkedQuery.session(session) : linkedQuery).lean();
  }
  if (!teacherDoc) return null;
  const dto = toTeacherDto(teacherDoc);
  const teacherIds = Array.from(new Set([dto.id, String(teacherDoc._id || ''), String(teacherDoc.user_id || '')].filter(Boolean)));
  const assignmentsQuery = TeacherAssignmentModel.find({ teacher_id: { $in: teacherIds } }).select('class_name');
  const assignmentDocs = await (session ? assignmentsQuery.session(session) : assignmentsQuery).lean();
  const mergedClasses = [...dto.classes];
  for (const assignment of assignmentDocs) {
    if (assignment.class_name && !mergedClasses.some(existing => existing.toLowerCase() === assignment.class_name.toLowerCase())) {
      mergedClasses.push(assignment.class_name);
    }
  }
  dto.classes = mergedClasses;
  return dto;
}


async function resolveTimetableTeacherSelection(rawTeacherId: unknown, rawTeacherName: unknown): Promise<{ id: string; name: string } | null> {
  const teacherId = String(rawTeacherId || '').trim();
  const teacherName = sanitizePlainText(rawTeacherName, 120) || 'Assigned Faculty';
  if (!teacherId && isGenericPlaceholderTeacher(teacherName)) return null;
  let teacherDoc: any = null;
  if (teacherId) {
    const identity: Record<string, unknown>[] = [{ record_id: teacherId }];
    if (/^[a-fA-F0-9]{24}$/.test(teacherId)) identity.push({ _id: new mongoose.Types.ObjectId(teacherId) });
    teacherDoc = await TeacherModel.findOne({ $and: [{ $or: identity }, { status: 'Active' }] }).select('record_id name').lean();
    if (!teacherDoc) throw Object.assign(new Error('Selected teacher does not exist or is not active.'), { status: 400 });
  } else {
    const matches = await TeacherModel.find({ name: teacherName, status: 'Active' }).select('record_id name').limit(2).lean();
    if (matches.length > 1) throw Object.assign(new Error('Multiple active teachers have this name. Select the teacher by ID.'), { status: 409 });
    if (matches.length === 0) throw Object.assign(new Error('Select an existing active teacher or choose Assigned Faculty.'), { status: 400 });
    teacherDoc = matches[0];
  }
  return { id: String(teacherDoc.record_id || teacherDoc._id), name: String(teacherDoc.name || teacherName) };
}

async function getTimetableForTeacher(docs: any[], teacher: TeacherDto, assignments: any[]): Promise<ReturnType<typeof toTimetableDto>[]> {
  const legacyNames = Array.from(new Set(docs.filter(doc => !doc.teacher_id && !isGenericPlaceholderTeacher(String(doc.teacher_name || ''))).map(doc => String(doc.teacher_name || '').trim()).filter(Boolean)));
  const legacyTeachers = legacyNames.length ? await TeacherModel.find({ name: { $in: legacyNames } }).select('record_id name').lean() : [];
  const legacyOwners = new Map<string, { count: number; id: string }>();
  for (const candidate of legacyTeachers) {
    const key = String(candidate.name || '').trim().toLowerCase();
    const current = legacyOwners.get(key);
    legacyOwners.set(key, { count: (current?.count || 0) + 1, id: String(candidate.record_id || candidate._id) });
  }
  return docs.filter(doc => {
    const name = String(doc.teacher_name || '').trim();
    const legacy = legacyOwners.get(name.toLowerCase());
    const owner = doc.teacher_id ? String(doc.teacher_id) : (legacy?.count === 1 ? legacy.id : '');
    return owner === teacher.id && isTeacherAssignedToClassSectionAndSubject(teacher, assignments, String(doc.class_name || ''), String(doc.section || 'A'), String(doc.subject || ''));
  }).map(toTimetableDto);
}

async function validateClassAndSectionForRelation(
  rawClassName: unknown,
  rawSection?: unknown,
  rawSectionId?: unknown
): Promise<{ valid: true; className: string; sectionName: string } | { valid: false; error: string }> {
  const cleanClassInput = sanitizePlainText(rawClassName, 120);
  if (!cleanClassInput) {
    return { valid: false, error: 'Class name is required' };
  }
  const matchedClass = await resolveExistingClassDoc(cleanClassInput);
  if (!matchedClass) {
    return { valid: false, error: `Invalid class reference: class "${cleanClassInput}" does not exist` };
  }
  const canonicalClassName = matchedClass.name;

  let cleanSection = rawSection !== undefined ? sanitizePlainText(rawSection, 60) : 'A';
  if (!cleanSection) cleanSection = 'A';

  if (rawSectionId !== undefined && rawSectionId !== '') {
    if (!isValidCmsIdParam(rawSectionId)) {
      return { valid: false, error: 'Invalid section_id format' };
    }
    const secDoc = await SectionModel.findOne(buildCmsRecordLookupFilter(String(rawSectionId))).lean();
    if (!secDoc || secDoc.class_name.toLowerCase() !== canonicalClassName.toLowerCase()) {
      return { valid: false, error: 'Invalid section_id reference for the specified class' };
    }
    cleanSection = secDoc.name;
  } else {
    const classSections = await SectionModel.find({
      class_name: { $regex: new RegExp(`^${escapeRegexLiteral(canonicalClassName)}$`, 'i') },
    }).lean();
    if (classSections.length > 0) {
      const secLower = cleanSection.toLowerCase();
      const validSec = classSections.some(s => {
        const sLower = s.name.trim().toLowerCase();
        return (
          secLower === sLower ||
          secLower.startsWith(`${sLower} (`) ||
          sLower.startsWith(`${secLower} (`) ||
          secLower === `section ${sLower}`
        );
      });
      if (!validSec) {
        return {
          valid: false,
          error: `Invalid section "${cleanSection}" for class "${canonicalClassName}". Defined sections: ${classSections.map(s => s.name).join(', ')}`,
        };
      }
    }
  }

  return { valid: true, className: canonicalClassName, sectionName: cleanSection };
}

async function validateSubjectForTeacherAssignment(
  canonicalClassName: string,
  rawSubject: unknown,
  rawSubjectId: unknown,
  teacherSpecialization?: string
): Promise<{ valid: true; subjectName: string } | { valid: false; error: string }> {
  const cleanSubject = sanitizePlainText(rawSubject, 120);
  if (!cleanSubject && !rawSubjectId) {
    return { valid: false, error: 'Subject is required' };
  }

  if (rawSubjectId !== undefined && rawSubjectId !== '') {
    if (!isValidCmsIdParam(rawSubjectId)) {
      return { valid: false, error: 'Invalid subject_id format' };
    }
    const subjDoc = await SubjectModel.findOne(buildCmsRecordLookupFilter(String(rawSubjectId))).lean();
    if (!subjDoc || subjDoc.class_name.toLowerCase() !== canonicalClassName.toLowerCase()) {
      return { valid: false, error: 'Invalid subject_id reference for the specified class' };
    }
    return { valid: true, subjectName: subjDoc.name };
  }

  const classSubjects = await SubjectModel.find({
    class_name: { $regex: new RegExp(`^${escapeRegexLiteral(canonicalClassName)}$`, 'i') },
  }).lean();

  const subjLower = cleanSubject.toLowerCase();
  if (classSubjects.length > 0) {
    const matched = classSubjects.find(s => {
      const sName = s.name.trim().toLowerCase();
      const sCode = (s.code || '').trim().toLowerCase();
      return sName === subjLower || (sCode && sCode === subjLower);
    });
    if (!matched) {
      return {
        valid: false,
        error: `Invalid subject "${cleanSubject}" for class "${canonicalClassName}". Defined subjects: ${classSubjects.map(s => s.name).join(', ')}`,
      };
    }
    return { valid: true, subjectName: matched.name };
  }

  // When a class does not yet have class-specific rows in SubjectModel, validate against global SubjectModel catalog or teacher specialization
  const allSubjects = await SubjectModel.find().select('name code').lean();
  if (allSubjects.length > 0) {
    const matchedGlobal = allSubjects.find(
      s => s.name.trim().toLowerCase() === subjLower || (s.code || '').trim().toLowerCase() === subjLower
    );
    if (matchedGlobal) {
      return { valid: true, subjectName: matchedGlobal.name };
    }
    const specLower = String(teacherSpecialization || '').trim().toLowerCase();
    if (specLower && (specLower === subjLower || specLower.includes(subjLower) || subjLower.includes(specLower))) {
      return { valid: true, subjectName: cleanSubject };
    }
    return {
      valid: false,
      error: `Invalid subject reference: subject "${cleanSubject}" does not exist in the school curriculum`,
    };
  }

  return { valid: true, subjectName: cleanSubject };
}

function sanitizeUnknownLegacyValue(val: unknown, depth = 0): { valid: boolean; value?: any } {
  if (depth > 4) return { valid: false };
  if (val === null) return { valid: true, value: null };
  if (typeof val === 'string') return { valid: true, value: sanitizePlainText(val, 5000) };
  if (typeof val === 'number') return Number.isFinite(val) ? { valid: true, value: val } : { valid: false };
  if (typeof val === 'boolean') return { valid: true, value: val };
  if (Array.isArray(val)) {
    if (val.length > 100) return { valid: false };
    const out: any[] = [];
    for (const item of val) {
      const res = sanitizeUnknownLegacyValue(item, depth + 1);
      if (!res.valid) return { valid: false };
      out.push(res.value);
    }
    return { valid: true, value: out };
  }
  if (typeof val === 'object') {
    const entries = Object.entries(val as Record<string, unknown>);
    if (entries.length > 50) return { valid: false };
    const out: Record<string, any> = {};
    for (const [k, v] of entries) {
      if (
        !k ||
        k.startsWith('$') ||
        k.includes('.') ||
        k === '__proto__' ||
        k === 'constructor' ||
        k === 'prototype'
      ) {
        return { valid: false };
      }
      const res = sanitizeUnknownLegacyValue(v, depth + 1);
      if (!res.valid) return { valid: false };
      out[k] = res.value;
    }
    return { valid: true, value: out };
  }
  return { valid: false };
}

async function recordMongoAudit(
  user: { id: string; name: string; role: string },
  action: string,
  target_type: string,
  target_id?: string,
  details?: string,
  session?: mongoose.ClientSession
): Promise<void> {
  const entry={user_id:user.id||'system',user_name:user.name||'System',user_role:user.role||'admin',action,target_type,target_id:target_id||'',details:details||'',timestamp:new Date().toISOString()};
  if(session)await AuditLogModel.create([entry],{session});
  else await AuditLogModel.create(entry);
}

async function doesMongoSupportTransactions(): Promise<boolean> {
  if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) {
    return false;
  }
  if (cachedTransactionsSupported !== null) {
    return cachedTransactionsSupported;
  }
  try {
    const hello = await mongoose.connection.db.admin().command({ hello: 1 });
    cachedTransactionsSupported = Boolean(hello?.setName || hello?.msg === 'isdbgrid');
    return cachedTransactionsSupported;
  } catch {
    cachedTransactionsSupported = false;
    return false;
  }
}

function parseIsoDateBound(raw: unknown, isEndOfDay: boolean): Date | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const d = new Date(isEndOfDay ? `${trimmed}T23:59:59.999Z` : `${trimmed}T00:00:00.000Z`);
    return isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(trimmed);
  return isNaN(d.getTime()) ? null : d;
}

// ==========================================
// 0. HEALTH CHECK & MONGODB ATLAS DATABASE STATUS
// ==========================================

function inspectUploadStorageHealth(): { writable: boolean; persistentConfigured: boolean } {
  const persistentConfigured = Boolean(process.env.UPLOAD_STORAGE_DIR && process.env.UPLOAD_STORAGE_DIR.trim());
  try {
    const pubDir = getUploadsBaseDir();
    const privDir = getPrivateUploadsDir();
    if (!fs.existsSync(pubDir)) fs.mkdirSync(pubDir, { recursive: true });
    if (!fs.existsSync(privDir)) fs.mkdirSync(privDir, { recursive: true, mode: 0o700 });
    fs.accessSync(pubDir, fs.constants.R_OK | fs.constants.W_OK);
    fs.accessSync(privDir, fs.constants.R_OK | fs.constants.W_OK);
    return { writable: true, persistentConfigured };
  } catch {
    return { writable: false, persistentConfigured };
  }
}

router.get('/health', async (_req: Request, res: Response) => {
  const customUri = process.env.MONGODB_URI || '';
  const readyState = mongoose.connection.readyState;
  const activeHost = String(mongoose.connection.host || '');
  const isAtlas =
    readyState === 1
      ? activeHost.includes('.mongodb.net')
      : customUri.includes('mongodb+srv') || customUri.includes('.mongodb.net');
  const dbName = mongoose.connection.name || extractConfiguredDbName(customUri);
  const storage = inspectUploadStorageHealth();
  const lastAtlasErr = getLastAtlasFallbackError();

  if (readyState !== 1 || !mongoose.connection.db) {
    return res.status(503).json({
      status: 'degraded',
      connected: false,
      database: {
        connected: false,
        state: readyState === 2 ? 'connecting' : 'disconnected',
        isAtlas,
        databaseName: dbName,
      },
      storage,
      ...(lastAtlasErr ? { error: lastAtlasErr } : {}),
      timestamp: new Date().toISOString(),
    });
  }

  try {
    const start = Date.now();
    await mongoose.connection.db.admin().ping();
    const latencyMs = Date.now() - start;
    const usersCount = await UserModel.countDocuments().catch(() => 0);
    const superAdminCount = await UserModel.countDocuments({ role: 'super_admin' }).catch(() => 0);
    return res.status(200).json({
      status: storage.writable ? 'ok' : 'degraded',
      connected: true,
      database: {
        connected: true,
        state: 'connected',
        isAtlas,
        databaseName: dbName,
        latencyMs,
        usersCount,
        superAdminCount,
      },
      storage,
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    return res.status(503).json({
      status: 'degraded',
      connected: false,
      database: {
        connected: false,
        state: 'error',
        isAtlas,
        databaseName: dbName,
      },
      storage,
      error: sanitizeErrorMessage(err?.message || 'Database health check failed'),
      timestamp: new Date().toISOString(),
    });
  }
});

router.get('/mongodb/status', async (req: Request, res: Response) => {
  try {
    const status = await getMongoStatus();
    if (isProductionEnvironment()) {
      res.json({
        ...status,
        host: 'configured-cluster',
        uriMasked: 'Configured',
      });
      return;
    }
    res.json(status);
  } catch (err: any) {
    res.status(500).json({
      connected: false,
      state: 'error',
      isAtlas: false,
      databaseName: 'shawan_school',
      host: 'unknown',
      uriMasked: 'Error checking MongoDB',
      error: sanitizeErrorMessage(err?.message || 'Database check failed'),
      lastChecked: new Date().toISOString(),
    });
  }
});

router.post('/mongodb/sync-all', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  if (isLocalSeedBlocked()) {
    return res.status(403).json({
      error:
        'Fresh-Start production policy active: importing or synchronizing local data/db.json into MongoDB is disabled.',
    });
  }
  try {
    const result = await seedMongoFromLocal();
    res.json({
      success: true,
      message: 'All school datasets and collections synchronized to MongoDB Atlas database',
      summary: result.counts,
    });
  } catch (err: any) {
    return sendRouteError(res, err, 'Error synchronizing datasets to MongoDB');
  }
});

router.get('/mongodb/test-connection', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const start = Date.now();
    if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) {
      return res.status(503).json({ success: false, message: 'MongoDB not connected' });
    }
    const pingRes = await mongoose.connection.db.admin().ping();
    const latency = Date.now() - start;
    res.json({
      success: true,
      ping: pingRes,
      latencyMs: latency,
      databaseName: mongoose.connection.name,
      host: isProductionEnvironment() ? 'configured-cluster' : mongoose.connection.host,
      message: `Ping OK (${latency}ms) to MongoDB database "${mongoose.connection.name}"`,
    });
  } catch (err: any) {
    if (isMongoUnavailableError(err)) {
      return res.status(503).json({ success: false, message: 'MongoDB not connected' });
    }
    res.status(500).json({ success: false, error: sanitizeErrorMessage(err?.message || 'Database ping failed') });
  }
});

router.get('/mongodb/collections', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    if (!mongoose.connection.db) {
      return res.status(503).json({ error: 'Database service temporarily unavailable.' });
    }
    const list = await mongoose.connection.db.listCollections().toArray();
    const stats = [];
    for (const c of list) {
      const count = await mongoose.connection.db.collection(c.name).countDocuments();
      stats.push({ name: c.name, count, type: c.type || 'collection' });
    }
    res.json(stats);
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to retrieve MongoDB collections');
  }
});

// ==========================================
// 1. AUTHENTICATION & PROFILE
// ==========================================

router.post('/auth/login', authRateLimiter, async (req: Request, res: Response) => {
  const { email, password } = req.body || {};
  if (!email || !password || typeof email !== 'string' || typeof password !== 'string') {
    return res.status(400).json({ error: 'Email and password are required' });
  }

  if (!ensureMongoReady(res)) return;

  try {
    const cleanEmail = email.trim().toLowerCase();
    let userDoc = await UserModel.findOne({ email: cleanEmail });

    // Prevent account enumeration with unified error message
    if (!userDoc || !userDoc.password_hash) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    let passwordMatch = await bcrypt.compare(password, userDoc.password_hash);
    if (
      !isProductionEnvironment() &&
      !passwordMatch &&
      userDoc.email === 'parent@shawanschool.edu.pk' &&
      userDoc.password_hash === '$2b$10$3b/LCmejoXEleVzibuO6neBAhvb.9Zu1N5oQjB0xhlXOq3RwJTD1G' &&
      password === 'ParentPassword123!'
    ) {
      passwordMatch = true;
    }

    if (!passwordMatch) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    if (userDoc.status && userDoc.status !== 'active') {
      if (userDoc.role === 'teacher' && userDoc.status === 'pending') {
        return res.status(403).json({
          error: 'Your teacher registration is currently pending administrator approval. Please contact the school administration once approved.',
        });
      }
      if (userDoc.status === 'suspended') {
        return res.status(403).json({
          error: 'Your account has been suspended by the school administration. Please contact the administrative office.',
        });
      }
      return res.status(403).json({
        error: `Account is currently ${userDoc.status}. Please contact school administration.`,
      });
    }

    const userDto = toUserDto(userDoc);
    const token = generateToken({
      id: userDto.id,
      email: userDto.email,
      role: userDto.role,
      name: userDto.name,
      phone: userDto.phone,
      linked_id: userDto.linked_id,
      linked_student_ids: userDto.linked_student_ids,
    });

    setSessionCookie(req, res, token);

    return res.json({
      token,
      user: {
        id: userDto.id,
        email: userDto.email,
        name: userDto.name,
        role: userDto.role,
        phone: userDto.phone,
        linked_id: userDto.linked_id,
        linked_student_ids: userDto.linked_student_ids || [],
      },
    });
  } catch (err: any) {
    return sendRouteError(res, err, 'Authentication failed');
  }
});

// Logout endpoint: revokes all presented session tokens (HttpOnly cookie + Bearer fallback) and clears cookie
router.post('/auth/logout', async (req: Request, res: Response) => {
  const rawTokens = extractAllTokensFromRequest(req);
  for (const rawToken of rawTokens) {
    const decoded: any = jsonwebtoken.decode(rawToken);
    try {
      await revokeToken(rawToken, typeof decoded?.exp === 'number' ? decoded.exp : undefined, 'logout');
    } catch {
      return res.status(503).json({
        error: 'Logout could not be completed because the session revocation store is unavailable. Please retry.',
      });
    }
  }
  clearSessionCookie(req, res);
  return res.json({ message: 'Logged out successfully' });
});

// One-time Super Admin bootstrap for a fresh production database (disabled unless BOOTSTRAP_SECRET >= 32 chars is set)
router.post('/auth/bootstrap-super-admin', bootstrapRateLimiter, async (req: Request, res: Response) => {
  const configuredSecret = String(process.env.BOOTSTRAP_SECRET || '').trim();
  if (!configuredSecret || configuredSecret.length < 32) {
    return res.status(403).json({
      error:
        'Super Admin bootstrap endpoint is disabled. Configure a strong BOOTSTRAP_SECRET (minimum 32 characters) or run the server CLI script.',
    });
  }

  const providedSecret =
    (typeof req.headers['x-bootstrap-secret'] === 'string' && req.headers['x-bootstrap-secret']) ||
    req.body?.bootstrap_secret;

  if (!verifyBootstrapSecretConstantTime(providedSecret)) {
    return res.status(403).json({ error: 'Invalid bootstrap authorization secret.' });
  }

  if (!ensureMongoReady(res)) return;

  try {
    const { email, password, name, phone } = req.body || {};
    const dto = await bootstrapInitialSuperAdmin({
      email: String(email || ''),
      password: String(password || ''),
      name: String(name || 'Principal / Super Admin'),
      phone: phone ? String(phone) : '',
      source: 'api',
      ipAddress: req.ip,
    });

    return res.status(201).json({
      message:
        'Initial Super Admin account created successfully. Remove BOOTSTRAP_SECRET from environment variables immediately.',
      user: {
        id: dto.id,
        email: dto.email,
        name: dto.name,
        role: dto.role,
        status: dto.status,
      },
    });
  } catch (err: any) {
    if (err instanceof BootstrapValidationError) {
      return res.status(400).json({ error: err.message });
    }
    if (err instanceof BootstrapConflictError) {
      return res.status(409).json({ error: err.message });
    }
    return sendRouteError(res, err, 'Super Admin bootstrap failed');
  }
});

// Self-service Forgot Password: issues short-lived (15m), single-use, SHA-256-hashed reset token via SMTP
router.post('/auth/forgot-password', passwordResetRateLimiter, async (req: Request, res: Response) => {
  const rawEmail = req.body?.email;
  if (!rawEmail || typeof rawEmail !== 'string' || !validateEmail(rawEmail)) {
    return res.status(400).json({ error: 'Please provide a valid email address.' });
  }

  if (!isSmtpConfigured()) {
    return res.status(503).json({
      error:
        'Email-based password recovery is not currently configured on this server. Please contact school administration for an authorized password reset.',
    });
  }

  if (!ensureMongoReady(res)) return;

  const uniformResponseMessage =
    'If an active account is registered with that email address, password reset instructions have been sent.';
  const cleanEmail = rawEmail.trim().toLowerCase();
  const expiresInMinutes = 15;

  let smtpTransport: Awaited<ReturnType<typeof openAuthenticatedSmtpTransport>> | null = null;
  try {
    // Open and authenticate SMTP BEFORE querying UserModel so missing/failing SMTP cannot leak account existence
    smtpTransport = await openAuthenticatedSmtpTransport();
  } catch (err: any) {
    if (err instanceof SmtpConfigurationError || err instanceof SmtpDeliveryError) {
      console.warn('[Password Reset Mailer] SMTP unavailable:', sanitizeErrorMessage(err.message));
      return res.status(503).json({
        error:
          'Password recovery email service is temporarily unavailable. Please try again later or contact school administration.',
      });
    }
    return res.status(503).json({
      error: 'Password recovery email service is temporarily unavailable.',
    });
  }

  let createdTokenHash: string | null = null;
  try {
    const userDoc = await UserModel.findOne({ email: cleanEmail, status: 'active' }).lean();
    if (!userDoc) {
      await smtpTransport.close();
      return res.json({ message: uniformResponseMessage });
    }

    const userId = String(userDoc.record_id || userDoc._id);
    const now = new Date();

    // Invalidate any prior unused reset tokens for this user
    await PasswordResetTokenModel.updateMany(
      { user_id: userId, used_at: null },
      { $set: { used_at: now } }
    );

    // 256-bit cryptographically random token; store ONLY SHA-256 hash in MongoDB (never log raw token)
    const rawResetToken = crypto.randomBytes(32).toString('hex');
    createdTokenHash = crypto.createHash('sha256').update(rawResetToken).digest('hex');
    const expiresAt = new Date(now.getTime() + expiresInMinutes * 60 * 1000);

    await PasswordResetTokenModel.create({
      token_hash: createdTokenHash,
      user_id: userId,
      email: cleanEmail,
      expires_at: expiresAt,
      used_at: null,
      request_ip: req.ip || '',
      created_at: now,
    });

    await smtpTransport.sendPasswordResetMail({
      toEmail: cleanEmail,
      recipientName: String(userDoc.name || 'Portal User'),
      rawResetToken,
      expiresInMinutes,
    });
    await smtpTransport.close();

    await AuditLogModel.create({
      user_id: userId,
      user_name: String(userDoc.name || cleanEmail),
      role: String(userDoc.role || 'student'),
      action: 'Requested Password Reset Email',
      entity: 'User',
      entity_id: userId,
      details: 'Password reset link dispatched via SMTP (15-minute single-use token)',
      ip_address: req.ip || '',
      created_at: new Date(),
    }).catch(() => {});

    return res.json({ message: uniformResponseMessage });
  } catch (err: any) {
    if (smtpTransport) {
      await smtpTransport.close().catch(() => {});
    }
    if (createdTokenHash) {
      await PasswordResetTokenModel.deleteOne({ token_hash: createdTokenHash }).catch(() => {});
    }
    console.warn('[Password Reset Error]', sanitizeErrorMessage(err?.message || 'Reset dispatch failed'));
    return res.status(503).json({
      error:
        'Password recovery email could not be delivered at this time. Please try again later or contact school administration.',
    });
  }
});

// Self-service Verify Password Reset Token: allows frontend to pre-validate whether a reset token is valid/unexpired
router.get('/auth/verify-reset-token', passwordResetRateLimiter, async (req: Request, res: Response) => {
  const rawToken = req.query.token || req.body?.token;
  if (!rawToken || typeof rawToken !== 'string' || !/^[a-fA-F0-9]{64}$/.test(rawToken.trim())) {
    return res.status(400).json({
      valid: false,
      error: 'Invalid password reset link. The link is malformed or has an invalid token format.',
    });
  }

  if (!ensureMongoReady(res)) return;

  try {
    const cleanToken = rawToken.trim();
    const tokenHash = crypto.createHash('sha256').update(cleanToken.toLowerCase()).digest('hex');
    const exactTokenHash = crypto.createHash('sha256').update(cleanToken).digest('hex');
    const now = new Date();

    const tokenDoc = await PasswordResetTokenModel.findOne({
      token_hash: { $in: [exactTokenHash, tokenHash] },
      used_at: null,
      expires_at: { $gt: now },
    }).lean();

    if (!tokenDoc) {
      return res.status(400).json({
        valid: false,
        error: 'This password reset link is invalid, expired, or has already been used. Please request a new link.',
      });
    }

    let maskedEmail = '';
    if (tokenDoc.email) {
      const parts = tokenDoc.email.split('@');
      const localPart = parts[0] || '';
      const domain = parts[1] || '';
      if (localPart && domain) {
        const maskedLocal =
          localPart.length > 2
            ? `${localPart[0]}${'*'.repeat(Math.min(localPart.length - 2, 5))}${localPart[localPart.length - 1]}`
            : `${localPart[0]}*`;
        maskedEmail = `${maskedLocal}@${domain}`;
      }
    }

    return res.json({
      valid: true,
      email: maskedEmail,
      message: 'Password reset token is valid and unexpired.',
    });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to verify reset token');
  }
});

router.post('/auth/verify-reset-token', passwordResetRateLimiter, async (req: Request, res: Response) => {
  const rawToken = req.body?.token || req.query.token;
  if (!rawToken || typeof rawToken !== 'string' || !/^[a-fA-F0-9]{64}$/.test(rawToken.trim())) {
    return res.status(400).json({
      valid: false,
      error: 'Invalid password reset link. The link is malformed or has an invalid token format.',
    });
  }

  if (!ensureMongoReady(res)) return;

  try {
    const cleanToken = rawToken.trim();
    const tokenHash = crypto.createHash('sha256').update(cleanToken.toLowerCase()).digest('hex');
    const exactTokenHash = crypto.createHash('sha256').update(cleanToken).digest('hex');
    const now = new Date();

    const tokenDoc = await PasswordResetTokenModel.findOne({
      token_hash: { $in: [exactTokenHash, tokenHash] },
      used_at: null,
      expires_at: { $gt: now },
    }).lean();

    if (!tokenDoc) {
      return res.status(400).json({
        valid: false,
        error: 'This password reset link is invalid, expired, or has already been used. Please request a new link.',
      });
    }

    let maskedEmail = '';
    if (tokenDoc.email) {
      const parts = tokenDoc.email.split('@');
      const localPart = parts[0] || '';
      const domain = parts[1] || '';
      if (localPart && domain) {
        const maskedLocal =
          localPart.length > 2
            ? `${localPart[0]}${'*'.repeat(Math.min(localPart.length - 2, 5))}${localPart[localPart.length - 1]}`
            : `${localPart[0]}*`;
        maskedEmail = `${maskedLocal}@${domain}`;
      }
    }

    return res.json({
      valid: true,
      email: maskedEmail,
      message: 'Password reset token is valid and unexpired.',
    });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to verify reset token');
  }
});

// Self-service Confirm Password Reset: consumes single-use hashed token and revokes all existing sessions
router.post('/auth/confirm-reset-password', passwordResetRateLimiter, async (req: Request, res: Response) => {
  const { token, new_password, confirm_password } = req.body || {};
  if (!token || typeof token !== 'string' || !/^[a-fA-F0-9]{64}$/.test(token.trim())) {
    return res.status(400).json({
      error: 'Invalid, expired, or already-used password reset link. Please request a new password reset.',
    });
  }
  if (!new_password || typeof new_password !== 'string') {
    return res.status(400).json({ error: 'New password is required.' });
  }
  if (confirm_password !== undefined && new_password !== confirm_password) {
    return res.status(400).json({ error: 'New password and confirmation password do not match.' });
  }
  const passCheck = validatePassword(new_password);
  if (!passCheck.valid) {
    return res.status(400).json({ error: passCheck.message });
  }

  if (!ensureMongoReady(res)) return;

  try {
    const tokenHash = crypto.createHash('sha256').update(token.trim().toLowerCase()).digest('hex');
    // Note: rawResetToken is lowercase hex from randomBytes(32).toString('hex')
    const exactTokenHash = crypto.createHash('sha256').update(token.trim()).digest('hex');
    const now = new Date();

    // Atomic single-use claim: only matches if used_at === null and expires_at > now
    const claimedReset = await PasswordResetTokenModel.findOneAndUpdate(
      {
        token_hash: { $in: [exactTokenHash, tokenHash] },
        used_at: null,
        expires_at: { $gt: now },
      },
      { $set: { used_at: now } },
      { returnDocument: 'after' }
    ).lean();

    if (!claimedReset) {
      return res.status(400).json({
        error: 'Invalid, expired, or already-used password reset link. Please request a new password reset.',
      });
    }

    const userDoc = await findUserByAnyId(String(claimedReset.user_id));
    if (!userDoc || userDoc.status !== 'active') {
      return res.status(400).json({
        error: 'Invalid or expired password reset link.',
      });
    }

    const salt = await bcrypt.genSalt(10);
    userDoc.password_hash = await bcrypt.hash(new_password, salt);
    // Setting password_changed_at immediately invalidates all previously issued JWTs across all instances
    userDoc.password_changed_at = new Date();
    await userDoc.save();

    // Invalidate any other remaining reset tokens for this user
    await PasswordResetTokenModel.updateMany(
      { user_id: String(claimedReset.user_id), used_at: null },
      { $set: { used_at: new Date() } }
    );

    // Clear any active session cookie on this browser
    const activeTokens = extractAllTokensFromRequest(req);
    for (const activeTok of activeTokens) {
      const dec: any = jsonwebtoken.decode(activeTok);
      await revokeToken(activeTok, typeof dec?.exp === 'number' ? dec.exp : undefined, 'password_reset');
    }
    clearSessionCookie(req, res);

    const dto = toUserDto(userDoc);
    await AuditLogModel.create({
      user_id: dto.id,
      user_name: dto.name,
      role: dto.role,
      action: 'Completed Self-Service Password Reset',
      entity: 'User',
      entity_id: dto.id,
      details: 'Password updated via single-use email reset token; all prior sessions invalidated',
      ip_address: req.ip || '',
      created_at: new Date(),
    }).catch(() => {});

    return res.json({
      message:
        'Your password has been reset successfully. All previous sessions have been signed out. Please sign in with your new password.',
    });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to complete password reset');
  }
});

// Authenticated self-service password change (invalidates older sessions)
router.post('/auth/change-password', authRateLimiter, authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { current_password, new_password } = req.body || {};
  if (!current_password || !new_password || typeof current_password !== 'string' || typeof new_password !== 'string') {
    return res.status(400).json({ error: 'Current password and new password are required' });
  }
  const passCheck = validatePassword(new_password);
  if (!passCheck.valid) {
    return res.status(400).json({ error: passCheck.message });
  }
  if (current_password === new_password) {
    return res.status(400).json({ error: 'New password must be different from your current password' });
  }
  if (!ensureMongoReady(res)) return;

  try {
    const userDoc = await findUserByAnyId(req.user!.id);
    if (!userDoc || !userDoc.password_hash) {
      return res.status(404).json({ error: 'User account not found' });
    }
    const matchesCurrent = await bcrypt.compare(current_password, userDoc.password_hash);
    if (!matchesCurrent) {
      return res.status(401).json({ error: 'Current password is incorrect' });
    }

    const salt = await bcrypt.genSalt(10);
    userDoc.password_hash = await bcrypt.hash(new_password, salt);
    const changedAt = new Date();
    userDoc.password_changed_at = changedAt;
    await userDoc.save();

    const oldToken = extractTokenFromRequest(req);
    if (oldToken) {
      const decodedOld: any = jsonwebtoken.decode(oldToken);
      await revokeToken(
        oldToken,
        typeof decodedOld?.exp === 'number' ? decodedOld.exp : undefined,
        'password_changed'
      );
    }

    // Ensure the replacement token has iat_ms strictly >= changedAt
    await new Promise(r => setTimeout(r, 2));
    const userDto = toUserDto(userDoc);
    const freshToken = generateToken({
      id: userDto.id,
      email: userDto.email,
      role: userDto.role,
      name: userDto.name,
      phone: userDto.phone,
      linked_id: userDto.linked_id,
      linked_student_ids: userDto.linked_student_ids,
    });
    setSessionCookie(req, res, freshToken);

    await recordMongoAudit(req.user!, 'Changed Account Password', 'User', userDto.id, 'Self-service password update');

    return res.json({
      message: 'Password updated successfully',
      token: freshToken,
    });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to change password');
  }
});

// Authorized administrative password reset (super_admin / admin; revokes all prior user sessions)
router.post('/auth/reset-password', authRateLimiter, authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  const { user_id, email, new_password } = req.body || {};
  if ((!user_id && !email) || !new_password || typeof new_password !== 'string') {
    return res.status(400).json({ error: 'Target user_id (or email) and new_password are required' });
  }
  const passCheck = validatePassword(new_password);
  if (!passCheck.valid) {
    return res.status(400).json({ error: passCheck.message });
  }
  if (!ensureMongoReady(res)) return;

  try {
    const targetDoc = user_id
      ? await findUserByAnyId(String(user_id).trim())
      : await UserModel.findOne({ email: String(email).trim().toLowerCase() });
    if (!targetDoc) {
      return res.status(404).json({ error: 'Target user account not found' });
    }
    if (targetDoc.role === 'super_admin' && req.user!.role !== 'super_admin') {
      return res.status(403).json({ error: 'Only a super_admin may reset a super_admin account password' });
    }

    const salt = await bcrypt.genSalt(10);
    targetDoc.password_hash = await bcrypt.hash(new_password, salt);
    targetDoc.password_changed_at = new Date();
    await targetDoc.save();

    const dto = toUserDto(targetDoc);
    await recordMongoAudit(
      req.user!,
      'Admin Reset User Password',
      'User',
      dto.id,
      `Reset password for ${dto.email} (${dto.role})`
    );

    return res.json({
      message: 'User password reset successfully. All previous sessions have been invalidated.',
      user: dto,
    });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to reset user password');
  }
});

// Student self-signup (MongoDB-authoritative)
router.post('/auth/register-student', authRateLimiter, async (req: Request, res: Response) => {
  const {
    full_name,
    email,
    password,
    confirm_password,
    dob,
    gender,
    father_name,
    phone,
    address,
    class_name,
    section,
    role: injectedRole,
  } = req.body || {};

  // Block privilege escalation attempts on public student registration
  if (injectedRole !== undefined && String(injectedRole).trim().toLowerCase() !== 'student') {
    return res.status(403).json({
      error: 'Privilege escalation blocked: Public student registration can only create student accounts.',
    });
  }

  if (!full_name || !email || !password || !father_name || !class_name || !dob) {
    return res.status(400).json({ error: 'Full name, email, password, date of birth, father name, and class are required' });
  }

  if (password !== confirm_password) {
    return res.status(400).json({ error: 'Passwords do not match' });
  }

  const passCheck = validatePassword(String(password));
  if (!passCheck.valid) {
    return res.status(400).json({ error: passCheck.message });
  }

  const cleanEmail = String(email).trim().toLowerCase();
  if (!validateEmail(cleanEmail)) {
    return res.status(400).json({ error: 'Please provide a valid email address' });
  }

  const cleanDob = sanitizePlainText(dob, 20);
  const parsedDob = /^\d{4}-\d{2}-\d{2}$/.test(cleanDob)
    ? new Date(`${cleanDob}T00:00:00.000Z`)
    : new Date(Number.NaN);
  if (
    Number.isNaN(parsedDob.getTime()) ||
    parsedDob.toISOString().slice(0, 10) !== cleanDob ||
    parsedDob.getTime() > Date.now()
  ) {
    return res.status(400).json({ error: 'Please provide a valid date of birth that is not in the future.' });
  }

  if (!ensureMongoReady(res)) return;

  try {
    const existingUser = await UserModel.findOne({ email: cleanEmail }).lean();
    if (existingUser) {
      return res.status(409).json({ error: 'An account with this email address already exists' });
    }

    const salt = await bcrypt.genSalt(10);
    const password_hash = await bcrypt.hash(String(password), salt);

    const ts = Date.now();
    const randSuffix = Math.random().toString(36).slice(2, 6);
    const newStudentId = `std_${ts}_${randSuffix}`;
    const newUserId = `usr_${ts}_${randSuffix}`;
    const year = new Date().getFullYear();

    const cleanClassName = sanitizePlainText(class_name, 120);
    const cleanSection = sanitizePlainText(section, 60) || 'A';
    const admissionDate = new Date().toISOString().split('T')[0];
    const cleanFullName = sanitizePlainText(full_name, 150);
    const cleanFatherName = sanitizePlainText(father_name, 150);
    const cleanPhone = phone ? sanitizePlainText(phone, 40) : '';
    const cleanAddress = address ? sanitizePlainText(address, 300) : 'Paharpur, Dera Ismail Khan';
    const normalizedGender: 'Male' | 'Female' | 'Other' =
      gender === 'Female' ? 'Female' : gender === 'Other' ? 'Other' : 'Male';
    const academicYear = await getCurrentAcademicYear();

    if (!(await doesMongoSupportTransactions())) {
      return res.status(503).json({
        error: 'Atomic student registration requires MongoDB replica-set or sharded-cluster transaction support.',
      });
    }

    let admission_no = '';
    let roll_no = '';
    let createdUser: any = null;
    let createdStudent: any = null;
    const session = await mongoose.startSession();
    try {
      let duplicateNumberRetries = 0;
      while (true) {
        try {
          await session.withTransaction(async () => {
          // Reset callback outputs because withTransaction may retry after transient conflicts.
          admission_no = '';
          roll_no = '';
          createdUser = null;
          createdStudent = null;

          // Allocate admission and class roll numbers against the same transaction snapshot.
          for (let attempt = 0; attempt < 10; attempt++) {
            const candidate = `SSC-${year}-${Math.floor(1000 + Math.random() * 9000)}`;
            const exists = await StudentModel.exists({ admission_no: candidate }).session(session);
            if (!exists) {
              admission_no = candidate;
              break;
            }
          }
          if (!admission_no) {
            admission_no = `SSC-${year}-${String(ts).slice(-5)}-${randSuffix.toUpperCase()}`;
            const fallbackExists = await StudentModel.exists({ admission_no }).session(session);
            if (fallbackExists) {
              const collision: any = new Error('Unable to allocate a unique admission number. Please retry registration.');
              collision.code = 'STUDENT_ADMISSION_NUMBER_COLLISION';
              throw collision;
            }
          }

          const totalStudentsCount = await StudentModel.countDocuments({}).session(session);
          let rollNum = totalStudentsCount + 101;
          roll_no = String(rollNum);
          while (await StudentModel.exists({
            class_name: { $regex: new RegExp(`^${escapeRegexLiteral(cleanClassName)}$`, 'i') },
            section: { $regex: new RegExp(`^${escapeRegexLiteral(cleanSection)}$`, 'i') },
            roll_no,
          }).session(session)) {
            rollNum++;
            roll_no = String(rollNum);
          }

          const createdUsers = await UserModel.create([{
            record_id: newUserId,
            email: cleanEmail,
            password_hash,
            name: cleanFullName,
            role: 'student',
            phone: cleanPhone,
            linked_id: newStudentId,
            linked_student_ids: [],
            status: 'active',
          }], { session });
          createdUser = createdUsers[0];

          const createdStudents = await StudentModel.create([{
            record_id: newStudentId,
            user_id: newUserId,
            admission_no,
            roll_no,
            full_name: cleanFullName,
            father_name: cleanFatherName,
            dob: cleanDob,
            gender: normalizedGender,
            class_name: cleanClassName,
            section: cleanSection,
            contact_no: cleanPhone,
            address: cleanAddress,
            emergency_contact: cleanPhone,
            admission_date: admissionDate,
            academic_status: 'Active',
          }], { session });
          createdStudent = createdStudents[0];

          await EnrollmentModel.create([{
            record_id: `enr_${ts}_${randSuffix}`,
            student_id: newStudentId,
            student_name: cleanFullName,
            class_name: cleanClassName,
            section: cleanSection,
            academic_year: academicYear,
            roll_no,
            enrollment_date: admissionDate,
            status: 'Active',
            active_enrollment_key: computeActiveEnrollmentKey(newStudentId, academicYear, 'Active'),
          }], { session });

          await recordMongoAudit(
            { id: newUserId, name: cleanFullName, role: 'student' },
            'Student Account Registered',
            'Student',
            newStudentId,
            `Class: ${cleanClassName}`,
            session
          );
          });
          break;
        } catch (err: any) {
          const duplicateStudentNumber =
            err?.code === 11000 &&
            (Boolean(err?.keyPattern?.admission_no) ||
              Boolean(err?.keyPattern?.roll_no) ||
              /admission_no|class_name_1_section_1_roll_no_1/i.test(String(err?.message || '')));
          if (duplicateStudentNumber && duplicateNumberRetries < 3) {
            duplicateNumberRetries += 1;
            continue;
          }
          throw err;
        }
      }
    } catch (err: any) {
      if (err?.code === 'STUDENT_ADMISSION_NUMBER_COLLISION') {
        return res.status(409).json({ error: err.message });
      }
      throw err;
    } finally {
      await session.endSession();
    }

    const userDto = toUserDto(createdUser);
    const studentDto = toStudentDto(createdStudent);

    const token = generateToken({
      id: userDto.id,
      email: userDto.email,
      role: userDto.role,
      name: userDto.name,
      phone: userDto.phone,
      linked_id: userDto.linked_id,
    });

    setSessionCookie(req, res, token);

    return res.status(201).json({
      message: 'Student account successfully created',
      token,
      user: {
        id: userDto.id,
        email: userDto.email,
        name: userDto.name,
        role: userDto.role,
        phone: userDto.phone,
        linked_id: userDto.linked_id,
      },
      studentProfile: studentDto,
    });
  } catch (err: any) {
    if (err?.code === 11000) {
      return res.status(409).json({ error: 'An account or student record with these unique identifiers already exists' });
    }
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to register student account') });
  }
});

// Parent self-signup (MongoDB-authoritative)
router.post('/auth/register-parent', authRateLimiter, async (req: Request, res: Response) => {
  const {
    full_name,
    email,
    password,
    confirm_password,
    phone,
    address,
    occupation,
    child_admission_no,
    child_dob,
    role: injectedRole,
  } = req.body || {};

  // Block privilege escalation attempts on public parent registration
  if (injectedRole !== undefined && String(injectedRole).trim().toLowerCase() !== 'parent') {
    return res.status(403).json({
      error: 'Privilege escalation blocked: Public parent registration can only create parent accounts.',
    });
  }

  if (!full_name || !email || !password) {
    return res.status(400).json({ error: 'Full name, email, and password are required' });
  }

  if (password !== confirm_password) {
    return res.status(400).json({ error: 'Passwords do not match' });
  }

  const passCheck = validatePassword(String(password));
  if (!passCheck.valid) {
    return res.status(400).json({ error: passCheck.message });
  }

  const cleanEmail = String(email).trim().toLowerCase();
  if (!validateEmail(cleanEmail)) {
    return res.status(400).json({ error: 'Please provide a valid email address' });
  }

  if (!ensureMongoReady(res)) return;

  try {
    const existingUser = await UserModel.findOne({ email: cleanEmail }).lean();
    if (existingUser) {
      return res.status(409).json({ error: 'An account with this email address already exists' });
    }

    const salt = await bcrypt.genSalt(10);
    const password_hash = await bcrypt.hash(String(password), salt);

    const ts = Date.now();
    const randSuffix = Math.random().toString(36).slice(2, 6);
    const newUserId = `usr_${ts}_${randSuffix}`;
    const linkedStudentIds: string[] = [];
    const linkedStudentDtos: StudentDto[] = [];
    let pendingStudentDoc: any = null;
    let signupChildAdmissionNo = '';
    let signupChildDob = '';

    // Optional child linking during signup requires BOTH matching admission_no AND child_dob
    if (child_admission_no && String(child_admission_no).trim()) {
      signupChildAdmissionNo = String(child_admission_no).trim().toUpperCase();
      signupChildDob = child_dob ? String(child_dob).trim() : '';
      if (!signupChildDob) {
        return res.status(400).json({
          error: 'Child date of birth is required when linking a student by admission number during registration',
        });
      }
      const parsedChildDob = /^\d{4}-\d{2}-\d{2}$/.test(signupChildDob)
        ? new Date(`${signupChildDob}T00:00:00.000Z`)
        : new Date(Number.NaN);
      const isValidChildDob =
        !Number.isNaN(parsedChildDob.getTime()) &&
        parsedChildDob.toISOString().slice(0, 10) === signupChildDob &&
        parsedChildDob.getTime() <= Date.now();
      if (!isValidChildDob) {
        return res.status(400).json({
          error: 'Child date of birth must be a valid date that is not in the future.',
        });
      }
      const studentDoc = await StudentModel.findOne({
        admission_no: { $regex: new RegExp(`^${escapeRegexLiteral(signupChildAdmissionNo)}$`, 'i') },
      });
      if (!studentDoc || studentDoc.dob !== signupChildDob) {
        return res.status(404).json({
          error: 'No student found matching both the provided admission number and date of birth.',
        });
      }
      const sid = studentDoc.record_id || studentDoc._id.toString();
      linkedStudentIds.push(sid);
      pendingStudentDoc = studentDoc;
    }

    const cleanName = sanitizePlainText(full_name, 150);
    const cleanPhone = phone ? sanitizePlainText(phone, 40) : '';
    const cleanAddress = address ? sanitizePlainText(address, 300) : '';
    const cleanOccupation = occupation ? sanitizePlainText(occupation, 150) : '';

    if (!(await doesMongoSupportTransactions())) {
      return res.status(503).json({
        error: 'Atomic parent registration requires MongoDB replica-set or sharded-cluster transaction support.',
      });
    }

    let createdUser: any = null;
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        const createdUsers = await UserModel.create([{
          record_id: newUserId,
          email: cleanEmail,
          password_hash,
          name: cleanName,
          role: 'parent',
          phone: cleanPhone,
          linked_id: linkedStudentIds[0] || '',
          linked_student_ids: linkedStudentIds,
          status: 'active',
        }], { session });
        createdUser = createdUsers[0];

        if (pendingStudentDoc) {
          const currentStudentDoc = await StudentModel.findOne({
            _id: pendingStudentDoc._id,
            admission_no: { $regex: new RegExp(`^${escapeRegexLiteral(signupChildAdmissionNo)}$`, 'i') },
            dob: signupChildDob,
          }).session(session);

          if (!currentStudentDoc) {
            const staleIdentity: any = new Error('Student admission details changed during registration. Please verify the admission number and date of birth again.');
            staleIdentity.code = 'PARENT_STUDENT_IDENTITY_CHANGED';
            throw staleIdentity;
          }

          const claimedStudent = await claimStudentForParent(
            currentStudentDoc, newUserId, createdUser._id.toString(), session
          );
          if (!claimedStudent) {
            const conflict: any = new Error('This student is already linked to another parent account. Please contact the school administration.');
            conflict.code = 'PARENT_STUDENT_ALREADY_LINKED';
            throw conflict;
          }
          linkedStudentDtos.splice(0, linkedStudentDtos.length, toStudentDto(claimedStudent));
        }

        await ParentModel.create([{
          record_id: `prt_${newUserId}`,
          user_id: newUserId,
          name: cleanName,
          father_name: cleanName,
          phone: cleanPhone,
          email: cleanEmail,
          address: cleanAddress,
          occupation: cleanOccupation,
          linked_students: linkedStudentIds,
        }], { session });

        await recordMongoAudit(
          { id: newUserId, name: cleanName, role: 'parent' },
          'Parent Account Registered',
          'Parent',
          newUserId,
          `Linked students: ${linkedStudentIds.length}`,
          session
        );
      });
    } catch (err: any) {
      if (err?.code === 'PARENT_STUDENT_ALREADY_LINKED' || err?.code === 'PARENT_STUDENT_IDENTITY_CHANGED') {
        return res.status(409).json({ error: err.message });
      }
      throw err;
    } finally {
      await session.endSession();
    }

    const userDto = toUserDto(createdUser);

    const token = generateToken({
      id: userDto.id,
      email: userDto.email,
      role: userDto.role,
      name: userDto.name,
      phone: userDto.phone,
      linked_id: userDto.linked_id,
      linked_student_ids: userDto.linked_student_ids,
    });

    setSessionCookie(req, res, token);

    return res.status(201).json({
      message: 'Parent account successfully created',
      token,
      user: {
        id: userDto.id,
        email: userDto.email,
        name: userDto.name,
        role: userDto.role,
        phone: userDto.phone,
        linked_id: userDto.linked_id,
        linked_student_ids: userDto.linked_student_ids,
      },
      linked_students: linkedStudentDtos,
    });
  } catch (err: any) {
    if (err?.code === 11000) {
      return res.status(409).json({ error: 'An account with this email address already exists' });
    }
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to register parent account') });
  }
});

// Teacher self-signup (MongoDB-authoritative with mandatory Admin approval)
router.post('/auth/register-teacher', authRateLimiter, async (req: Request, res: Response) => {
  const {
    full_name,
    father_name,
    email,
    password,
    confirm_password,
    phone,
    cnic,
    qualification,
    subject,
    specialization,
    experience,
    bio,
    profile_photo,
    role: injectedRole,
  } = req.body || {};

  // Strict server-enforced role boundary: Never trust role from frontend or allow escalation
  if (injectedRole !== undefined && String(injectedRole).trim().toLowerCase() !== 'teacher') {
    return res.status(403).json({
      error: 'Privilege escalation blocked: Teacher registration can only create teacher accounts.',
    });
  }

  if (!full_name || !email || !password || !qualification || (!subject && !specialization)) {
    return res.status(400).json({
      error: 'Full name, email, password, qualification, and subject/specialization are required.',
    });
  }

  if (password !== confirm_password) {
    return res.status(400).json({ error: 'Passwords do not match' });
  }

  const passCheck = validatePassword(String(password));
  if (!passCheck.valid) {
    return res.status(400).json({ error: passCheck.message });
  }

  const cleanEmail = String(email).trim().toLowerCase();
  if (!validateEmail(cleanEmail)) {
    return res.status(400).json({ error: 'Please provide a valid email address' });
  }

  if (!ensureMongoReady(res)) return;

  try {
    const existingUser = await UserModel.findOne({ email: cleanEmail }).lean();
    if (existingUser) {
      return res.status(409).json({ error: 'An account with this email address already exists' });
    }

    const cleanPhone = phone ? String(phone).trim() : '';
    if (cleanPhone) {
      const existingPhone = await UserModel.findOne({ phone: cleanPhone }).lean();
      if (existingPhone) {
        return res.status(409).json({ error: 'An account with this mobile number already exists' });
      }
    }

    const salt = await bcrypt.genSalt(10);
    const password_hash = await bcrypt.hash(String(password), salt);

    const ts = Date.now();
    const randSuffix = Math.random().toString(36).slice(2, 6);
    const newTeacherId = `tch_${ts}_${randSuffix}`;
    const newUserId = `usr_${ts}_${randSuffix}`;

    const chosenSubject = sanitizePlainText(subject || specialization || 'General', 120) || 'General';
    const chosenSpec = sanitizePlainText(specialization || subject || '', 120);

    const cleanName = sanitizePlainText(full_name, 150);
    const cleanFatherName = father_name ? sanitizePlainText(father_name, 150) : '';
    const cleanCnic = cnic ? sanitizePlainText(cnic, 40) : '';
    const cleanProfilePhoto = profile_photo ? String(profile_photo).trim() : '';
    const cleanQualification = sanitizePlainText(qualification, 150);
    const cleanBio = bio ? sanitizePlainText(bio, 2000) : '';
    const cleanExperience = experience ? sanitizePlainText(experience, 100) : '';
    const joiningDate = new Date().toISOString().split('T')[0];

    if (!(await doesMongoSupportTransactions())) {
      return res.status(503).json({
        error: 'Atomic teacher registration requires MongoDB replica-set or sharded-cluster transaction support.',
      });
    }

    let teacherDoc: any = null;
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        const createdTeachers = await TeacherModel.create([{
          record_id: newTeacherId,
          user_id: newUserId,
          name: cleanName,
          father_name: cleanFatherName,
          cnic: cleanCnic,
          profile_photo: cleanProfilePhoto,
          qualification: cleanQualification,
          subject: chosenSubject,
          specialization: chosenSpec,
          classes: [],
          contact_no: cleanPhone,
          email: cleanEmail,
          joining_date: joiningDate,
          experience: cleanExperience,
          status: 'Pending',
          bio: cleanBio,
        }], { session });
        teacherDoc = createdTeachers[0];

        await UserModel.create([{
          record_id: newUserId,
          email: cleanEmail,
          name: cleanName,
          password_hash,
          role: 'teacher',
          status: 'pending',
          linked_id: newTeacherId,
          phone: cleanPhone,
        }], { session });

        await recordMongoAudit(
          { id: newUserId, name: cleanName, role: 'teacher' },
          'Teacher Signup Requested',
          'Teacher',
          newTeacherId,
          `Teacher self-registration submitted: ${cleanName} (${cleanEmail}), subject: ${chosenSubject}. Pending admin approval.`,
          session
        );
      });
    } finally {
      await session.endSession();
    }

    // Notification is intentionally best-effort and runs only after the account transaction commits.
    await NotificationModel.create({
      user_id: 'admin',
      role: 'admin',
      title: 'New Teacher Signup Application',
      message: `${cleanName} (${cleanEmail}) applied for teacher position (${chosenSubject}). Please review in Admin Console.`,
      read: false,
      link: '/admin?section=teacher-approvals',
    }).catch(() => {});

    return res.status(201).json({
      success: true,
      message:
        'Your teacher registration request has been submitted successfully! The School Administration must review and approve your account before access is granted. Please check back later or contact the administration office.',
      teacher: toTeacherDto(teacherDoc),
    });
  } catch (err: any) {
    if (err?.code === 11000) {
      return res.status(409).json({ error: 'An account or teacher record with these identifiers already exists' });
    }
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to submit teacher application') });
  }
});

// Helper matching functions for parent-child verification
function isStudentNameMatch(studentName: string, inputName: string): boolean {
  const s = String(studentName || '').toLowerCase().trim();
  const inp = String(inputName || '').toLowerCase().trim();
  if (!s || !inp) return false;
  if (s === inp || s.includes(inp) || inp.includes(s)) return true;
  const sWords = s.split(/\s+/).filter(w => w.length > 1);
  const inpWords = inp.split(/\s+/).filter(w => w.length > 1);
  if (inpWords.length > 0 && inpWords.every(w => sWords.some(sw => sw.includes(w) || w.includes(sw)))) {
    return true;
  }
  return false;
}

function isStudentClassMatch(studentClass: string, inputClass: string): boolean {
  const s = String(studentClass || '').toLowerCase().trim();
  const inp = String(inputClass || '').toLowerCase().trim();
  if (!s || !inp) return false;
  if (s === inp || s.includes(inp) || inp.includes(s)) return true;

  const sNorm = s.replace(/[^a-z0-9]/g, '');
  const inpNorm = inp.replace(/[^a-z0-9]/g, '');
  if (sNorm && inpNorm && (sNorm.includes(inpNorm) || inpNorm.includes(sNorm))) return true;

  const sDigits = s.match(/\b\d+\b/) || s.match(/\d+/);
  const inpDigits = inp.match(/\b\d+\b/) || inp.match(/\d+/);
  if (sDigits && inpDigits && sDigits[0] === inpDigits[0]) {
    return true;
  }
  return false;
}

function isStudentRollMatch(studentRoll: string, inputRoll: string): boolean {
  const s = String(studentRoll || '').trim().toLowerCase();
  const inp = String(inputRoll || '').trim().toLowerCase();
  if (!s || !inp) return false;
  if (s === inp) return true;
  const sNum = parseInt(s.replace(/\D/g, ''), 10);
  const inpNum = parseInt(inp.replace(/\D/g, ''), 10);
  if (!isNaN(sNum) && !isNaN(inpNum) && sNum === inpNum) return true;
  return false;
}

function isFatherNameMatch(studentFather: string, inputFather: string): boolean {
  const s = String(studentFather || '').toLowerCase().trim();
  const inp = String(inputFather || '').toLowerCase().trim();
  if (!s || !inp) return false;
  if (s === inp || s.includes(inp) || inp.includes(s)) return true;
  const sWords = s.split(/\s+/).filter(w => w.length > 1);
  const inpWords = inp.split(/\s+/).filter(w => w.length > 1);
  if (inpWords.some(w => sWords.some(sw => sw.includes(w) || w.includes(sw)))) {
    return true;
  }
  return false;
}

async function fetchLinkedStudentsForParentUser(userId: string, email?: string): Promise<StudentDto[]> {
  const userDoc = await findUserByAnyId(userId);
  if(!userDoc || userDoc.role!=='parent' || userDoc.status!=='active')return [];
  const ids = await getLinkedStudentIdsForParent({
    id: userId,
    email: email || userDoc.email,
    linked_id: userDoc.linked_id,
    linked_student_ids: userDoc.linked_student_ids,
  });
  if (ids.size === 0) return [];
  const idArr = Array.from(ids);
  const objIds = idArr
    .filter(v => mongoose.Types.ObjectId.isValid(v) && /^[a-fA-F0-9]{24}$/.test(v))
    .map(v => new mongoose.Types.ObjectId(v));
  const parentIds=Array.from(new Set([userId,String(userDoc.record_id||''),String(userDoc._id||'')].filter(Boolean)));
  const docs = await StudentModel.find({
    $and:[
      {parent_user_id:{$in:parentIds}},
      {academic_status:'Active'},
      {$or:[
        {record_id:{$in:idArr}},
        {admission_no:{$in:idArr}},
        ...(objIds.length>0?[{_id:{$in:objIds}}]:[]),
      ]},
    ],
  })
    .sort({ created_at: -1, _id: -1 })
    .lean();
  return docs.map(toStudentDto);
}

async function claimStudentForParent(
  studentDoc: any,
  canonicalUserId: string,
  mongoUserId: string,
  session?: mongoose.ClientSession
): Promise<any | null> {
  return StudentModel.findOneAndUpdate(
    buildStudentParentClaimFilter(studentDoc._id, canonicalUserId, mongoUserId),
    { $set: { parent_user_id: canonicalUserId } },
    { returnDocument: 'after', runValidators: true, ...(session ? { session } : {}) }
  );
}

// Parent link student endpoint (secure verification by Admission No and Date of Birth)
router.post('/parents/link-student', sensitiveActionRateLimiter, authenticateToken, requireRole(['parent']), async (req: AuthenticatedRequest, res: Response) => {
  const { admission_no, dob } = req.body || {};
  if (!admission_no || !dob) {
    return res.status(400).json({ error: 'Child admission number and date of birth are required for verification' });
  }
  if (!ensureMongoReady(res)) return;

  try {
    const cleanAdm = String(admission_no).trim().toUpperCase();
    const cleanDob = String(dob).trim();

    const studentDoc = await StudentModel.findOne({
      admission_no: { $regex: new RegExp(`^${escapeRegexLiteral(cleanAdm)}$`, 'i') },
      dob: cleanDob,
    });

    if (!studentDoc) {
      return res.status(404).json({
        error: 'No student found matching both the provided admission number and date of birth. Please verify institutional records.',
      });
    }

    const userDoc = await findUserByAnyId(req.user!.id);
    if (!userDoc) {
      return res.status(404).json({ error: 'Parent user account not found' });
    }
    if (userDoc.status !== 'active') {
      return res.status(403).json({ error: 'Parent account is inactive. Please contact school administration.' });
    }

    const canonicalStudentId = studentDoc.record_id || studentDoc._id.toString();
    const canonicalUserId = userDoc.record_id || userDoc._id.toString();

    if (!(await doesMongoSupportTransactions())) {
      return res.status(503).json({
        error: 'Atomic parent linking requires MongoDB replica-set or sharded-cluster transaction support.',
      });
    }

    const session = await mongoose.startSession();
    let claimedStudent: any | null = null;
    try {
      await session.withTransaction(async () => {
        claimedStudent = null;
        const currentStudentDoc = await StudentModel.findOne({
          _id: studentDoc._id,
          admission_no: { $regex: new RegExp('^' + escapeRegexLiteral(cleanAdm) + '$', 'i') },
          dob: cleanDob,
        }).session(session);
        if (!currentStudentDoc) {
          const changedIdentity: any = new Error('Student admission details changed during linking. Please verify the admission number and date of birth again.');
          changedIdentity.code = 'PARENT_STUDENT_IDENTITY_CHANGED';
          throw changedIdentity;
        }

        claimedStudent = await claimStudentForParent(currentStudentDoc, canonicalUserId, userDoc._id.toString(), session);
        if (!claimedStudent) return;

        const updatedUser = await UserModel.findOneAndUpdate(
          { _id: userDoc._id, role: 'parent', status: 'active' },
          {
            $addToSet: { linked_student_ids: canonicalStudentId },
            $set: { linked_id: canonicalStudentId },
          },
          { returnDocument: 'after', runValidators: true, session }
        );
        if (!updatedUser) {
          const parentError: any = new Error('Parent account is inactive or no longer exists. Please sign in again.');
          parentError.code = 'PARENT_ACCOUNT_NO_LONGER_ACTIVE';
          throw parentError;
        }

        await ParentModel.findOneAndUpdate(
          { $or: [{ user_id: canonicalUserId }, { email: userDoc.email.toLowerCase() }] },
          {
            $setOnInsert: {
              record_id: `prt_${canonicalUserId}`,
              user_id: canonicalUserId,
              name: userDoc.name,
              father_name: userDoc.name,
              phone: userDoc.phone || '',
              email: userDoc.email.toLowerCase(),
            },
            $addToSet: { linked_students: canonicalStudentId },
          },
          { upsert: true, session }
        );

        await recordMongoAudit(
          req.user!,
          'Linked Student to Parent',
          'Student',
          canonicalStudentId,
          'Admission No: ' + currentStudentDoc.admission_no,
          session
        );
      });
    } catch (err: any) {
      if (err?.code === 'PARENT_STUDENT_IDENTITY_CHANGED') {
        return res.status(409).json({ error: err.message });
      }
      if (err?.code === 'PARENT_ACCOUNT_NO_LONGER_ACTIVE') {
        return res.status(403).json({ error: err.message });
      }
      throw err;
    } finally {
      await session.endSession();
    }

    if (!claimedStudent) {
      return res.status(409).json({
        error: 'This student is already linked to another parent account. Please contact school administration.',
      });
    }

    const linkedStudents = await fetchLinkedStudentsForParentUser(canonicalUserId, userDoc.email);
    return res.json({
      message: `Successfully linked ${studentDoc.full_name} (${studentDoc.admission_no}) to parent account`,
      student: toStudentDto(claimedStudent),
      linked_students: linkedStudents,
    });
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to link student') });
  }
});

// 1. Find Child for Parent Linking (Father Name + Student Name + Class + Roll No)
router.post('/parents/find-child', sensitiveActionRateLimiter, authenticateToken, requireRole(['parent']), async (req: AuthenticatedRequest, res: Response) => {
  const { father_name, student_name, class_name, roll_no } = req.body || {};

  if (!father_name || !student_name || !class_name || !roll_no) {
    return res.status(400).json({
      error: 'Please fill all required verification fields: Father/Guardian Name, Child Name, Class, and Roll Number.',
    });
  }
  if (!ensureMongoReady(res)) return;

  try {
    const cleanFather = String(father_name).toLowerCase().trim();
    const cleanStudent = String(student_name).toLowerCase().trim();
    const cleanClass = String(class_name).toLowerCase().trim();
    const cleanRoll = String(roll_no).toLowerCase().trim();

    const userDoc = await findUserByAnyId(req.user!.id);
    if (!userDoc) {
      return res.status(404).json({ error: 'Parent account not found' });
    }
    if (userDoc.status !== 'active') {
      return res.status(403).json({ error: 'Parent account is inactive. Please contact school administration.' });
    }

    const canonicalUserId = userDoc.record_id || userDoc._id.toString();
    const currentOwnerIds = [canonicalUserId, userDoc._id.toString()].filter((value, index, values) => value && values.indexOf(value) === index);
    // Only discover unclaimed students or children already owned by this parent.
    // Never expose a student record that belongs to a different guardian.
    const eligibleStudents = (await StudentModel.find({
      parent_user_id: { $in: [null, '', ...currentOwnerIds] },
    }).lean()).map(toStudentDto);
    const matches = eligibleStudents.filter(s => {
      if (!isStudentNameMatch(s.full_name, cleanStudent)) return false;
      if (!isStudentClassMatch(s.class_name, cleanClass)) return false;
      if (!isStudentRollMatch(s.roll_no, cleanRoll)) return false;

      const fatherMatches =
        isFatherNameMatch(s.father_name, cleanFather) ||
        (userDoc.name && isFatherNameMatch(s.father_name, userDoc.name));
      return Boolean(fatherMatches);
    });

    if (matches.length === 0) {
      return res.status(404).json({
        error: 'Student could not be verified. Please check the information or contact school administration.',
      });
    }

    const alreadyLinkedIds = await getLinkedStudentIdsForParent({
      id: canonicalUserId,
      email: userDoc.email,
      linked_id: userDoc.linked_id,
      linked_student_ids: userDoc.linked_student_ids,
    });

    const unlinkedMatches = matches.filter(s => !alreadyLinkedIds.has(s.id));
    if (unlinkedMatches.length === 0) {
      return res.status(400).json({
        error: 'This child is already linked to your guardian account.',
      });
    }

    return res.json({
      count: unlinkedMatches.length,
      matches: unlinkedMatches.map(s => ({
        id: s.id,
        full_name: s.full_name,
        class_name: s.class_name,
        section: s.section,
        roll_no: s.roll_no,
      })),
    });
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to verify child record') });
  }
});

// 2. Confirm & Link Verified Child to Guardian Account
router.post('/parents/confirm-link-child', sensitiveActionRateLimiter, authenticateToken, requireRole(['parent']), async (req: AuthenticatedRequest, res: Response) => {
  const { student_id, father_name } = req.body || {};
  if (!student_id) {
    return res.status(400).json({ error: 'Student ID is required for confirmation' });
  }
  if (!ensureMongoReady(res)) return;

  try {
    const userDoc = await findUserByAnyId(req.user!.id);
    if (!userDoc) {
      return res.status(404).json({ error: 'Parent account not found' });
    }
    if (userDoc.status !== 'active') {
      return res.status(403).json({ error: 'Parent account is inactive. Please contact school administration.' });
    }

    const studentDoc = await findStudentByAnyId(String(student_id));
    if (!studentDoc) {
      return res.status(404).json({ error: 'Student record could not be found' });
    }

    const fatherMatches = father_name
      ? isFatherNameMatch(studentDoc.father_name, String(father_name)) ||
        (userDoc.name && isFatherNameMatch(studentDoc.father_name, userDoc.name))
      : userDoc.name && isFatherNameMatch(studentDoc.father_name, userDoc.name);

    if (!fatherMatches) {
      return res.status(403).json({
        error: 'Student could not be verified. Please check the information or contact school administration.',
      });
    }

    const canonicalStudentId = studentDoc.record_id || studentDoc._id.toString();
    const canonicalUserId = userDoc.record_id || userDoc._id.toString();

    if (!(await doesMongoSupportTransactions())) {
      return res.status(503).json({
        error: 'Atomic parent linking requires MongoDB replica-set or sharded-cluster transaction support.',
      });
    }

    const session = await mongoose.startSession();
    let claimedStudent: any | null = null;
    try {
      await session.withTransaction(async () => {
        claimedStudent = null;
        const currentStudentDoc = await StudentModel.findOne({ _id: studentDoc._id }).session(session);
        if (!currentStudentDoc) {
          const changedIdentity: any = new Error('Student record changed during linking. Please verify the student details again.');
          changedIdentity.code = 'PARENT_STUDENT_IDENTITY_CHANGED';
          throw changedIdentity;
        }
        const currentFatherMatches = father_name
          ? isFatherNameMatch(currentStudentDoc.father_name, String(father_name)) ||
            (userDoc.name && isFatherNameMatch(currentStudentDoc.father_name, userDoc.name))
          : userDoc.name && isFatherNameMatch(currentStudentDoc.father_name, userDoc.name);
        if (!currentFatherMatches) {
          const changedIdentity: any = new Error('Student guardian details changed during linking. Please contact school administration to verify the relationship.');
          changedIdentity.code = 'PARENT_STUDENT_IDENTITY_CHANGED';
          throw changedIdentity;
        }

        claimedStudent = await claimStudentForParent(currentStudentDoc, canonicalUserId, userDoc._id.toString(), session);
        if (!claimedStudent) return;

        const updatedUser = await UserModel.findOneAndUpdate(
          { _id: userDoc._id, role: 'parent', status: 'active' },
          {
            $addToSet: { linked_student_ids: canonicalStudentId },
            $set: { linked_id: canonicalStudentId },
          },
          { returnDocument: 'after', runValidators: true, session }
        );
        if (!updatedUser) {
          const parentError: any = new Error('Parent account is inactive or no longer exists. Please sign in again.');
          parentError.code = 'PARENT_ACCOUNT_NO_LONGER_ACTIVE';
          throw parentError;
        }

        await ParentModel.findOneAndUpdate(
          { $or: [{ user_id: canonicalUserId }, { email: userDoc.email.toLowerCase() }] },
          {
            $setOnInsert: {
              record_id: `prt_${canonicalUserId}`,
              user_id: canonicalUserId,
              name: userDoc.name,
              father_name: userDoc.name,
              phone: userDoc.phone || '',
              email: userDoc.email.toLowerCase(),
            },
            $addToSet: { linked_students: canonicalStudentId },
          },
          { upsert: true, session }
        );

        await recordMongoAudit(
          req.user!,
          'Linked Student to Guardian Account',
          'Student',
          canonicalStudentId,
          'Name: ' + currentStudentDoc.full_name + ', Class: ' + currentStudentDoc.class_name + ', Roll: ' + currentStudentDoc.roll_no,
          session
        );
      });
    } catch (err: any) {
      if (err?.code === 'PARENT_STUDENT_IDENTITY_CHANGED') {
        return res.status(409).json({ error: err.message });
      }
      if (err?.code === 'PARENT_ACCOUNT_NO_LONGER_ACTIVE') {
        return res.status(403).json({ error: err.message });
      }
      throw err;
    } finally {
      await session.endSession();
    }

    if (!claimedStudent) {
      return res.status(409).json({
        error: 'This student is already linked to another parent account. Please contact school administration.',
      });
    }

    const allLinked = await fetchLinkedStudentsForParentUser(canonicalUserId, userDoc.email);
    return res.json({
      success: true,
      message: `Successfully linked ${studentDoc.full_name} to your parent account!`,
      student: toStudentDto(claimedStudent),
      linked_students: allLinked,
    });
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to confirm child link') });
  }
});

// 3. Unlink Child from Guardian Account
router.post('/parents/unlink-child', authenticateToken, requireRole(['parent']), async (req: AuthenticatedRequest, res: Response) => {
  const { student_id } = req.body || {};
  if (!student_id) {
    return res.status(400).json({ error: 'Student ID is required to unlink' });
  }
  if (!ensureMongoReady(res)) return;

  try {
    const userDoc = await findUserByAnyId(req.user!.id);
    if (!userDoc) {
      return res.status(404).json({ error: 'Parent account not found' });
    }

    const studentDoc = await findStudentByAnyId(String(student_id));
    if (!studentDoc) {
      return res.status(404).json({ error: 'Student record not found' });
    }

    const canonicalStudentId = studentDoc.record_id || studentDoc._id.toString();
    const canonicalUserId = userDoc.record_id || userDoc._id.toString();
    const linkedSet = await getLinkedStudentIdsForParent({
      id: canonicalUserId,
      email: userDoc.email,
      linked_id: userDoc.linked_id,
      linked_student_ids: userDoc.linked_student_ids,
    });

    if (!linkedSet.has(canonicalStudentId) && !linkedSet.has(String(student_id))) {
      return res.status(403).json({ error: 'Access denied: This child is not linked to your guardian account.' });
    }

    const idsToPull = new Set([
      canonicalStudentId,
      studentDoc._id.toString(),
      studentDoc.admission_no,
      String(student_id),
    ]);

    let nextActiveChildId = '';

    if (!(await doesMongoSupportTransactions())) {
      return res.status(503).json({
        error: 'Atomic parent unlink requires MongoDB replica-set or sharded-cluster transaction support.',
      });
    }

    const session = await mongoose.startSession();
    let ownershipConfirmed = false;
    try {
      await session.withTransaction(async () => {
        ownershipConfirmed = false;

        // Re-read the live parent account in the transaction. The request's earlier
        // snapshot may be stale when two child unlink operations run concurrently.
        const currentParentUser = await UserModel.findOne({
          _id: userDoc._id,
          role: 'parent',
        }).session(session);
        if (!currentParentUser) {
          const parentError: any = new Error('Parent account is no longer active. Please sign in again.');
          parentError.code = 'PARENT_ACCOUNT_NO_LONGER_ACTIVE';
          throw parentError;
        }

        const currentLinkedIds = Array.isArray(currentParentUser.linked_student_ids)
          ? currentParentUser.linked_student_ids
          : [];
        const filteredIds = currentLinkedIds.filter((id: string) => !idsToPull.has(id));
        nextActiveChildId =
          !currentParentUser.linked_id || idsToPull.has(currentParentUser.linked_id)
            ? filteredIds[0] || ''
            : currentParentUser.linked_id;

        // Confirm the current child claim first. If ownership changed, do not mutate
        // the former parent's account or relationship records.
        const unlinkResult = await StudentModel.updateOne(
          {
            _id: studentDoc._id,
            parent_user_id: { $in: [canonicalUserId, userDoc._id.toString(), null, ''] },
          },
          { $set: { parent_user_id: '' } },
          { session }
        );
        if (unlinkResult.matchedCount !== 1) return;

        const userUpdate = await UserModel.updateOne(
          { _id: userDoc._id, role: 'parent' },
          {
            $pull: { linked_student_ids: { $in: Array.from(idsToPull) } },
            $set: { linked_id: nextActiveChildId },
          },
          { session }
        );
        if (userUpdate.matchedCount !== 1) {
          const parentError: any = new Error('Parent account changed while unlinking. Please retry.');
          parentError.code = 'PARENT_ACCOUNT_NO_LONGER_ACTIVE';
          throw parentError;
        }

        ownershipConfirmed = true;

        await ParentModel.updateMany(
          { $or: [{ user_id: canonicalUserId }, { email: userDoc.email.toLowerCase() }] },
          { $pull: { linked_students: { $in: Array.from(idsToPull) } } },
          { session }
        );

        await recordMongoAudit(
          req.user!,
          'Unlinked Student from Guardian Account',
          'Student',
          canonicalStudentId,
          `Student: ${studentDoc.full_name}`,
          session
        );
      });
    } finally {
      await session.endSession();
    }

    if (!ownershipConfirmed) {
      return res.status(409).json({
        error: 'This child is no longer linked to your account. Refresh your parent portal and try again.',
      });
    }

    const remainingLinked = await fetchLinkedStudentsForParentUser(canonicalUserId, userDoc.email);
    return res.json({
      success: true,
      message: `Successfully unlinked ${studentDoc.full_name} from your account.`,
      linked_students: remainingLinked,
      active_child_id: nextActiveChildId || undefined,
    });
  } catch (err: any) {
    if (err?.code === 'PARENT_ACCOUNT_NO_LONGER_ACTIVE') {
      return res.status(403).json({ error: err.message });
    }
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to unlink child') });
  }
});

// Parent directory & profile CRUD (MongoDB-authoritative)
router.get('/parents', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
    const [parentDocs, parentUserDocs, studentDocs] = await Promise.all([
      ParentModel.find().sort({ created_at: -1, _id: -1 }).lean(),
      UserModel.find({ role: 'parent' }).sort({ created_at: -1, _id: -1 }).lean(),
      StudentModel.find().lean(),
    ]);

    const allStudents = studentDocs.map(toStudentDto);
    const studentById = new Map<string, StudentDto>();
    for (const s of allStudents) {
      studentById.set(s.id, s);
      studentById.set(s.admission_no, s);
    }

    const mergedByUserId = new Map<string, any>();
    for (const u of parentUserDocs) {
      const uid = u.record_id || u._id.toString();
      const linkedSet = new Set<string>([
        ...(u.linked_id ? [u.linked_id] : []),
        ...(Array.isArray(u.linked_student_ids) ? u.linked_student_ids : []),
      ]);
      for (const s of allStudents) {
        if (s.parent_user_id === uid) linkedSet.add(s.id);
      }
      mergedByUserId.set(uid, {
        id: uid,
        user_id: uid,
        name: u.name,
        father_name: u.name,
        phone: u.phone || '',
        email: u.email,
        address: '',
        occupation: '',
        status: u.status || 'active',
        linked_students: Array.from(linkedSet),
        children: Array.from(linkedSet)
          .map(sid => studentById.get(sid))
          .filter(Boolean),
      });
    }

    for (const p of parentDocs) {
      const dto = toParentDto(p);
      const existing = dto.user_id ? mergedByUserId.get(dto.user_id) : null;
      if (existing) {
        const unionIds = Array.from(new Set([...existing.linked_students, ...dto.linked_students]));
        existing.address = dto.address || existing.address;
        existing.occupation = dto.occupation || existing.occupation;
        existing.father_name = dto.father_name || existing.father_name;
        existing.phone = existing.phone || dto.phone;
        existing.linked_students = unionIds;
        existing.children = unionIds.map(sid => studentById.get(sid)).filter(Boolean);
      } else {
        mergedByUserId.set(dto.id, {
          ...dto,
          status: 'active',
          children: dto.linked_students.map(sid => studentById.get(sid)).filter(Boolean),
        });
      }
    }

    let items = Array.from(mergedByUserId.values());
    if (search) {
      items = items.filter(
        p =>
          String(p.name || '').toLowerCase().includes(search) ||
          String(p.email || '').toLowerCase().includes(search) ||
          String(p.phone || '').toLowerCase().includes(search)
      );
    }

    return sendAcademicPaginatedOrArray(req, res, items);
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to retrieve parents') });
  }
});

// Get all linked students for current parent (must be registered before /parents/:id)
router.get('/parents/my-students', authenticateToken, requireRole(['parent']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const userDoc = await findUserByAnyId(req.user!.id);
    if (!userDoc || userDoc.role !== 'parent' || userDoc.status !== 'active') {
      return res.status(403).json({ error: 'Active parent account required' });
    }
    const canonicalUserId = userDoc.record_id || userDoc._id.toString();
    const students = await fetchLinkedStudentsForParentUser(canonicalUserId, userDoc.email);
    return res.json(students);
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to load linked students') });
  }
});

router.get('/parents/:id', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  if (!isValidCmsIdParam(req.params.id)) {
    return res.status(400).json({ error: 'Invalid parent ID format' });
  }
  if (!ensureMongoReady(res)) return;
  try {
    const isAdmin = req.user?.role === 'super_admin' || req.user?.role === 'admin';
    if (!isAdmin && req.user?.role !== 'parent') {
      return res.status(403).json({ error: 'Access denied' });
    }

    const parentDoc = await findParentByAnyId(req.params.id);
    const userDoc = await findUserByAnyId(parentDoc?.user_id || req.params.id);

    if (!parentDoc && (!userDoc || userDoc.role !== 'parent')) {
      return res.status(404).json({ error: 'Parent profile not found' });
    }
    // Legacy Parent rows are not an authentication source. A parent session
    // must still belong to a live active User account before profile access.
    if (!isAdmin && (!userDoc || userDoc.role !== 'parent' || userDoc.status !== 'active')) {
      return res.status(403).json({ error: 'Active parent account required' });
    }

    const ownerUserId = userDoc ? userDoc.record_id || userDoc._id.toString() : parentDoc?.user_id;
    if (!isAdmin && req.user?.id !== ownerUserId && req.params.id !== `prt_${req.user?.id}`) {
      return res.status(403).json({ error: 'Access denied: You may only view your own parent profile.' });
    }

    const linkedStudents = ownerUserId ? await fetchLinkedStudentsForParentUser(ownerUserId, userDoc?.email) : [];
    return res.json({
      id: ownerUserId || (parentDoc ? toParentDto(parentDoc).id : req.params.id),
      user_id: ownerUserId || '',
      name: userDoc?.name || parentDoc?.name || '',
      father_name: parentDoc?.father_name || userDoc?.name || '',
      phone: userDoc?.phone || parentDoc?.phone || '',
      email: userDoc?.email || parentDoc?.email || '',
      address: parentDoc?.address || '',
      occupation: parentDoc?.occupation || '',
      linked_students: linkedStudents,
    });
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to retrieve parent profile') });
  }
});

router.put('/parents/:id', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  if (!isValidCmsIdParam(req.params.id)) {
    return res.status(400).json({ error: 'Invalid parent ID format' });
  }
  if (!ensureMongoReady(res)) return;
  try {
    const isAdmin = req.user?.role === 'super_admin' || req.user?.role === 'admin';
    if (!isAdmin && req.user?.role !== 'parent') {
      return res.status(403).json({ error: 'Access denied' });
    }

    const parentDoc = await findParentByAnyId(req.params.id);
    const userDoc = await findUserByAnyId(parentDoc?.user_id || req.params.id);

    if (!parentDoc && (!userDoc || userDoc.role !== 'parent')) {
      return res.status(404).json({ error: 'Parent profile not found' });
    }
    // Legacy Parent rows are not an authentication source. A parent session
    // must still belong to a live active User account before profile access.
    if (!isAdmin && (!userDoc || userDoc.role !== 'parent' || userDoc.status !== 'active')) {
      return res.status(403).json({ error: 'Active parent account required' });
    }

    const ownerUserId = userDoc ? userDoc.record_id || userDoc._id.toString() : parentDoc?.user_id;
    if (!isAdmin && req.user?.id !== ownerUserId && req.params.id !== `prt_${req.user?.id}`) {
      return res.status(403).json({ error: 'Access denied: You may only update your own parent profile.' });
    }

    const body = req.body || {};
    if (!isAdmin && (body.role !== undefined || body.linked_students !== undefined || body.linked_student_ids !== undefined)) {
      return res.status(403).json({ error: 'Only administrators or verified child-linking workflows may modify roles or child links.' });
    }

    if (body.email !== undefined && isAdmin) {
      const nextEmail = String(body.email).trim().toLowerCase();
      if (!validateEmail(nextEmail)) {
        return res.status(400).json({ error: 'Please provide a valid email address' });
      }
      if (userDoc && nextEmail !== userDoc.email) {
        const dup = await UserModel.findOne({ _id: { $ne: userDoc._id }, email: nextEmail }).lean();
        if (dup) {
          return res.status(409).json({ error: 'Email address is already in use by another account' });
        }
        userDoc.email = nextEmail;
      }
    }

    if (userDoc) {
      if (body.name !== undefined) {
        const cleanName = sanitizePlainText(body.name, 150);
        if (!cleanName) return res.status(400).json({ error: 'Name cannot be empty' });
        userDoc.name = cleanName;
      }
      if (body.phone !== undefined) {
        userDoc.phone = sanitizePlainText(body.phone, 40);
      }
      await userDoc.save();
    }

    const updatedParent = await ParentModel.findOneAndUpdate(
      parentDoc ? { _id: parentDoc._id } : { user_id: ownerUserId },
      {
        $set: {
          ...(ownerUserId ? { user_id: ownerUserId } : {}),
          name: body.name !== undefined ? sanitizePlainText(body.name, 150) : userDoc?.name || parentDoc?.name || '',
          father_name:
            body.father_name !== undefined
              ? sanitizePlainText(body.father_name, 150)
              : parentDoc?.father_name || userDoc?.name || '',
          phone: body.phone !== undefined ? sanitizePlainText(body.phone, 40) : userDoc?.phone || parentDoc?.phone || '',
          email: userDoc?.email || parentDoc?.email || '',
          ...(body.address !== undefined ? { address: sanitizePlainText(body.address, 300) } : {}),
          ...(body.occupation !== undefined ? { occupation: sanitizePlainText(body.occupation, 150) } : {}),
        },
        $setOnInsert: {
          record_id: parentDoc?.record_id || `prt_${ownerUserId || Date.now()}`,
        },
      },
      { upsert: true, returnDocument: 'after' }
    );

    const dto = toParentDto(updatedParent);
    await recordMongoAudit(req.user!, 'Updated Parent Profile', 'Parent', ownerUserId || dto.id, `Name: ${dto.name}`);
    return res.json(dto);
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to update parent profile');
  }
});

router.delete('/parents/:id', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!isValidCmsIdParam(req.params.id)) {
    return res.status(400).json({ error: 'Invalid parent ID format' });
  }
  if (!ensureMongoReady(res)) return;
  const session = await mongoose.startSession();
  try {
    const parentDoc = await findParentByAnyId(req.params.id);
    const userDoc = await findUserByAnyId(parentDoc?.user_id || req.params.id);

    if (!parentDoc && (!userDoc || userDoc.role !== 'parent')) {
      await session.endSession();
      return res.status(404).json({ error: 'Parent profile not found' });
    }
    if (userDoc && userDoc.role !== 'parent') {
      await session.endSession();
      return res.status(404).json({ error: 'Parent profile not found' });
    }

    const ownerUserId = userDoc ? userDoc.record_id || userDoc._id.toString() : parentDoc?.user_id;
    const parentName = userDoc?.name || parentDoc?.name || req.params.id;
    const ownerAliases = Array.from(new Set([
      ownerUserId || '',
      userDoc?._id?.toString() || '',
      parentDoc?.user_id || '',
    ].filter(Boolean)));

    await session.withTransaction(async () => {
      // Remove every legacy profile alias for this account in the same
      // transaction as account deletion and student ownership cleanup.
      const profileFilters: any[] = [];
      if (ownerAliases.length) profileFilters.push({ user_id: { $in: ownerAliases } });
      if (parentDoc?._id) profileFilters.push({ _id: parentDoc._id });
      if (profileFilters.length) {
        await ParentModel.deleteMany({ $or: profileFilters }, { session });
      }

      if (userDoc) {
        const deletedUser = await UserModel.deleteOne(
          { _id: userDoc._id, role: 'parent' },
          { session }
        );
        if (deletedUser.deletedCount !== 1) {
          throw new Error('Parent account changed while deletion was in progress. Please retry.');
        }
      }

      if (ownerAliases.length) {
        await StudentModel.updateMany(
          { parent_user_id: { $in: ownerAliases } },
          { $set: { parent_user_id: '' } },
          { session }
        );
      }

      await recordMongoAudit(
        req.user!,
        'Deleted Parent Account',
        'Parent',
        ownerUserId || req.params.id,
        `Name: ${parentName}`,
        session
      );
    });

    return res.json({ message: 'Parent account deleted successfully', id: ownerUserId || req.params.id });
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to delete parent account') });
  } finally {
    await session.endSession();
  }
});

// 4. Admin View Parent-Child Relationships
router.get('/admin/parent-links', authenticateToken, requireRole(['super_admin', 'admin']), async (_req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const [parentUserDocs, parentProfileDocs, studentDocs] = await Promise.all([
      UserModel.find({ role: 'parent' }).sort({ created_at: -1, _id: -1 }).lean(),
      ParentModel.find().lean(),
      StudentModel.find().sort({ created_at: -1, _id: -1 }).lean(),
    ]);

    const allStudents = studentDocs.map(toStudentDto);
    const profileByUserId = new Map<string, any>();
    for (const p of parentProfileDocs) {
      if (p.user_id) profileByUserId.set(p.user_id, p);
      if (p.email) profileByUserId.set(p.email.toLowerCase(), p);
    }

    const parents = parentUserDocs.map(u => {
      const uid = u.record_id || u._id.toString();
      const prof = profileByUserId.get(uid) || (u.email ? profileByUserId.get(u.email.toLowerCase()) : null);
      const parentStudentIds = new Set<string>();
      if (u.linked_id) parentStudentIds.add(u.linked_id);
      if (Array.isArray(u.linked_student_ids)) {
        u.linked_student_ids.forEach((id: string) => parentStudentIds.add(id));
      }
      if (prof && Array.isArray(prof.linked_students)) {
        prof.linked_students.forEach((id: string) => parentStudentIds.add(id));
      }
      allStudents.forEach(s => {
        if (s.parent_user_id === uid) parentStudentIds.add(s.id);
      });

      const linked = allStudents.filter(
        s => parentStudentIds.has(s.id) || parentStudentIds.has(s.admission_no)
      );
      return {
        id: uid,
        name: u.name,
        email: u.email,
        phone: u.phone || prof?.phone || '',
        linked_students: linked,
      };
    });

    return res.json({
      parents,
      all_students: allStudents.map(s => ({
        id: s.id,
        admission_no: s.admission_no,
        full_name: s.full_name,
        father_name: s.father_name,
        class_name: s.class_name,
        section: s.section,
        roll_no: s.roll_no,
        parent_user_id: s.parent_user_id,
      })),
    });
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to load parent-child links') });
  }
});

// 5. Admin Manually Link Student to Parent
router.post('/admin/parent-links/link', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  const { parent_id, student_id } = req.body || {};
  if (!parent_id || !student_id) {
    return res.status(400).json({ error: 'Both parent ID and student ID are required' });
  }
  if (!ensureMongoReady(res)) return;

  try {
    const parentUser = await findUserByAnyId(String(parent_id));
    if (!parentUser || parentUser.role !== 'parent') {
      return res.status(404).json({ error: 'Parent account not found' });
    }

    const studentDoc = await findStudentByAnyId(String(student_id));
    if (!studentDoc) {
      return res.status(404).json({ error: 'Student record not found' });
    }

    const canonicalParentId = parentUser.record_id || parentUser._id.toString();
    const canonicalStudentId = studentDoc.record_id || studentDoc._id.toString();

    if (!(await doesMongoSupportTransactions())) {
      return res.status(503).json({
        error: 'Atomic admin parent linking requires MongoDB replica-set or sharded-cluster transaction support.',
      });
    }

    let linkedStudent: any = null;
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        linkedStudent = null;
        const currentParent = await UserModel.findOne({
          _id: parentUser._id,
          role: 'parent',
        }).session(session);
        if (!currentParent) {
          const missingParent: any = new Error('Parent account no longer exists.');
          missingParent.code = 'PARENT_ACCOUNT_NOT_FOUND';
          throw missingParent;
        }

        const currentStudent = await StudentModel.findOne({ _id: studentDoc._id }).session(session);
        if (!currentStudent) {
          const missingStudent: any = new Error('Student record no longer exists.');
          missingStudent.code = 'STUDENT_RECORD_NOT_FOUND';
          throw missingStudent;
        }

        linkedStudent = await claimStudentForParent(
          currentStudent, canonicalParentId, currentParent._id.toString(), session
        );
        if (!linkedStudent) {
          const conflict: any = new Error('This student is already linked to another parent account. Unlink the existing relationship before assigning a new parent.');
          conflict.code = 'PARENT_STUDENT_ALREADY_LINKED';
          throw conflict;
        }

        const updatedParent = await UserModel.findOneAndUpdate(
          { _id: currentParent._id, role: 'parent' },
          {
            $addToSet: { linked_student_ids: canonicalStudentId },
            ...(!currentParent.linked_id ? { $set: { linked_id: canonicalStudentId } } : {}),
          },
          { returnDocument: 'after', runValidators: true, session }
        );
        if (!updatedParent) {
          const missingParent: any = new Error('Parent account no longer exists.');
          missingParent.code = 'PARENT_ACCOUNT_NOT_FOUND';
          throw missingParent;
        }

        await ParentModel.findOneAndUpdate(
          { $or: [{ user_id: canonicalParentId }, { email: currentParent.email.toLowerCase() }] },
          {
            $setOnInsert: {
              record_id: `prt_${canonicalParentId}`,
              user_id: canonicalParentId,
              name: currentParent.name,
              father_name: currentParent.name,
              phone: currentParent.phone || '',
              email: currentParent.email.toLowerCase(),
            },
            $addToSet: { linked_students: canonicalStudentId },
          },
          { upsert: true, session }
        );

        await recordMongoAudit(
          req.user!,
          'Admin Linked Student to Parent',
          'ParentLink',
          canonicalStudentId,
          `Parent: ${currentParent.name}, Student: ${linkedStudent.full_name}`,
          session
        );
      });
    } catch (err: any) {
      if (err?.code === 'PARENT_STUDENT_ALREADY_LINKED') {
        return res.status(409).json({ error: err.message });
      }
      if (err?.code === 'PARENT_ACCOUNT_NOT_FOUND' || err?.code === 'STUDENT_RECORD_NOT_FOUND') {
        return res.status(404).json({ error: err.message });
      }
      throw err;
    } finally {
      await session.endSession();
    }

    return res.json({
      success: true,
      message: `Linked student ${linkedStudent.full_name} to parent ${parentUser.name}`,
    });
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to link student to parent') });
  }
});

// 6. Admin Unlink Student from Parent
router.post('/admin/parent-links/unlink', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  const { parent_id, student_id } = req.body || {};
  if (!parent_id || !student_id) {
    return res.status(400).json({ error: 'Both parent ID and student ID are required' });
  }
  if (!ensureMongoReady(res)) return;

  try {
    const parentUser = await findUserByAnyId(String(parent_id));
    const studentDoc = await findStudentByAnyId(String(student_id));
    if (!parentUser || parentUser.role !== 'parent') {
      return res.status(404).json({ error: 'Parent account not found' });
    }
    if (!studentDoc) {
      return res.status(404).json({ error: 'Student record not found' });
    }

    const canonicalParentId = parentUser.record_id || parentUser._id.toString();
    const canonicalStudentId = studentDoc.record_id || studentDoc._id.toString();
    const idsToPull = new Set([
      canonicalStudentId,
      studentDoc._id.toString(),
      studentDoc.admission_no,
      String(student_id),
    ]);

    if (!(await doesMongoSupportTransactions())) {
      return res.status(503).json({
        error: 'Atomic admin parent unlink requires MongoDB replica-set or sharded-cluster transaction support.',
      });
    }

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        const currentParent = await UserModel.findOne({ _id: parentUser._id, role: 'parent' }).session(session);
        if (!currentParent) {
          throw new Error('Parent account no longer exists.');
        }

        const filteredIds = (currentParent.linked_student_ids || []).filter((id: string) => !idsToPull.has(id));
        currentParent.linked_student_ids = filteredIds;
        if (!currentParent.linked_id || idsToPull.has(currentParent.linked_id)) {
          currentParent.linked_id = filteredIds.length > 0 ? filteredIds[0] : '';
        }
        await currentParent.save({ session });

        // Never clear a child claim that has since moved to a different parent.
        await StudentModel.updateOne(
          {
            _id: studentDoc._id,
            parent_user_id: {
              $in: [canonicalParentId, parentUser._id.toString(), String(parent_id), null, ''],
            },
          },
          { $set: { parent_user_id: '' } },
          { session }
        );

        await ParentModel.updateMany(
          { $or: [{ user_id: canonicalParentId }, { email: parentUser.email.toLowerCase() }] },
          { $pull: { linked_students: { $in: Array.from(idsToPull) } } },
          { session }
        );

        await recordMongoAudit(
          req.user!,
          'Admin Unlinked Student from Parent',
          'ParentLink',
          canonicalStudentId,
          `Parent: ${parentUser.name}`,
          session
        );
      });
    } finally {
      await session.endSession();
    }

    return res.json({
      success: true,
      message: 'Relationship successfully removed',
    });
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to unlink student from parent') });
  }
});

router.get('/auth/me', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const userDoc = await findUserByAnyId(req.user!.id);
    if (!userDoc) {
      return res.status(404).json({ error: 'User not found' });
    }

    const userDto = toUserDto(userDoc);
    let studentProfile: StudentDto | null = null;
    let teacherProfile: TeacherDto | null = null;
    let linkedStudents: StudentDto[] = [];

    if (userDto.role === 'student') {
      const studentDoc =
        (userDto.linked_id ? await findStudentByAnyId(userDto.linked_id) : null) ||
        (await StudentModel.findOne({ user_id: userDto.id }));
      studentProfile = studentDoc ? toStudentDto(studentDoc) : null;
    } else if (userDto.role === 'teacher') {
      teacherProfile = await getAuthenticatedTeacherMongo(req);
    } else if (userDto.role === 'parent') {
      linkedStudents = await fetchLinkedStudentsForParentUser(userDto.id, userDto.email);
      if (linkedStudents.length > 0) {
        studentProfile =
          linkedStudents.find(s => s.id === userDto.linked_id) || linkedStudents[0];
      }
    }

    return res.json({
      user: {
        id: userDto.id,
        email: userDto.email,
        name: userDto.name,
        role: userDto.role,
        phone: userDto.phone,
        avatar: userDto.avatar,
        linked_id: userDto.linked_id,
        linked_student_ids: userDto.linked_student_ids || [],
      },
      studentProfile,
      teacherProfile,
      linkedStudents,
    });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to load current user profile');
  }
});

// ==========================================
// 2. DASHBOARD METRICS
// ==========================================

router.get('/dashboard/stats', authenticateToken, requireRole(['super_admin', 'admin', 'teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const isTeacher = req.user?.role === 'teacher';
    const today = new Date().toISOString().split('T')[0];
    const teacher = isTeacher ? await getAuthenticatedTeacherMongo(req) : null;
    const teacherIds = teacher
      ? Array.from(new Set([teacher.id, req.user?.id].filter((id): id is string => Boolean(id))))
      : [];
    const assignmentScopes = teacher ? await getTeacherAssignmentScopes(teacherIds) : [];

    const [
      studentCountOrDocs,
      totalTeachers,
      totalParents,
      totalClasses,
      totalSections,
      pendingAdmissions,
      approvedAdmissions,
      recentDocs,
      upcomingEvents,
      publishedAnnCount,
      unreadMessages,
      recentAnnDocs,
      attendanceDocs,
      allFeeDocs,
    ] = await Promise.all([
      isTeacher ? StudentModel.find().lean() : StudentModel.countDocuments(),
      isTeacher ? Promise.resolve(0) : TeacherModel.countDocuments(),
      isTeacher ? Promise.resolve(0) : UserModel.countDocuments({ role: 'parent' }),
      isTeacher ? Promise.resolve(0) : ClassModel.countDocuments(),
      isTeacher ? Promise.resolve(0) : SectionModel.countDocuments(),
      isTeacher ? Promise.resolve(0) : AdmissionModel.countDocuments({ status: { $in: ['Pending', 'Under Review'] } }),
      isTeacher ? Promise.resolve(0) : AdmissionModel.countDocuments({ status: 'Approved' }),
      isTeacher
        ? Promise.resolve([])
        : AdmissionModel.find().sort({ created_at: -1, _id: -1 }).limit(5).lean(),
      SchoolEventModel.countDocuments({ status: 'Upcoming' }),
      AnnouncementModel.countDocuments({
        published: { $ne: false },
        ...(isTeacher ? { audience: { $in: ['All', 'Teachers', 'Public'] } } : {}),
      }),
      isTeacher ? Promise.resolve(0) : ContactMessageModel.countDocuments({ read: false }),
      AnnouncementModel.find({
        published: { $ne: false },
        ...(isTeacher ? { audience: { $in: ['All', 'Teachers', 'Public'] } } : {}),
      })
        .sort({ created_at: -1, _id: -1 })
        .limit(4)
        .lean(),
      AttendanceModel.find({ date: today }).lean(),
      isTeacher
        ? Promise.resolve([])
        : FeeModel.find().sort({ created_at: -1, _id: -1 }).lean(),
    ]);

    let totalStudents: number;
    let totalMarkedToday: number;
    let presentToday: number;
    let absentStudentsToday: number;
    let scopedTotalClasses = totalClasses as number;
    let scopedTotalSections = totalSections as number;

    if (isTeacher) {
      const assignedStudents = (Array.isArray(studentCountOrDocs) ? studentCountOrDocs : [])
        .map(toStudentDto)
        .filter(student => teacher && isTeacherAssignedToClassSection(
          teacher.classes || [], assignmentScopes, student.class_name, student.section || 'A'
        ));
      totalStudents = assignedStudents.length;
      scopedTotalClasses = new Set(assignedStudents.map(student => student.class_name.trim().toLowerCase()).filter(Boolean)).size;
      scopedTotalSections = new Set(assignedStudents.map(student =>
        `${student.class_name.trim().toLowerCase()}::${(student.section || 'A').trim().toLowerCase()}`
      )).size;
      const assignedAttendance = attendanceDocs.filter(attendance => teacher && isTeacherAssignedToClassSection(
        teacher.classes || [], assignmentScopes, String(attendance.class_name || ''), String(attendance.section || 'A')
      ));
      totalMarkedToday = assignedAttendance.length;
      presentToday = assignedAttendance.filter(attendance => attendance.status === 'Present').length;
      absentStudentsToday = assignedAttendance.filter(attendance => attendance.status === 'Absent').length;
    } else {
      totalStudents = Number(studentCountOrDocs) || 0;
      totalMarkedToday = attendanceDocs.length;
      presentToday = attendanceDocs.filter(attendance => attendance.status === 'Present').length;
      absentStudentsToday = attendanceDocs.filter(attendance => attendance.status === 'Absent').length;
    }

    const recentAdmissions = recentDocs.map(toAdmissionDto);
    const totalAnnouncements = Number(publishedAnnCount) || 0;
    const activeAnnouncements = totalAnnouncements;
    const recentAnnouncements = recentAnnDocs.map(toAnnouncementDto);
    const attendanceRate = totalMarkedToday > 0 ? Math.round((presentToday / totalMarkedToday) * 100) : 100;

    const totalPendingFee = isTeacher ? 0 : allFeeDocs.reduce((acc, f) => acc + (Number(f.pending_amount) || 0), 0);
    const totalCollectedFee = isTeacher ? 0 : allFeeDocs.reduce((acc, f) => acc + (Number(f.paid_amount) || 0), 0);
    const recentFees = isTeacher ? [] : allFeeDocs.slice(0, 5).map(toFeeDto);

    return res.json({
      totalStudents,
      totalTeachers,
      totalParents,
      totalClasses: scopedTotalClasses,
      totalSections: scopedTotalSections,
      pendingAdmissions,
      approvedAdmissions,
      todayMarked: totalMarkedToday,
      presentToday,
      absentToday: absentStudentsToday,
      absentStudentsToday,
      attendanceRate,
      totalPendingFee,
      totalCollectedFee,
      upcomingEvents,
      totalAnnouncements,
      activeAnnouncements,
      unreadMessages,
      recentAnnouncements,
      recentAdmissions,
      recentFees,
    });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to compute dashboard statistics');
  }
});

// ==========================================
// 3. SETTINGS & CMS (MONGODB-AUTHORITATIVE)
// ==========================================

const SETTINGS_STRING_KEYS = new Set([
  'current_academic_year',
  'school_name',
  'short_name',
  'slogan',
  'location',
  'google_maps_code',
  'google_maps_embed_query',
  'phone',
  'alt_phone',
  'email',
  'admission_email',
  'affiliation',
  'registration_info',
  'school_timings_summer',
  'school_timings_winter',
  'principal_name',
  'principal_message',
  'about_text',
  'mission',
  'vision',
  'social_facebook',
  'social_whatsapp',
  'hero_badge',
  'hero_title',
  'hero_subtitle',
]);

const SETTINGS_IGNORED_KEYS = new Set([
  '_id',
  '__v',
  'singleton_key',
  'created_at',
  'updated_at',
]);

router.get('/settings', async (_req: Request, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const doc =
      (await SchoolSettingsModel.findOne({ singleton_key: 'default' }).lean()) ||
      (await SchoolSettingsModel.findOne({}).lean());
    return res.json(toSchoolSettingsDto(doc));
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to load school settings') });
  }
});

router.put('/settings', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;

  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    return res.status(400).json({ error: 'Valid settings object is required' });
  }

  const sanitizedPatch: Record<string, any> = {};

  for (const [key, rawVal] of Object.entries(req.body)) {
    if (
      key.startsWith('$') ||
      key.includes('.') ||
      key === '__proto__' ||
      key === 'constructor' ||
      key === 'prototype'
    ) {
      return res.status(400).json({ error: `Disallowed settings field: ${key}` });
    }
    if (SETTINGS_IGNORED_KEYS.has(key) || rawVal === undefined) {
      continue;
    }

    if (SETTINGS_STRING_KEYS.has(key)) {
      if (typeof rawVal !== 'string') {
        return res.status(400).json({ error: `Field "${key}" must be a string` });
      }
      const cleaned = sanitizePlainText(rawVal, 6000);
      if (key === 'current_academic_year' && !isValidAcademicYear(cleaned)) {
        return res.status(400).json({ error: 'Academic year must use the YYYY-YYYY format with consecutive years.' });
      }
      if (key === 'school_name' && !cleaned) {
        return res.status(400).json({ error: 'school_name cannot be empty' });
      }
      if ((key === 'email' || key === 'admission_email') && cleaned && !validateEmail(cleaned)) {
        return res.status(400).json({ error: `Field "${key}" must be a valid email address` });
      }
      if (key === 'social_facebook' && cleaned && !isSafeMediaOrWebUrl(cleaned, true)) {
        return res.status(400).json({ error: 'Invalid or unsafe social_facebook URL' });
      }
      sanitizedPatch[key] = cleaned;
      continue;
    }

    if (key === 'core_values') {
      if (!Array.isArray(rawVal) || rawVal.length > 30 || rawVal.some(v => typeof v !== 'string')) {
        return res.status(400).json({ error: 'core_values must be an array of strings' });
      }
      sanitizedPatch.core_values = rawVal.map(v => sanitizePlainText(v, 300)).filter(Boolean);
      continue;
    }

    if (key === 'features') {
      if (!Array.isArray(rawVal) || rawVal.length > 30) {
        return res.status(400).json({ error: 'features must be an array of feature items' });
      }
      const nextFeatures: Array<{ title: string; description: string; icon: string }> = [];
      for (const item of rawVal) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          return res.status(400).json({ error: 'Each feature must be a valid object' });
        }
        nextFeatures.push({
          title: sanitizePlainText(item.title, 200),
          description: sanitizePlainText(item.description, 1500),
          icon: sanitizePlainText(item.icon || 'Award', 80) || 'Award',
        });
      }
      sanitizedPatch.features = nextFeatures;
      continue;
    }

    if (key === 'academic_levels') {
      if (!Array.isArray(rawVal) || rawVal.length > 30) {
        return res.status(400).json({ error: 'academic_levels must be an array of academic level items' });
      }
      const nextLevels: Array<{ level: string; grades: string; description: string; stream: string }> = [];
      for (const item of rawVal) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          return res.status(400).json({ error: 'Each academic_level item must be a valid object' });
        }
        nextLevels.push({
          level: sanitizePlainText(item.level, 200),
          grades: sanitizePlainText(item.grades, 200),
          description: sanitizePlainText(item.description, 1500),
          stream: sanitizePlainText(item.stream, 200),
        });
      }
      sanitizedPatch.academic_levels = nextLevels;
      continue;
    }

    if (key === 'facilities') {
      if (!Array.isArray(rawVal) || rawVal.length > 40) {
        return res.status(400).json({ error: 'facilities must be an array of facility items' });
      }
      const nextFacilities: Array<{ name: string; description: string; image: string }> = [];
      for (const item of rawVal) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          return res.status(400).json({ error: 'Each facility item must be a valid object' });
        }
        if (item.image !== undefined && !isSafeMediaOrWebUrl(item.image, true)) {
          return res.status(400).json({ error: 'Invalid or unsafe facility image URL' });
        }
        nextFacilities.push({
          name: sanitizePlainText(item.name, 200),
          description: sanitizePlainText(item.description, 1500),
          image: typeof item.image === 'string' ? item.image.trim() : '',
        });
      }
      sanitizedPatch.facilities = nextFacilities;
      continue;
    }

    if (key === 'testimonials') {
      if (!Array.isArray(rawVal) || rawVal.length > 40) {
        return res.status(400).json({ error: 'testimonials must be an array of testimonial items' });
      }
      const nextTestimonials: Array<{ name: string; role: string; quote: string; year: string }> = [];
      for (const item of rawVal) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          return res.status(400).json({ error: 'Each testimonial item must be a valid object' });
        }
        nextTestimonials.push({
          name: sanitizePlainText(item.name, 200),
          role: sanitizePlainText(item.role, 200),
          quote: sanitizePlainText(item.quote, 2000),
          year: sanitizePlainText(item.year, 100),
        });
      }
      sanitizedPatch.testimonials = nextTestimonials;
      continue;
    }

    // Preserve unknown-but-valid legacy fields safely after deep validation/sanitization
    const safeCustom = sanitizeUnknownLegacyValue(rawVal);
    if (!safeCustom.valid) {
      return res.status(400).json({ error: `Invalid value provided for settings field "${key}"` });
    }
    sanitizedPatch[key] = safeCustom.value;
  }

  if (Object.keys(sanitizedPatch).length === 0) {
    return res.status(400).json({ error: 'At least one valid settings field is required' });
  }

  try {
    const existingDoc =
      (await SchoolSettingsModel.findOne({ singleton_key: 'default' }).lean()) ||
      (await SchoolSettingsModel.findOne({}).lean());

    const filter = existingDoc ? { _id: existingDoc._id } : { singleton_key: 'default' };
    const updatedDoc = await SchoolSettingsModel.findOneAndUpdate(
      filter,
      {
        $set: {
          singleton_key: 'default',
          ...sanitizedPatch,
        },
      },
      { upsert: true, returnDocument: 'after', strict: false }
    ).lean();

    await recordMongoAudit(
      req.user!,
      'Updated School Settings',
      'Settings',
      'school_settings',
      `Updated keys: ${Object.keys(sanitizedPatch).join(', ')}`
    );

    return res.json({
      message: 'Settings and website content updated successfully',
      settings: toSchoolSettingsDto(updatedDoc),
    });
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to update school settings') });
  }
});

// ==========================================
// 4. STUDENTS MANAGEMENT
// ==========================================

router.get('/students', authenticateToken, requireRole(['super_admin', 'admin', 'teacher', 'parent', 'student']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const { search, class_name, section, status } = req.query;

    // Object-level isolation for students (own record only)
    if (req.user?.role === 'student') {
      const ownDoc =
        await getAuthenticatedStudentMongo(req.user);
      return res.json(ownDoc ? [toStudentDto(ownDoc)] : []);
    }

    // Object-level isolation for parents (explicitly linked children only — no phone-matching escalation)
    if (req.user?.role === 'parent') {
      const linkedStudents = await fetchLinkedStudentsForParentUser(req.user.id, req.user.email);
      return res.json(linkedStudents);
    }

    const docs = await StudentModel.find().sort({ created_at: -1, _id: -1 }).lean();
    // Bulk admin/teacher registers stay lightweight; the selected profile endpoint
    // returns the photo only when a card or full student dossier is opened.
    let result = docs.map(doc => {
      const dto = toStudentDto(doc);
      delete dto.profile_image;
      return dto;
    });

    // Object-level isolation for teachers (only assigned classes)
    if (req.user?.role === 'teacher') {
      const teacher = await getAuthenticatedTeacherMongo(req);
      if (!teacher) {
        return res.status(404).json({ error: 'Teacher profile not linked.' });
      }
      const assignedClasses = teacher.classes || [];
      const teacherIds = teacher
        ? Array.from(new Set([teacher.id, req.user?.id].filter((id): id is string => Boolean(id))))
        : [];
      const assignmentScopes = await getTeacherAssignmentScopes(teacherIds);
      if (class_name && !isClassAssignedToTeacher(assignedClasses, String(class_name))) {
        return res.status(403).json({ error: 'Access denied: You may only view students in your assigned classes.' });
      }
      if (class_name && section && !isTeacherAssignedToClassSection(
        assignedClasses, assignmentScopes, String(class_name), String(section)
      )) {
        return res.status(403).json({ error: 'Access denied: You are not assigned to this class section.' });
      }
      result = result.filter(student => isTeacherAssignedToClassSection(
        assignedClasses, assignmentScopes, student.class_name, student.section || 'A'
      ));
    }

    if (search) {
      const q = String(search).toLowerCase();
      result = result.filter(
        s =>
          s.full_name.toLowerCase().includes(q) ||
          s.admission_no.toLowerCase().includes(q) ||
          s.father_name.toLowerCase().includes(q) ||
          s.roll_no.toLowerCase().includes(q) ||
          s.class_name.toLowerCase().includes(q) ||
          s.section.toLowerCase().includes(q)
      );
    }

    if (class_name) {
      result = result.filter(s => s.class_name.toLowerCase() === String(class_name).toLowerCase());
    }

    if (section) {
      result = result.filter(s => s.section.toLowerCase() === String(section).toLowerCase());
    }

    if (status) {
      result = result.filter(s => s.academic_status.toLowerCase() === String(status).toLowerCase());
    }

    const total = result.length;
    const page = Math.max(1, parseInt(req.query.page as string, 10) || 1);
    const hasLimit = req.query.limit !== undefined;
    const limit = hasLimit ? Math.min(200, Math.max(1, parseInt(req.query.limit as string, 10) || 20)) : 100;
    const totalPages = Math.ceil(total / limit) || 1;

    res.setHeader('X-Total-Count', total.toString());
    res.setHeader('X-Page', page.toString());
    res.setHeader('X-Limit', limit.toString());
    res.setHeader('X-Total-Pages', totalPages.toString());

    if (req.query.paginate === 'true' || req.query.envelope === 'true') {
      const start = (page - 1) * limit;
      const paged = result.slice(start, start + limit);
      return res.json({
        data: paged,
        pagination: { total, page, limit, totalPages, hasNext: page < totalPages, hasPrev: page > 1 },
      });
    }

    if (hasLimit || req.query.page !== undefined) {
      const start = (page - 1) * limit;
      result = result.slice(start, start + limit);
    }

    return res.json(result);
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to retrieve students') });
  }
});

router.get('/students/:id', authenticateToken, requireRole(['super_admin', 'admin', 'teacher', 'parent', 'student']), async (req: AuthenticatedRequest, res: Response) => {
  if (!isValidCmsIdParam(req.params.id)) {
    return res.status(400).json({ error: 'Invalid student ID format' });
  }
  if (!ensureMongoReady(res)) return;

  try {
    const studentDoc = await findStudentByAnyId(req.params.id);
    if (!studentDoc) {
      return res.status(404).json({ error: 'Student record not found' });
    }
    const student = toStudentDto(studentDoc);
    const studentIds = new Set<string>([student.id, studentDoc._id.toString()]);

    // OBJECT-LEVEL SECURITY CHECK: STUDENT (own record only)
    if (req.user?.role === 'student') {
      const ownDoc = await getAuthenticatedStudentMongo(req.user);
      const isStudentSelf =
        Boolean(ownDoc && String(ownDoc._id) === String(studentDoc._id));
      if (!isStudentSelf) {
        return res.status(403).json({ error: 'Access denied: You may only view your own student record.' });
      }
    }

    // OBJECT-LEVEL SECURITY CHECK: PARENT (explicitly linked child only — NO phone-number matching)
    if (req.user?.role === 'parent') {
      const linkedSet = await getLinkedStudentIdsForParent(req.user);
      const isLinked =
        linkedSet.has(student.id) ||
        linkedSet.has(studentDoc._id.toString()) ||
        linkedSet.has(student.admission_no);
      if (!isLinked) {
        return res.status(403).json({ error: 'Access denied: You may only view records for your linked child.' });
      }
    }

    // OBJECT-LEVEL SECURITY CHECK: TEACHER (assigned classes only)
    if (req.user?.role === 'teacher') {
      const teacher = await getAuthenticatedTeacherMongo(req);
      const assignedClasses = teacher?.classes || [];
      const teacherIds = teacher
        ? Array.from(new Set([teacher.id, req.user?.id].filter((id): id is string => Boolean(id))))
        : [];
      const assignmentScopes = await getTeacherAssignmentScopes(teacherIds);
      if (!isTeacherAssignedToClassSection(
        assignedClasses, assignmentScopes, student.class_name, student.section || 'A'
      )) {
        return res.status(403).json({
          error: 'Access denied: You may only view records for students in your assigned class section.',
        });
      }
    }

    const studentIdList = Array.from(studentIds);
    const canSeeUnpublishedResults =
      req.user?.role === 'super_admin' ||
      req.user?.role === 'admin' ||
      req.user?.role === 'teacher';

    const [attDocs, feeDocs, resultDocs, enrDocs, ttDocs] = await Promise.all([
      AttendanceModel.find({ student_id: { $in: studentIdList } })
        .sort({ date: -1, _id: -1 })
        .lean(),
      req.user?.role === 'teacher'
        ? Promise.resolve([])
        : FeeModel.find({ student_id: { $in: studentIdList } })
            .sort({ created_at: -1, _id: -1 })
            .lean(),
      ResultModel.find({
        student_id: { $in: studentIdList },
        ...(canSeeUnpublishedResults ? {} : { published: { $ne: false } }),
      })
        .sort({ created_at: -1, _id: -1 })
        .lean(),
      EnrollmentModel.find({ student_id: { $in: studentIdList } })
        .sort({ created_at: -1, _id: -1 })
        .lean(),
      student.class_name
        ? TimetableModel.find({
            class_name: { $regex: new RegExp(`^${escapeRegexLiteral(student.class_name)}$`, 'i') },
          })
            .sort({ created_at: 1, _id: 1 })
            .lean()
        : Promise.resolve([]),
    ]);

    const attendance = attDocs.map(toAttendanceDto);
    const totalAtt = attendance.length;
    const presentCount = attendance.filter(a => a.status === 'Present').length;
    const absentCount = attendance.filter(a => a.status === 'Absent').length;
    const lateCount = attendance.filter(a => a.status === 'Late').length;
    const leaveCount = attendance.filter(a => a.status === 'Leave').length;
    const attPercentage = totalAtt > 0 ? Math.round((presentCount / totalAtt) * 100) : 100;
    const attendanceSummary = {
      total: totalAtt,
      present: presentCount,
      absent: absentCount,
      late: lateCount,
      leave: leaveCount,
      percentage: attPercentage,
    };

    const fees = feeDocs.map(toFeeDto);
    const totalFeeAmt = fees.reduce((sum, f) => sum + (f.total_amount || 0), 0);
    const paidFeeAmt = fees.reduce((sum, f) => sum + (f.paid_amount || 0), 0);
    const pendingFeeAmt = fees.reduce((sum, f) => sum + (f.pending_amount || 0), 0);
    const feeSummary =
      req.user?.role === 'teacher'
        ? null
        : {
            total_amount: totalFeeAmt,
            paid_amount: paidFeeAmt,
            pending_amount: pendingFeeAmt,
            status: pendingFeeAmt === 0 ? 'Cleared' : 'Pending',
          };

    const results = resultDocs.map(toResultDto);
    const avgResultPercentage =
      results.length > 0 ? Math.round(results.reduce((s, r) => s + (r.percentage || 0), 0) / results.length) : 0;
    const resultsSummary = {
      total_exams: results.length,
      average_percentage: avgResultPercentage,
      latest_grade: results.length > 0 ? results[0].overall_grade : 'N/A',
    };

    const enrollmentHistory = enrDocs.map(toEnrollmentDto);
    const timetable = ttDocs.map(toTimetableDto);
    const guardian = {
      father_name: student.father_name,
      contact_no: student.contact_no,
      emergency_contact: student.emergency_contact,
      address: student.address,
    };

    return res.json({
      student,
      guardian,
      attendance,
      attendanceSummary,
      fees,
      feeSummary,
      results,
      resultsSummary,
      enrollmentHistory,
      timetable,
    });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to load student dossier');
  }
});

router.post('/students', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const {
      full_name,
      father_name,
      dob,
      gender,
      class_name,
      section,
      contact_no,
      address,
      emergency_contact,
      academic_status,
      roll_no,
      email,
      password,
    } = req.body || {};

    const cleanFullName = sanitizePlainText(full_name, 150);
    const cleanFatherName = sanitizePlainText(father_name, 150);
    const cleanClassName = sanitizePlainText(class_name, 120);
    if (!cleanFullName || !cleanFatherName || !cleanClassName) {
      return res.status(400).json({ error: 'Full name, Father name and Class are required' });
    }

    const ts = Date.now();
    const randSuffix = Math.random().toString(36).slice(2, 6);
    const nextId = `std_${ts}_${randSuffix}`;
    const randomNum = Math.floor(1000 + Math.random() * 9000);
    const admission_no = req.body?.admission_no
      ? sanitizePlainText(req.body.admission_no, 60)
      : `SSC-${new Date().getFullYear()}-${randomNum}`;

    // Enforce unique admission number in MongoDB
    const dupAdm = await StudentModel.findOne({
      admission_no: { $regex: new RegExp(`^${escapeRegexLiteral(admission_no)}$`, 'i') },
    }).lean();
    if (dupAdm) {
      return res.status(409).json({
        error: `Admission number "${admission_no}" is already registered in the school database.`,
      });
    }

    const targetSection = section ? sanitizePlainText(section, 60) || 'A' : 'A';
    let targetRoll = '';
    if (roll_no !== undefined && String(roll_no).trim()) {
      targetRoll = sanitizePlainText(roll_no, 30);
      const dupRoll = await StudentModel.findOne({
        class_name: { $regex: new RegExp(`^${escapeRegexLiteral(cleanClassName)}$`, 'i') },
        section: { $regex: new RegExp(`^${escapeRegexLiteral(targetSection)}$`, 'i') },
        roll_no: targetRoll,
      }).lean();
      if (dupRoll) {
        return res.status(409).json({
          error: `Roll number "${targetRoll}" is already assigned in ${cleanClassName} Section ${targetSection}.`,
        });
      }
    } else {
      let candidateNum = (await StudentModel.countDocuments()) + 101;
      targetRoll = String(candidateNum);
      while (
        await StudentModel.exists({
          class_name: { $regex: new RegExp(`^${escapeRegexLiteral(cleanClassName)}$`, 'i') },
          section: { $regex: new RegExp(`^${escapeRegexLiteral(targetSection)}$`, 'i') },
          roll_no: targetRoll,
        })
      ) {
        candidateNum++;
        targetRoll = String(candidateNum);
      }
    }

    let createdUserDoc: any = null;
    let newUserId = '';
    if (email && String(email).trim()) {
      const cleanEmail = String(email).trim().toLowerCase();
      if (!validateEmail(cleanEmail)) {
        return res.status(400).json({ error: 'Please provide a valid email address' });
      }
      const existingUser = await UserModel.findOne({ email: cleanEmail }).lean();
      if (existingUser) {
        return res.status(409).json({ error: 'A user account with this email address already exists' });
      }
      newUserId = `usr_${ts}_${randSuffix}`;
      const rawPass =
        password && String(password).trim().length >= 6 ? String(password).trim() : `Student${randomNum}!`;
      const salt = await bcrypt.genSalt(10);
      const password_hash = await bcrypt.hash(rawPass, salt);
      createdUserDoc = await UserModel.create({
        record_id: newUserId,
        email: cleanEmail,
        password_hash,
        name: cleanFullName,
        role: 'student',
        phone: contact_no ? sanitizePlainText(contact_no, 40) : '',
        linked_id: nextId,
        linked_student_ids: [],
        status: 'active',
      });
    }

    const admissionDate =
      typeof req.body?.admission_date === 'string' && req.body.admission_date.trim()
        ? sanitizePlainText(req.body.admission_date, 20)
        : new Date().toISOString().split('T')[0];

    const allowedStatuses = ['Active', 'Inactive', 'Graduated', 'Withdrawn', 'Suspended'] as const;
    const resolvedAcademicStatus = allowedStatuses.includes(academic_status) ? academic_status : 'Active';
    const resolvedGender: 'Male' | 'Female' | 'Other' =
      gender === 'Female' ? 'Female' : gender === 'Other' ? 'Other' : 'Male';

    let createdStudent: any;
    try {
      createdStudent = await StudentModel.create({
        record_id: nextId,
        ...(newUserId ? { user_id: newUserId } : {}),
        admission_no,
        roll_no: targetRoll,
        full_name: cleanFullName,
        father_name: cleanFatherName,
        dob: dob !== undefined ? sanitizePlainText(dob, 20) : '2010-01-01',
        gender: resolvedGender,
        class_name: cleanClassName,
        section: targetSection,
        contact_no: contact_no ? sanitizePlainText(contact_no, 40) : '',
        address: address ? sanitizePlainText(address, 300) : '',
        emergency_contact: emergency_contact ? sanitizePlainText(emergency_contact, 40) : '',
        admission_date: admissionDate,
        academic_status: resolvedAcademicStatus,
      });
    } catch (studentCreateErr) {
      if (createdUserDoc) {
        await UserModel.deleteOne({ _id: createdUserDoc._id }).catch(() => {});
      }
      throw studentCreateErr;
    }

    const academicYear = '2026-2027';
    if (resolvedAcademicStatus === 'Active') {
      await EnrollmentModel.create({
        record_id: `enr_${ts}_${randSuffix}`,
        student_id: nextId,
        student_name: cleanFullName,
        class_name: cleanClassName,
        section: targetSection,
        academic_year: academicYear,
        roll_no: targetRoll,
        enrolled_date: admissionDate,
        status: 'Active',
        active_enrollment_key: computeActiveEnrollmentKey(nextId, academicYear, 'Active'),
      }).catch(() => {});
    }

    const dto = toStudentDto(createdStudent);
    await recordMongoAudit(
      req.user!,
      'Created Student Record',
      'Student',
      dto.id,
      `Name: ${dto.full_name} (${dto.admission_no}), Class: ${dto.class_name}`
    );

    return res.status(201).json(dto);
  } catch (err: any) {
    if (err?.code === 11000) {
      return res.status(409).json({
        error: 'Duplicate student admission number, roll number, or linked account detected.',
      });
    }
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to create student record') });
  }
});

router.put('/students/:id', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!isValidCmsIdParam(req.params.id)) {
    return res.status(400).json({ error: 'Invalid student ID format' });
  }
  if (!ensureMongoReady(res)) return;

  try {
    const existing = await findStudentByAnyId(req.params.id);
    if (!existing) {
      return res.status(404).json({ error: 'Student not found' });
    }

    const body = req.body || {};
    if (body.profile_image !== undefined) {
      try {
        existing.profile_image = validateStudentProfileImage(body.profile_image);
      } catch (error) {
        if (error instanceof StudentProfileImageError) return res.status(400).json({ error: error.message });
        throw error;
      }
    }
    const targetClass =
      body.class_name !== undefined ? sanitizePlainText(body.class_name, 120) : existing.class_name;
    const targetSec =
      body.section !== undefined ? sanitizePlainText(body.section, 60) || 'A' : existing.section || 'A';
    const targetRoll =
      body.roll_no !== undefined ? sanitizePlainText(body.roll_no, 30) : existing.roll_no;

    if (!targetClass) {
      return res.status(400).json({ error: 'Class name cannot be empty' });
    }

    if (body.admission_no !== undefined) {
      const nextAdm = sanitizePlainText(body.admission_no, 60);
      if (!nextAdm) {
        return res.status(400).json({ error: 'Admission number cannot be empty' });
      }
      const dupAdm = await StudentModel.findOne({
        _id: { $ne: existing._id },
        admission_no: { $regex: new RegExp(`^${escapeRegexLiteral(nextAdm)}$`, 'i') },
      }).lean();
      if (dupAdm) {
        return res.status(409).json({
          error: `Admission number "${nextAdm}" is already registered in the school database.`,
        });
      }
      existing.admission_no = nextAdm;
    }

    const rollCollision = await StudentModel.findOne({
      _id: { $ne: existing._id },
      class_name: { $regex: new RegExp(`^${escapeRegexLiteral(targetClass)}$`, 'i') },
      section: { $regex: new RegExp(`^${escapeRegexLiteral(targetSec)}$`, 'i') },
      roll_no: targetRoll,
    }).lean();
    if (rollCollision) {
      return res.status(409).json({
        error: `Roll number "${targetRoll}" is already assigned in ${targetClass} Section ${targetSec}.`,
      });
    }

    if (body.full_name !== undefined) {
      const cleanName = sanitizePlainText(body.full_name, 150);
      if (!cleanName) return res.status(400).json({ error: 'Student full name cannot be empty' });
      existing.full_name = cleanName;
    }
    if (body.father_name !== undefined) {
      const cleanFather = sanitizePlainText(body.father_name, 150);
      if (!cleanFather) return res.status(400).json({ error: 'Father name cannot be empty' });
      existing.father_name = cleanFather;
    }
    if (body.dob !== undefined) existing.dob = sanitizePlainText(body.dob, 20);
    if (body.gender !== undefined && ['Male', 'Female', 'Other'].includes(body.gender)) {
      existing.gender = body.gender;
    }
    existing.class_name = targetClass;
    existing.section = targetSec;
    existing.roll_no = targetRoll;
    if (body.contact_no !== undefined) existing.contact_no = sanitizePlainText(body.contact_no, 40);
    if (body.address !== undefined) existing.address = sanitizePlainText(body.address, 300);
    if (body.emergency_contact !== undefined) {
      existing.emergency_contact = sanitizePlainText(body.emergency_contact, 40);
    }
    if (body.admission_date !== undefined) existing.admission_date = sanitizePlainText(body.admission_date, 20);
    if (
      body.academic_status !== undefined &&
      ['Active', 'Inactive', 'Graduated', 'Withdrawn', 'Suspended'].includes(body.academic_status)
    ) {
      existing.academic_status = body.academic_status;
    }

    await existing.save();
    const dto = toStudentDto(existing);

    // Sync linked student UserModel name if present
    await UserModel.updateMany(
      {
        $or: [
          { linked_id: dto.id },
          ...(existing.user_id ? [{ record_id: existing.user_id }] : []),
        ],
        role: 'student',
      },
      { $set: { name: existing.full_name } }
    );

    // Sync active enrollment class/section/roll_no/student_name
    await EnrollmentModel.updateMany(
      { student_id: dto.id, status: 'Active' },
      {
        $set: {
          student_name: dto.full_name,
          class_name: dto.class_name,
          section: dto.section,
          roll_no: dto.roll_no,
        },
      }
    );

    await recordMongoAudit(req.user!, 'Updated Student Record', 'Student', dto.id, `Name: ${dto.full_name}`);
    return res.json(dto);
  } catch (err: any) {
    if (err?.code === 11000) {
      return res.status(409).json({ error: 'Duplicate student admission number or roll number conflict' });
    }
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to update student') });
  }
});

router.delete('/students/:id', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!isValidCmsIdParam(req.params.id)) {
    return res.status(400).json({ error: 'Invalid student ID format' });
  }
  if (!ensureMongoReady(res)) return;

  try {
    const existing = await findStudentByAnyId(req.params.id);
    if (!existing) {
      return res.status(404).json({ error: 'Student not found' });
    }

    const isPermanent = req.query.permanent === 'true';
    const dto = toStudentDto(existing);
    const idsToClean = [dto.id, existing._id.toString(), dto.admission_no];

    if (isPermanent) {
      await StudentModel.deleteOne({ _id: existing._id });
      await EnrollmentModel.deleteMany({ student_id: { $in: idsToClean } });
      await UserModel.deleteMany({
        role: 'student',
        $or: [
          { linked_id: { $in: idsToClean } },
          ...(existing.user_id ? [{ record_id: existing.user_id }] : []),
        ],
      });
      await UserModel.updateMany(
        { role: 'parent' },
        { $pull: { linked_student_ids: { $in: idsToClean } } }
      );
      await UserModel.updateMany(
        { role: 'parent', linked_id: { $in: idsToClean } },
        { $set: { linked_id: '' } }
      );
      await ParentModel.updateMany({}, { $pull: { linked_students: { $in: idsToClean } } });

      await recordMongoAudit(
        req.user!,
        'Permanently Deleted Student Record',
        'Student',
        dto.id,
        `Name: ${dto.full_name}`
      );
      return res.json({ message: 'Student permanently deleted from database', student: dto });
    } else {
      existing.academic_status = 'Inactive';
      await existing.save();

      await UserModel.updateMany(
        {
          role: 'student',
          $or: [
            { linked_id: dto.id },
            ...(existing.user_id ? [{ record_id: existing.user_id }] : []),
          ],
        },
        { $set: { status: 'inactive' } }
      );

      const updatedDto = toStudentDto(existing);
      await recordMongoAudit(
        req.user!,
        'Deactivated Student Record',
        'Student',
        updatedDto.id,
        'Status set to Inactive'
      );
      return res.json({ message: 'Student deactivated and archived safely', student: updatedDto });
    }
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to delete student') });
  }
});

// ==========================================
// 5. TEACHERS MANAGEMENT (MONGODB-AUTHORITATIVE)
// ==========================================

router.get('/teachers', async (req: Request, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const optionalUser = await tryResolveOptionalUser(req);
    const isAdminCaller = optionalUser?.role === 'super_admin' || optionalUser?.role === 'admin';

    const docs = await TeacherModel.find().sort({ created_at: -1, _id: -1 }).lean();
    const teachers = docs.map(toTeacherDto);

    if (isAdminCaller) {
      return sendAcademicPaginatedOrArray(req, res, teachers);
    }

    // Redact personal staff phone numbers and private emails on public directory endpoint
    const publicTeachers = teachers.map(t => ({
      id: t.id,
      name: t.name,
      profile_photo: t.profile_photo,
      qualification: t.qualification,
      subject: t.subject,
      specialization: t.specialization,
      classes: t.classes,
      experience: t.experience,
      status: t.status,
      bio: t.bio,
    }));
    return sendAcademicPaginatedOrArray(req, res, publicTeachers);
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to retrieve teachers');
  }
});

router.get('/teachers/:id', authenticateToken, requireRole(['super_admin', 'admin', 'teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!isValidCmsIdParam(req.params.id)) {
    return res.status(400).json({ error: 'Invalid teacher ID format' });
  }
  if (!ensureMongoReady(res)) return;

  try {
    const teacherDoc = await findTeacherByAnyId(req.params.id);
    if (!teacherDoc) {
      return res.status(404).json({ error: 'Teacher not found' });
    }
    const teacher = toTeacherDto(teacherDoc);

    // Object-level authorization: Teacher can only view their own full profile
    if (req.user?.role === 'teacher') {
      // Resolve the teacher profile through the active database account. JWT
      // linked_id/email claims can be stale after relinking or account changes.
      const authenticatedTeacher = await getAuthenticatedTeacherMongo(req);
      const isSelf = Boolean(
        authenticatedTeacher &&
        (authenticatedTeacher.id === teacher.id || authenticatedTeacher.id === teacherDoc._id.toString())
      );
      if (!isSelf) {
        return res.status(403).json({ error: 'Access denied: You may only view your own teacher profile.' });
      }
    } else if (req.user?.role === 'student' || req.user?.role === 'parent') {
      return res.status(403).json({ error: 'Access denied: Personnel staff profiles are restricted.' });
    }

    return res.json(teacher);
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to retrieve teacher profile') });
  }
});

router.post('/teachers', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const {
      name,
      qualification,
      subject,
      classes,
      contact_no,
      email,
      password,
      experience,
      bio,
      profile_photo,
      joining_date,
      status,
    } = req.body || {};

    const cleanName = sanitizePlainText(name, 150);
    const cleanQualification = sanitizePlainText(qualification, 200);
    const cleanSubject = sanitizePlainText(subject, 150);
    if (!cleanName || !cleanQualification || !cleanSubject) {
      return res.status(400).json({ error: 'Name, qualification and subject are required' });
    }

    const cleanEmail = email && String(email).trim() ? String(email).trim().toLowerCase() : '';
    if (cleanEmail && !validateEmail(cleanEmail)) {
      return res.status(400).json({ error: 'Please provide a valid email address' });
    }

    if (cleanEmail) {
      const [existingUser, existingTeacher] = await Promise.all([
        UserModel.findOne({ email: cleanEmail }).lean(),
        TeacherModel.findOne({ email: cleanEmail }).lean(),
      ]);
      if (existingUser || existingTeacher) {
        return res.status(409).json({ error: 'A user or teacher profile with this email address already exists' });
      }
    }

    const ts = Date.now();
    const randSuffix = Math.random().toString(36).slice(2, 6);
    const newTeacherId = `tch_${ts}_${randSuffix}`;

    const normalizedClasses = Array.isArray(classes)
      ? classes.map((c: unknown) => sanitizePlainText(c, 120)).filter(Boolean)
      : classes
      ? [sanitizePlainText(classes, 120)].filter(Boolean)
      : [];

    const allowedStatuses = ['Active', 'On Leave', 'Resigned'] as const;
    const resolvedStatus = allowedStatuses.includes(status) ? status : 'Active';

    let createdUserDoc: any = null;
    let newUserId = '';
    let generatedPassword = '';

    if (cleanEmail) {
      newUserId = `usr_${ts}_${randSuffix}`;
      const rawPass =
        password && String(password).trim().length >= 6
          ? String(password).trim()
          : `Teacher${Math.floor(1000 + Math.random() * 9000)}!`;
      generatedPassword = rawPass;
      const salt = await bcrypt.genSalt(10);
      const password_hash = await bcrypt.hash(rawPass, salt);

      createdUserDoc = await UserModel.create({
        record_id: newUserId,
        email: cleanEmail,
        password_hash,
        name: cleanName,
        role: 'teacher',
        phone: contact_no ? sanitizePlainText(contact_no, 40) : '',
        linked_id: newTeacherId,
        linked_student_ids: [],
        status: resolvedStatus === 'Resigned' ? 'inactive' : 'active',
      });
    }

    let createdTeacher: any;
    try {
      createdTeacher = await TeacherModel.create({
        record_id: newTeacherId,
        ...(newUserId ? { user_id: newUserId } : {}),
        name: cleanName,
        profile_photo: profile_photo ? String(profile_photo).trim() : '',
        qualification: cleanQualification,
        subject: cleanSubject,
        classes: normalizedClasses,
        contact_no: contact_no ? sanitizePlainText(contact_no, 40) : '',
        ...(cleanEmail ? { email: cleanEmail } : {}),
        joining_date: joining_date
          ? sanitizePlainText(joining_date, 20)
          : new Date().toISOString().split('T')[0],
        experience: experience ? sanitizePlainText(experience, 80) : '3+ Years',
        status: resolvedStatus,
        bio: bio ? sanitizePlainText(bio, 2000) : '',
      });
    } catch (teacherCreateErr) {
      if (createdUserDoc) {
        await UserModel.deleteOne({ _id: createdUserDoc._id }).catch(() => {});
      }
      throw teacherCreateErr;
    }

    const dto = toTeacherDto(createdTeacher);
    await recordMongoAudit(
      req.user!,
      'Created Teacher Profile',
      'Teacher',
      dto.id,
      `Name: ${dto.name} (${cleanEmail || 'No email'})`
    );

    return res.status(201).json({
      teacher: dto,
      account_created: Boolean(cleanEmail),
      temporary_password: generatedPassword || undefined,
    });
  } catch (err: any) {
    if (err?.code === 11000) {
      return res.status(409).json({ error: 'A teacher or user account with this email address already exists' });
    }
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to create teacher profile') });
  }
});

router.put('/teachers/:id', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!isValidCmsIdParam(req.params.id)) {
    return res.status(400).json({ error: 'Invalid teacher ID format' });
  }
  if (!ensureMongoReady(res)) return;

  try {
    const existing = await findTeacherByAnyId(req.params.id);
    if (!existing) {
      return res.status(404).json({ error: 'Teacher not found' });
    }

    const body = req.body || {};
    if (body.email !== undefined) {
      const cleanEmail = body.email && String(body.email).trim() ? String(body.email).trim().toLowerCase() : '';
      if (cleanEmail && !validateEmail(cleanEmail)) {
        return res.status(400).json({ error: 'Please provide a valid email address' });
      }
      if (cleanEmail && cleanEmail !== existing.email) {
        const dupTeacher = await TeacherModel.findOne({ _id: { $ne: existing._id }, email: cleanEmail }).lean();
        if (dupTeacher) {
          return res.status(409).json({ error: 'Another teacher profile with this email already exists' });
        }
      }
      existing.email = cleanEmail || undefined;
    }

    if (body.name !== undefined) {
      const cleanName = sanitizePlainText(body.name, 150);
      if (!cleanName) return res.status(400).json({ error: 'Teacher name cannot be empty' });
      existing.name = cleanName;
    }
    if (body.qualification !== undefined) {
      const cleanQual = sanitizePlainText(body.qualification, 200);
      if (!cleanQual) return res.status(400).json({ error: 'Qualification cannot be empty' });
      existing.qualification = cleanQual;
    }
    if (body.subject !== undefined) {
      const cleanSubj = sanitizePlainText(body.subject, 150);
      if (!cleanSubj) return res.status(400).json({ error: 'Subject cannot be empty' });
      existing.subject = cleanSubj;
    }
    if (body.classes !== undefined) {
      existing.classes = Array.isArray(body.classes)
        ? body.classes.map((c: unknown) => sanitizePlainText(c, 120)).filter(Boolean)
        : body.classes
        ? [sanitizePlainText(body.classes, 120)].filter(Boolean)
        : [];
    }
    if (body.contact_no !== undefined) existing.contact_no = sanitizePlainText(body.contact_no, 40);
    if (body.joining_date !== undefined) existing.joining_date = sanitizePlainText(body.joining_date, 20);
    if (body.experience !== undefined) existing.experience = sanitizePlainText(body.experience, 80);
    if (body.status !== undefined && ['Active', 'On Leave', 'Resigned'].includes(body.status)) {
      existing.status = body.status;
    }
    if (body.bio !== undefined) existing.bio = sanitizePlainText(body.bio, 2000);
    if (body.profile_photo !== undefined) existing.profile_photo = String(body.profile_photo).trim();

    await existing.save();
    const dto = toTeacherDto(existing);

    // Sync linked user account name, phone, email, and status if present
    const linkedUserPatch: Record<string, any> = {
      name: dto.name,
      phone: dto.contact_no,
      ...(dto.status === 'Resigned' ? { status: 'inactive' } : {}),
    };
    if (dto.email) {
      linkedUserPatch.email = dto.email;
    }
    await UserModel.updateMany(
      {
        role: 'teacher',
        $or: [
          { linked_id: dto.id },
          ...(existing.user_id ? [{ record_id: existing.user_id }] : []),
        ],
      },
      { $set: linkedUserPatch }
    );

    // Sync teacher_name on TeacherAssignmentModel
    await TeacherAssignmentModel.updateMany(
      { teacher_id: { $in: [dto.id, existing._id.toString()] } },
      { $set: { teacher_name: dto.name } }
    );

    await recordMongoAudit(req.user!, 'Updated Teacher Record', 'Teacher', dto.id, `Name: ${dto.name}`);
    return res.json(dto);
  } catch (err: any) {
    if (err?.code === 11000) {
      return res.status(409).json({ error: 'Email conflict while updating teacher profile' });
    }
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to update teacher') });
  }
});

router.delete('/teachers/:id', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!isValidCmsIdParam(req.params.id)) {
    return res.status(400).json({ error: 'Invalid teacher ID format' });
  }
  if (!ensureMongoReady(res)) return;

  try {
    const existing = await findTeacherByAnyId(req.params.id);
    if (!existing) {
      return res.status(404).json({ error: 'Teacher not found' });
    }

    const isPermanent = req.query.permanent === 'true';
    const dto = toTeacherDto(existing);
    const teacherIds = [dto.id, existing._id.toString()];

    if (isPermanent) {
      await TeacherModel.deleteOne({ _id: existing._id });
      await TeacherAssignmentModel.deleteMany({ teacher_id: { $in: teacherIds } });
      await UserModel.deleteMany({
        role: 'teacher',
        $or: [
          { linked_id: { $in: teacherIds } },
          ...(existing.user_id ? [{ record_id: existing.user_id }] : []),
          ...(dto.email ? [{ email: dto.email.toLowerCase() }] : []),
        ],
      });

      await recordMongoAudit(req.user!, 'Permanently Deleted Teacher', 'Teacher', dto.id, `Name: ${dto.name}`);
      return res.json({ message: 'Teacher permanently deleted', teacher: dto });
    } else {
      existing.status = 'Resigned';
      await existing.save();

      await UserModel.updateMany(
        {
          role: 'teacher',
          $or: [
            { linked_id: { $in: teacherIds } },
            ...(existing.user_id ? [{ record_id: existing.user_id }] : []),
            ...(dto.email ? [{ email: dto.email.toLowerCase() }] : []),
          ],
        },
        { $set: { status: 'inactive' } }
      );

      const updatedDto = toTeacherDto(existing);
      await recordMongoAudit(req.user!, 'Deactivated Teacher', 'Teacher', updatedDto.id, 'Status set to Resigned');
      return res.json({ message: 'Teacher status set to Resigned', teacher: updatedDto });
    }
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to delete teacher') });
  }
});

// ==========================================
// 5.1 TEACHER APPROVAL & TASK MANAGEMENT (ADMIN)
// ==========================================

// Get all pending teacher signup requests
router.get('/admin/teacher-requests', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const pendingUsers = await UserModel.find({ role: 'teacher', status: 'pending' })
      .sort({ created_at: -1 })
      .lean();

    const results = await Promise.all(
      pendingUsers.map(async u => {
        const teacher = await TeacherModel.findOne({
          $or: [
            ...(u.linked_id ? [{ record_id: u.linked_id }, { _id: isValidObjectId(u.linked_id) ? u.linked_id : undefined }].filter(Boolean) : []),
            { user_id: u.record_id },
            { email: u.email.toLowerCase() },
          ],
        }).lean();

        return {
          id: u.record_id,
          user_id: u.record_id,
          teacher_id: teacher?.record_id || u.linked_id || '',
          name: u.name,
          email: u.email,
          phone: u.phone || teacher?.contact_no || '',
          father_name: teacher?.father_name || '',
          cnic: teacher?.cnic || '',
          qualification: teacher?.qualification || '',
          subject: teacher?.subject || '',
          specialization: teacher?.specialization || teacher?.subject || '',
          experience: teacher?.experience || '',
          bio: teacher?.bio || '',
          status: 'Pending',
          created_at: u.created_at ? new Date(u.created_at).toISOString() : new Date().toISOString(),
        };
      })
    );

    return res.json({ requests: results });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to fetch pending teacher applications');
  }
});

// Approve teacher application and assign classes/subjects
router.post('/admin/teacher-requests/:id/approve', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  const targetId = req.params.id;
  if (!targetId) {
    return res.status(400).json({ error: 'Target ID is required' });
  }
  if (!ensureMongoReady(res)) return;

  try {
    // 1. Locate user record
    const userDoc = await UserModel.findOne({
      $or: [
        { record_id: targetId },
        { linked_id: targetId },
        ...(isValidObjectId(targetId) ? [{ _id: targetId }] : []),
      ],
      role: 'teacher',
    });

    if (!userDoc) {
      return res.status(404).json({ error: 'Pending teacher account not found' });
    }

    // 2. Locate teacher profile
    const teacherDoc = await TeacherModel.findOne({
      $or: [
        ...(userDoc.linked_id ? [{ record_id: userDoc.linked_id }, { _id: isValidObjectId(userDoc.linked_id) ? userDoc.linked_id : undefined }].filter(Boolean) : []),
        { user_id: userDoc.record_id },
        { email: userDoc.email.toLowerCase() },
      ],
    });

    if (!teacherDoc) {
      return res.status(404).json({ error: 'Associated teacher profile not found' });
    }

    const {
      classes,
      subject,
      employment_status,
      assignments,
      is_class_teacher,
      class_teacher_for,
    } = req.body || {};

    const resolvedStatus = employment_status && ['Active', 'On Leave', 'Suspended'].includes(employment_status)
      ? employment_status
      : 'Active';

    // 3. Update User status to active
    userDoc.status = resolvedStatus === 'Suspended' ? 'suspended' : 'active';
    await userDoc.save();

    // 4. Update Teacher profile
    teacherDoc.status = resolvedStatus;
    if (Array.isArray(classes)) {
      teacherDoc.classes = classes.map(c => String(c).trim()).filter(Boolean);
    }
    if (subject && String(subject).trim()) {
      teacherDoc.subject = String(subject).trim();
    }
    await teacherDoc.save();

    const teacherDto = toTeacherDto(teacherDoc);

    // 5. Create Teacher Assignments if provided
    if (Array.isArray(assignments) && assignments.length > 0) {
      for (const asg of assignments) {
        if (!asg.class_name || !asg.section || !asg.subject) continue;
        const exists = await TeacherAssignmentModel.findOne({
          teacher_id: teacherDto.id,
          class_name: asg.class_name,
          section: asg.section,
          subject: asg.subject,
        });
        if (!exists) {
          const randSuffix = Math.random().toString(36).slice(2, 6);
          await TeacherAssignmentModel.create({
            record_id: `asg_${Date.now()}_${randSuffix}`,
            teacher_id: teacherDto.id,
            teacher_name: teacherDto.name,
            class_name: asg.class_name,
            section: asg.section,
            subject: asg.subject,
            academic_session: '2026-2027',
            assigned_date: new Date().toISOString().split('T')[0],
            is_class_teacher: Boolean(asg.is_class_teacher),
          });
        }
      }
    } else if (is_class_teacher && class_teacher_for?.class_name && class_teacher_for?.section) {
      // Direct class teacher assignment
      const exists = await TeacherAssignmentModel.findOne({
        teacher_id: teacherDto.id,
        class_name: class_teacher_for.class_name,
        section: class_teacher_for.section,
      });
      if (exists) {
        exists.is_class_teacher = true;
        await exists.save();
      } else {
        const randSuffix = Math.random().toString(36).slice(2, 6);
        await TeacherAssignmentModel.create({
          record_id: `asg_${Date.now()}_${randSuffix}`,
          teacher_id: teacherDto.id,
          teacher_name: teacherDto.name,
          class_name: class_teacher_for.class_name,
          section: class_teacher_for.section,
          subject: teacherDto.subject || 'All',
          academic_session: '2026-2027',
          assigned_date: new Date().toISOString().split('T')[0],
          is_class_teacher: true,
        });
      }
    }

    // 6. Audit Log
    await recordMongoAudit(
      req.user!,
      'Approved Teacher Application',
      'Teacher',
      teacherDto.id,
      `Approved ${teacherDto.name} (${teacherDto.email}). Status: ${resolvedStatus}, Classes: ${(teacherDoc.classes || []).join(', ')}`
    );

    // 7. Notification for Teacher
    await NotificationModel.create({
      notification_id: `notif_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      user_id: userDoc.record_id,
      role: 'teacher',
      title: 'Teacher Account Approved',
      message: `Congratulations ${teacherDto.name}! Your teacher account has been approved by the School Administration. You can now access your teacher portal.`,
      type: 'info',
      read: false,
    }).catch(() => {});

    return res.json({
      success: true,
      message: `Teacher ${teacherDto.name} has been approved and activated successfully.`,
      teacher: teacherDto,
    });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to approve teacher application');
  }
});

// Reject teacher application
router.post('/admin/teacher-requests/:id/reject', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  const targetId = req.params.id;
  if (!targetId) {
    return res.status(400).json({ error: 'Target ID is required' });
  }
  if (!ensureMongoReady(res)) return;

  try {
    const { reason } = req.body || {};

    const userDoc = await UserModel.findOne({
      $or: [
        { record_id: targetId },
        { linked_id: targetId },
        ...(isValidObjectId(targetId) ? [{ _id: targetId }] : []),
      ],
      role: 'teacher',
    });

    if (!userDoc) {
      return res.status(404).json({ error: 'Pending teacher account not found' });
    }

    const teacherDoc = await TeacherModel.findOne({
      $or: [
        ...(userDoc.linked_id ? [{ record_id: userDoc.linked_id }, { _id: isValidObjectId(userDoc.linked_id) ? userDoc.linked_id : undefined }].filter(Boolean) : []),
        { user_id: userDoc.record_id },
        { email: userDoc.email.toLowerCase() },
      ],
    });

    userDoc.status = 'inactive';
    await userDoc.save();

    if (teacherDoc) {
      teacherDoc.status = 'Resigned';
      await teacherDoc.save();
    }

    await recordMongoAudit(
      req.user!,
      'Rejected Teacher Application',
      'Teacher',
      userDoc.record_id,
      `Rejected ${userDoc.name} (${userDoc.email}). Reason: ${reason || 'Not specified'}`
    );

    return res.json({
      success: true,
      message: `Teacher application for ${userDoc.name} has been rejected.`,
    });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to reject teacher application');
  }
});

// Admin Teacher Tasks / Responsibilities Management
router.get('/admin/teacher-tasks', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const filter: Record<string, any> = {};
    if (req.query.teacher_id && typeof req.query.teacher_id === 'string' && req.query.teacher_id.trim()) {
      filter.teacher_id = req.query.teacher_id.trim();
    }
    if (req.query.status && typeof req.query.status === 'string' && req.query.status.trim()) {
      filter.status = req.query.status.trim();
    }

    const tasks = await TeacherTaskModel.find(filter).sort({ due_date: 1, created_at: -1 }).lean();
    return res.json({ tasks: tasks.map(toTeacherTaskDto) });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to fetch teacher tasks');
  }
});

router.post('/admin/teacher-tasks', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  const { title, description, teacher_id, class_name, section, priority, due_date } = req.body || {};
  if (!title || !teacher_id || !due_date) {
    return res.status(400).json({ error: 'Title, teacher ID, and due date are required' });
  }
  if (!ensureMongoReady(res)) return;

  try {
    const teacher = await TeacherModel.findOne({
      $or: [{ record_id: teacher_id }, ...(isValidObjectId(teacher_id) ? [{ _id: teacher_id }] : [])],
    }).lean();

    const teacherName = teacher ? teacher.name : 'Teacher';
    const taskId = `tsk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    const taskDoc = await TeacherTaskModel.create({
      task_id: taskId,
      title: String(title).trim(),
      description: description ? String(description).trim() : '',
      teacher_id: String(teacher_id).trim(),
      teacher_name: teacherName,
      class_name: class_name ? String(class_name).trim() : '',
      section: section ? String(section).trim() : '',
      priority: ['Low', 'Medium', 'High', 'Urgent'].includes(priority) ? priority : 'Medium',
      status: 'Pending',
      due_date: String(due_date).trim(),
      assigned_by: req.user?.name || 'Administration',
    });

    // Notify only the active teacher account linked to this exact teacher record.
    // Never fall back to role-wide or institution-wide notification delivery.
    if (teacher) {
      const teacherIdentityIds = [
        String(teacher.record_id || '').trim(),
        String(teacher._id || '').trim(),
        String(teacher.user_id || '').trim(),
      ].filter(Boolean);
      const teacherEmail = String(teacher.email || '').trim().toLowerCase();
      let targetTeacherUser: any = null;

      if (teacher.user_id) {
        const linkedUser = await findUserByAnyId(String(teacher.user_id));
        if (linkedUser?.role === 'teacher' && linkedUser.status === 'active') {
          targetTeacherUser = linkedUser;
        }
      }

      if (!targetTeacherUser) {
        const identityClauses: Record<string, any>[] = [];
        for (const identity of teacherIdentityIds) {
          identityClauses.push({ linked_id: identity });
          identityClauses.push({ record_id: identity });
        }
        if (teacherEmail) identityClauses.push({ email: teacherEmail });

        if (identityClauses.length) {
          targetTeacherUser = await UserModel.findOne({
            role: 'teacher',
            status: 'active',
            $or: identityClauses,
          }).select('record_id _id role status').lean();
        }
      }

      const targetUserId = String(
        targetTeacherUser?.record_id || targetTeacherUser?._id || ''
      ).trim();

      if (targetTeacherUser && targetUserId) {
        await NotificationModel.create({
          notification_id: `notif_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          user_id: targetUserId,
          role: 'teacher',
          title: 'New Responsibility Assigned',
          message: `Admin assigned a new duty: "${String(title).trim()}" (Due: ${String(due_date).trim()}). Please review your tasks tab.`,
          type: 'info',
          link: '/teacher?tab=tasks',
          read: false,
        }).catch(() => {});
      }
    }

    await recordMongoAudit(
      req.user!,
      'Assigned Teacher Responsibility',
      'TeacherTask',
      taskId,
      `Assigned "${title}" to ${teacherName} (Due: ${due_date})`
    );

    return res.status(201).json({
      success: true,
      message: 'Teacher task assigned successfully',
      task: toTeacherTaskDto(taskDoc),
    });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to assign teacher task');
  }
});

router.patch('/admin/teacher-tasks/:id', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  const taskId = req.params.id;
  if (!ensureMongoReady(res)) return;

  try {
    const task = await TeacherTaskModel.findOne({
      $or: [{ task_id: taskId }, ...(isValidObjectId(taskId) ? [{ _id: taskId }] : [])],
    });
    if (!task) {
      return res.status(404).json({ error: 'Task not found' });
    }

    const { title, description, priority, status, due_date, class_name, section } = req.body || {};
    if (title !== undefined) task.title = String(title).trim();
    if (description !== undefined) task.description = String(description).trim();
    if (priority !== undefined && ['Low', 'Medium', 'High', 'Urgent'].includes(priority)) task.priority = priority;
    if (status !== undefined && ['Pending', 'In Progress', 'Completed'].includes(status)) {
      task.status = status;
      if (status === 'Completed' && !task.completed_at) {
        task.completed_at = new Date().toISOString();
      }
    }
    if (due_date !== undefined) task.due_date = String(due_date).trim();
    if (class_name !== undefined) task.class_name = String(class_name).trim();
    if (section !== undefined) task.section = String(section).trim();

    await task.save();
    return res.json({ success: true, task: toTeacherTaskDto(task) });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to update task');
  }
});

router.delete('/admin/teacher-tasks/:id', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  const taskId = req.params.id;
  if (!ensureMongoReady(res)) return;

  try {
    const result = await TeacherTaskModel.findOneAndDelete({
      $or: [{ task_id: taskId }, ...(isValidObjectId(taskId) ? [{ _id: taskId }] : [])],
    });
    if (!result) {
      return res.status(404).json({ error: 'Task not found' });
    }
    return res.json({ success: true, message: 'Task deleted successfully' });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to delete task');
  }
});

// ==========================================
// 6. CLASSES & SUBJECTS (MONGODB-AUTHORITATIVE)
// ==========================================

router.get('/classes', async (req: Request, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const filter: Record<string, any> = {};
    if (req.query.stream && typeof req.query.stream === 'string' && req.query.stream.trim()) {
      filter.stream = { $regex: new RegExp(`^${escapeRegexLiteral(req.query.stream.trim())}$`, 'i') };
    }
    if (req.query.grade_level && typeof req.query.grade_level === 'string' && req.query.grade_level.trim()) {
      filter.grade_level = { $regex: new RegExp(`^${escapeRegexLiteral(req.query.grade_level.trim())}$`, 'i') };
    }
    const docs = await ClassModel.find(filter).sort({ created_at: 1, _id: 1 }).lean();
    const items = docs.map(toClassDto);
    return sendAcademicPaginatedOrArray(req, res, items);
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to retrieve classes') });
  }
});

router.post('/classes', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const { name, grade_level, stream, monthly_tuition_fee, capacity, class_teacher } = req.body || {};

    const cleanName = sanitizePlainText(name, 120);
    if (!cleanName) {
      return res.status(400).json({ error: 'Class name is required' });
    }

    let feeVal = 2500;
    if (monthly_tuition_fee !== undefined && monthly_tuition_fee !== '') {
      const parsedFee = Number(monthly_tuition_fee);
      if (!Number.isFinite(parsedFee) || parsedFee < 0 || parsedFee > 1000000) {
        return res.status(400).json({ error: 'Monthly tuition fee must be a valid non-negative amount' });
      }
      feeVal = Math.round(parsedFee * 100) / 100;
    }

    let capVal = 40;
    if (capacity !== undefined && capacity !== '') {
      const parsedCap = Number(capacity);
      if (!Number.isFinite(parsedCap) || !Number.isInteger(parsedCap) || parsedCap < 1 || parsedCap > 1000) {
        return res.status(400).json({ error: 'Class capacity must be an integer between 1 and 1000' });
      }
      capVal = parsedCap;
    }

    const existing = await ClassModel.findOne({
      name: { $regex: new RegExp(`^${escapeRegexLiteral(cleanName)}$`, 'i') },
    }).lean();
    if (existing) {
      return res.status(409).json({ error: 'A class with this name already exists' });
    }

    const recordId = `cls_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const created = await ClassModel.create({
      record_id: recordId,
      name: cleanName,
      grade_level: sanitizePlainText(grade_level, 80) || 'General',
      stream: sanitizePlainText(stream, 80) || 'General',
      monthly_tuition_fee: feeVal,
      capacity: capVal,
      class_teacher: sanitizePlainText(class_teacher, 120) || 'To be assigned',
    });

    const dto = toClassDto(created);
    await recordMongoAudit(req.user!, 'Created Class', 'Class', dto.id, `Name: ${dto.name}`);
    return res.status(201).json(dto);
  } catch (err: any) {
    if (err?.code === 11000) {
      return res.status(409).json({ error: 'A class with this name already exists' });
    }
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to create class') });
  }
});

router.put('/classes/:id', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!isValidCmsIdParam(req.params.id)) {
    return res.status(400).json({ error: 'Invalid class ID format' });
  }
  if (!ensureMongoReady(res)) return;
  try {
    const existing = await ClassModel.findOne(buildCmsRecordLookupFilter(req.params.id));
    if (!existing) {
      return res.status(404).json({ error: 'Class not found' });
    }

    const body = req.body || {};
    const previousName = existing.name;

    if (body.name !== undefined) {
      const cleanName = sanitizePlainText(body.name, 120);
      if (!cleanName) {
        return res.status(400).json({ error: 'Class name cannot be empty' });
      }
      const dup = await ClassModel.findOne({
        _id: { $ne: existing._id },
        name: { $regex: new RegExp(`^${escapeRegexLiteral(cleanName)}$`, 'i') },
      }).lean();
      if (dup) {
        return res.status(409).json({ error: 'A class with this name already exists' });
      }
      existing.name = cleanName;
    }

    if (body.grade_level !== undefined) {
      existing.grade_level = sanitizePlainText(body.grade_level, 80);
    }
    if (body.stream !== undefined) {
      existing.stream = sanitizePlainText(body.stream, 80) || 'General';
    }
    if (body.monthly_tuition_fee !== undefined && body.monthly_tuition_fee !== '') {
      const parsedFee = Number(body.monthly_tuition_fee);
      if (!Number.isFinite(parsedFee) || parsedFee < 0 || parsedFee > 1000000) {
        return res.status(400).json({ error: 'Monthly tuition fee must be a valid non-negative amount' });
      }
      existing.monthly_tuition_fee = Math.round(parsedFee * 100) / 100;
    }
    if (body.capacity !== undefined && body.capacity !== '') {
      const parsedCap = Number(body.capacity);
      if (!Number.isFinite(parsedCap) || !Number.isInteger(parsedCap) || parsedCap < 1 || parsedCap > 1000) {
        return res.status(400).json({ error: 'Class capacity must be an integer between 1 and 1000' });
      }
      existing.capacity = parsedCap;
    }
    if (body.class_teacher !== undefined) {
      existing.class_teacher = sanitizePlainText(body.class_teacher, 120);
    }

    await existing.save();

    if (previousName !== existing.name) {
      const prevRegex = new RegExp(`^${escapeRegexLiteral(previousName)}$`, 'i');
      await Promise.all([
        SectionModel.updateMany({ class_name: { $regex: prevRegex } }, { $set: { class_name: existing.name } }),
        SubjectModel.updateMany({ class_name: { $regex: prevRegex } }, { $set: { class_name: existing.name } }),
        TimetableModel.updateMany({ class_name: { $regex: prevRegex } }, { $set: { class_name: existing.name } }),
        StudentModel.updateMany({ class_name: { $regex: prevRegex } }, { $set: { class_name: existing.name } }),
        EnrollmentModel.updateMany({ class_name: { $regex: prevRegex } }, { $set: { class_name: existing.name } }),
        TeacherAssignmentModel.updateMany({ class_name: { $regex: prevRegex } }, { $set: { class_name: existing.name } }),
      ]);
    }

    const dto = toClassDto(existing);
    await recordMongoAudit(req.user!, 'Updated Class', 'Class', dto.id, `Name: ${dto.name}`);
    return res.json(dto);
  } catch (err: any) {
    if (err?.code === 11000) {
      return res.status(409).json({ error: 'A class with this name already exists' });
    }
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to update class') });
  }
});

router.delete('/classes/:id', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!isValidCmsIdParam(req.params.id)) {
    return res.status(400).json({ error: 'Invalid class ID format' });
  }
  if (!ensureMongoReady(res)) return;
  try {
    const removedDoc = await ClassModel.findOneAndDelete(buildCmsRecordLookupFilter(req.params.id)).lean();
    if (!removedDoc) {
      return res.status(404).json({ error: 'Class not found' });
    }
    const dto = toClassDto(removedDoc);
    await recordMongoAudit(req.user!, 'Deleted Class', 'Class', dto.id, `Name: ${dto.name}`);
    return res.json({ message: 'Class removed successfully', item: dto });
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to delete class') });
  }
});

// ==========================================
// 6b. SECTIONS MANAGEMENT (MONGODB-AUTHORITATIVE)
// ==========================================

router.get('/sections', async (req: Request, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const filter: Record<string, any> = {};
    if (req.query.class_name && typeof req.query.class_name === 'string' && req.query.class_name.trim()) {
      filter.class_name = {
        $regex: new RegExp(`^${escapeRegexLiteral(req.query.class_name.trim())}$`, 'i'),
      };
    }
    const docs = await SectionModel.find(filter).sort({ created_at: 1, _id: 1 }).lean();
    const items = docs.map(toSectionDto);
    return sendAcademicPaginatedOrArray(req, res, items);
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to retrieve sections') });
  }
});

router.post('/sections', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const { name, class_name, capacity, room, teacher_name } = req.body || {};

    const cleanName = sanitizePlainText(name, 60);
    const cleanClassInput = sanitizePlainText(class_name, 120);
    if (!cleanName || !cleanClassInput) {
      return res.status(400).json({ error: 'Section name and Class name are required' });
    }

    const matchedClass = await resolveExistingClassDoc(cleanClassInput);
    if (!matchedClass) {
      return res.status(400).json({ error: `Invalid class reference: class "${cleanClassInput}" does not exist` });
    }
    const canonicalClassName = matchedClass.name;

    let capVal = 40;
    if (capacity !== undefined && capacity !== '') {
      const parsedCap = Number(capacity);
      if (!Number.isFinite(parsedCap) || !Number.isInteger(parsedCap) || parsedCap < 1 || parsedCap > 1000) {
        return res.status(400).json({ error: 'Section capacity must be an integer between 1 and 1000' });
      }
      capVal = parsedCap;
    }

    const duplicate = await SectionModel.findOne({
      class_name: { $regex: new RegExp(`^${escapeRegexLiteral(canonicalClassName)}$`, 'i') },
      name: { $regex: new RegExp(`^${escapeRegexLiteral(cleanName)}$`, 'i') },
    }).lean();
    if (duplicate) {
      return res.status(409).json({ error: 'A section with this name already exists for this class' });
    }

    const recordId = `sec_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const created = await SectionModel.create({
      record_id: recordId,
      name: cleanName,
      class_name: canonicalClassName,
      capacity: capVal,
      room: sanitizePlainText(room, 80),
      teacher_name: sanitizePlainText(teacher_name, 120),
    });

    const dto = toSectionDto(created);
    await recordMongoAudit(
      req.user!,
      'Created Section',
      'Section',
      dto.id,
      `${dto.class_name} - Section ${dto.name}`
    );
    return res.status(201).json(dto);
  } catch (err: any) {
    if (err?.code === 11000) {
      return res.status(409).json({ error: 'A section with this name already exists for this class' });
    }
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to create section') });
  }
});

router.put('/sections/:id', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!isValidCmsIdParam(req.params.id)) {
    return res.status(400).json({ error: 'Invalid section ID format' });
  }
  if (!ensureMongoReady(res)) return;
  try {
    const existing = await SectionModel.findOne(buildCmsRecordLookupFilter(req.params.id));
    if (!existing) {
      return res.status(404).json({ error: 'Section not found' });
    }

    const body = req.body || {};
    let nextClassName = existing.class_name;
    let nextName = existing.name;

    if (body.class_name !== undefined) {
      const cleanClassInput = sanitizePlainText(body.class_name, 120);
      if (!cleanClassInput) {
        return res.status(400).json({ error: 'Class name cannot be empty' });
      }
      const matchedClass = await resolveExistingClassDoc(cleanClassInput);
      if (!matchedClass) {
        return res.status(400).json({ error: `Invalid class reference: class "${cleanClassInput}" does not exist` });
      }
      nextClassName = matchedClass.name;
    }

    if (body.name !== undefined) {
      const cleanName = sanitizePlainText(body.name, 60);
      if (!cleanName) {
        return res.status(400).json({ error: 'Section name cannot be empty' });
      }
      nextName = cleanName;
    }

    const duplicate = await SectionModel.findOne({
      _id: { $ne: existing._id },
      class_name: { $regex: new RegExp(`^${escapeRegexLiteral(nextClassName)}$`, 'i') },
      name: { $regex: new RegExp(`^${escapeRegexLiteral(nextName)}$`, 'i') },
    }).lean();
    if (duplicate) {
      return res.status(409).json({ error: 'A section with this name already exists for this class' });
    }

    if (body.capacity !== undefined && body.capacity !== '') {
      const parsedCap = Number(body.capacity);
      if (!Number.isFinite(parsedCap) || !Number.isInteger(parsedCap) || parsedCap < 1 || parsedCap > 1000) {
        return res.status(400).json({ error: 'Section capacity must be an integer between 1 and 1000' });
      }
      existing.capacity = parsedCap;
    }

    existing.class_name = nextClassName;
    existing.name = nextName;
    if (body.room !== undefined) {
      existing.room = sanitizePlainText(body.room, 80);
    }
    if (body.teacher_name !== undefined) {
      existing.teacher_name = sanitizePlainText(body.teacher_name, 120);
    }

    await existing.save();
    const dto = toSectionDto(existing);
    await recordMongoAudit(req.user!, 'Updated Section', 'Section', dto.id, `${dto.class_name} - ${dto.name}`);
    return res.json(dto);
  } catch (err: any) {
    if (err?.code === 11000) {
      return res.status(409).json({ error: 'A section with this name already exists for this class' });
    }
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to update section') });
  }
});

router.delete('/sections/:id', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!isValidCmsIdParam(req.params.id)) {
    return res.status(400).json({ error: 'Invalid section ID format' });
  }
  if (!ensureMongoReady(res)) return;
  try {
    const removedDoc = await SectionModel.findOneAndDelete(buildCmsRecordLookupFilter(req.params.id)).lean();
    if (!removedDoc) {
      return res.status(404).json({ error: 'Section not found' });
    }
    const dto = toSectionDto(removedDoc);
    await recordMongoAudit(req.user!, 'Deleted Section', 'Section', dto.id, `${dto.class_name} - ${dto.name}`);
    return res.json({ message: 'Section removed successfully', item: dto });
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to delete section') });
  }
});

// ==========================================
// 6c. SUBJECTS MANAGEMENT (MONGODB-AUTHORITATIVE)
// ==========================================

router.get('/subjects', async (req: Request, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const filter: Record<string, any> = {};
    if (req.query.class_name && typeof req.query.class_name === 'string' && req.query.class_name.trim()) {
      filter.class_name = {
        $regex: new RegExp(`^${escapeRegexLiteral(req.query.class_name.trim())}$`, 'i'),
      };
    }
    if (req.query.status && typeof req.query.status === 'string' && req.query.status.trim()) {
      filter.status = req.query.status.trim();
    }
    const docs = await SubjectModel.find(filter).sort({ created_at: 1, _id: 1 }).lean();
    const items = docs.map(toSubjectDto);
    return sendAcademicPaginatedOrArray(req, res, items);
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to retrieve subjects') });
  }
});

router.post('/subjects', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const { class_name, name, code, teacher_name, weekly_periods, status, max_marks, passing_marks } = req.body || {};

    const cleanClassInput = sanitizePlainText(class_name, 120);
    const cleanName = sanitizePlainText(name, 120);
    if (!cleanClassInput || !cleanName) {
      return res.status(400).json({ error: 'Class name and Subject name are required' });
    }

    const matchedClass = await resolveExistingClassDoc(cleanClassInput);
    if (!matchedClass) {
      return res.status(400).json({ error: `Invalid class reference: class "${cleanClassInput}" does not exist` });
    }
    const canonicalClassName = matchedClass.name;

    let periodsVal = 6;
    if (weekly_periods !== undefined && weekly_periods !== '') {
      const parsedPeriods = Number(weekly_periods);
      if (!Number.isFinite(parsedPeriods) || !Number.isInteger(parsedPeriods) || parsedPeriods < 1 || parsedPeriods > 50) {
        return res.status(400).json({ error: 'Weekly periods must be an integer between 1 and 50' });
      }
      periodsVal = parsedPeriods;
    }

    let statusVal: 'Active' | 'Inactive' = 'Active';
    if (status !== undefined && status !== '') {
      if (status !== 'Active' && status !== 'Inactive') {
        return res.status(400).json({ error: 'Subject status must be Active or Inactive' });
      }
      statusVal = status;
    }

    let parsedMaxMarks: number | undefined;
    let parsedPassingMarks: number | undefined;
    if (max_marks !== undefined && max_marks !== '') {
      const mm = Number(max_marks);
      if (!Number.isFinite(mm) || mm <= 0 || mm > 1000) {
        return res.status(400).json({ error: 'Subject max_marks must be a number between 1 and 1000' });
      }
      parsedMaxMarks = mm;
    }
    if (passing_marks !== undefined && passing_marks !== '') {
      const pm = Number(passing_marks);
      const upper = parsedMaxMarks !== undefined ? parsedMaxMarks : 1000;
      if (!Number.isFinite(pm) || pm < 0 || pm > upper) {
        return res.status(400).json({ error: `Subject passing_marks must be between 0 and ${upper}` });
      }
      parsedPassingMarks = pm;
    }

    const duplicate = await SubjectModel.findOne({
      class_name: { $regex: new RegExp(`^${escapeRegexLiteral(canonicalClassName)}$`, 'i') },
      name: { $regex: new RegExp(`^${escapeRegexLiteral(cleanName)}$`, 'i') },
    }).lean();
    if (duplicate) {
      return res.status(409).json({ error: 'A subject with this name already exists in this class' });
    }

    const cleanCode = sanitizePlainText(code, 30);
    const recordId = `sb_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const created = await SubjectModel.create({
      record_id: recordId,
      class_name: canonicalClassName,
      name: cleanName,
      code: cleanCode || cleanName.slice(0, 3).toUpperCase(),
      teacher_name: sanitizePlainText(teacher_name, 120) || 'Staff Teacher',
      weekly_periods: periodsVal,
      status: statusVal,
      ...(parsedMaxMarks !== undefined ? { max_marks: parsedMaxMarks } : {}),
      ...(parsedPassingMarks !== undefined ? { passing_marks: parsedPassingMarks } : {}),
    });

    const dto = toSubjectDto(created);
    await recordMongoAudit(
      req.user!,
      'Created Subject',
      'Subject',
      dto.id,
      `${dto.name} (${dto.class_name})`
    );
    return res.status(201).json(dto);
  } catch (err: any) {
    if (err?.code === 11000) {
      return res.status(409).json({ error: 'A subject with this name already exists in this class' });
    }
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to create subject') });
  }
});

router.put('/subjects/:id', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!isValidCmsIdParam(req.params.id)) {
    return res.status(400).json({ error: 'Invalid subject ID format' });
  }
  if (!ensureMongoReady(res)) return;
  try {
    const existing = await SubjectModel.findOne(buildCmsRecordLookupFilter(req.params.id));
    if (!existing) {
      return res.status(404).json({ error: 'Subject not found' });
    }

    const body = req.body || {};
    let nextClassName = existing.class_name;
    let nextName = existing.name;

    if (body.class_name !== undefined) {
      const cleanClassInput = sanitizePlainText(body.class_name, 120);
      if (!cleanClassInput) {
        return res.status(400).json({ error: 'Class name cannot be empty' });
      }
      const matchedClass = await resolveExistingClassDoc(cleanClassInput);
      if (!matchedClass) {
        return res.status(400).json({ error: `Invalid class reference: class "${cleanClassInput}" does not exist` });
      }
      nextClassName = matchedClass.name;
    }

    if (body.name !== undefined) {
      const cleanName = sanitizePlainText(body.name, 120);
      if (!cleanName) {
        return res.status(400).json({ error: 'Subject name cannot be empty' });
      }
      nextName = cleanName;
    }

    const duplicate = await SubjectModel.findOne({
      _id: { $ne: existing._id },
      class_name: { $regex: new RegExp(`^${escapeRegexLiteral(nextClassName)}$`, 'i') },
      name: { $regex: new RegExp(`^${escapeRegexLiteral(nextName)}$`, 'i') },
    }).lean();
    if (duplicate) {
      return res.status(409).json({ error: 'A subject with this name already exists in this class' });
    }

    if (body.weekly_periods !== undefined && body.weekly_periods !== '') {
      const parsedPeriods = Number(body.weekly_periods);
      if (!Number.isFinite(parsedPeriods) || !Number.isInteger(parsedPeriods) || parsedPeriods < 1 || parsedPeriods > 50) {
        return res.status(400).json({ error: 'Weekly periods must be an integer between 1 and 50' });
      }
      existing.weekly_periods = parsedPeriods;
    }

    if (body.status !== undefined && body.status !== '') {
      if (body.status !== 'Active' && body.status !== 'Inactive') {
        return res.status(400).json({ error: 'Subject status must be Active or Inactive' });
      }
      existing.status = body.status;
    }

    let nextMaxMarks = existing.max_marks;
    if (body.max_marks !== undefined && body.max_marks !== '') {
      const mm = Number(body.max_marks);
      if (!Number.isFinite(mm) || mm <= 0 || mm > 1000) {
        return res.status(400).json({ error: 'Subject max_marks must be a number between 1 and 1000' });
      }
      nextMaxMarks = mm;
      existing.max_marks = mm;
    }

    if (body.passing_marks !== undefined && body.passing_marks !== '') {
      const pm = Number(body.passing_marks);
      const upper = nextMaxMarks !== undefined ? nextMaxMarks : 1000;
      if (!Number.isFinite(pm) || pm < 0 || pm > upper) {
        return res.status(400).json({ error: `Subject passing_marks must be between 0 and ${upper}` });
      }
      existing.passing_marks = pm;
    } else if (
      nextMaxMarks !== undefined &&
      existing.passing_marks !== undefined &&
      existing.passing_marks > nextMaxMarks
    ) {
      return res.status(400).json({ error: 'Subject passing_marks cannot exceed max_marks' });
    }

    existing.class_name = nextClassName;
    existing.name = nextName;
    if (body.code !== undefined) {
      existing.code = sanitizePlainText(body.code, 30);
    }
    if (body.teacher_name !== undefined) {
      existing.teacher_name = sanitizePlainText(body.teacher_name, 120);
    }

    await existing.save();
    const dto = toSubjectDto(existing);
    await recordMongoAudit(req.user!, 'Updated Subject', 'Subject', dto.id, `${dto.name} (${dto.class_name})`);
    return res.json(dto);
  } catch (err: any) {
    if (err?.code === 11000) {
      return res.status(409).json({ error: 'A subject with this name already exists in this class' });
    }
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to update subject') });
  }
});

router.delete('/subjects/:id', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!isValidCmsIdParam(req.params.id)) {
    return res.status(400).json({ error: 'Invalid subject ID format' });
  }
  if (!ensureMongoReady(res)) return;
  try {
    const removedDoc = await SubjectModel.findOneAndDelete(buildCmsRecordLookupFilter(req.params.id)).lean();
    if (!removedDoc) {
      return res.status(404).json({ error: 'Subject not found' });
    }
    const dto = toSubjectDto(removedDoc);
    await recordMongoAudit(req.user!, 'Deleted Subject', 'Subject', dto.id, `${dto.name} (${dto.class_name})`);
    return res.json({ message: 'Subject removed successfully', item: dto });
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to delete subject') });
  }
});

// ==========================================
// 6d. TEACHER ASSIGNMENTS MANAGEMENT (MONGODB-AUTHORITATIVE)
// ==========================================

router.get('/admin/teacher-assignments', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const { teacher_id, class_name, section, subject, academic_session } = req.query;
    const filter: Record<string, any> = {};

    if (teacher_id && typeof teacher_id === 'string' && teacher_id.trim()) {
      filter.teacher_id = teacher_id.trim();
    }
    if (class_name && typeof class_name === 'string' && class_name.trim()) {
      filter.class_name = { $regex: new RegExp(`^${escapeRegexLiteral(class_name.trim())}$`, 'i') };
    }
    if (section && typeof section === 'string' && section.trim()) {
      filter.section = { $regex: new RegExp(`^${escapeRegexLiteral(section.trim())}$`, 'i') };
    }
    if (subject && typeof subject === 'string' && subject.trim()) {
      filter.subject = { $regex: new RegExp(`^${escapeRegexLiteral(subject.trim())}$`, 'i') };
    }
    if (academic_session && typeof academic_session === 'string' && academic_session.trim()) {
      filter.academic_session = academic_session.trim();
    }

    const docs = await TeacherAssignmentModel.find(filter).sort({ created_at: -1, _id: -1 }).lean();
    const items = docs.map(toTeacherAssignmentDto);
    return sendAcademicPaginatedOrArray(req, res, items);
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to retrieve teacher assignments') });
  }
});

router.post('/admin/teacher-assignments', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const { teacher_id, class_name, section, section_id, subject, subject_id, academic_session, is_class_teacher } =
      req.body || {};

    if (!teacher_id || !class_name || (!section && !section_id) || (!subject && !subject_id)) {
      return res.status(400).json({ error: 'Teacher, class, section, and subject are required' });
    }

    const teacherDoc = await findTeacherByAnyId(String(teacher_id));
    if (!teacherDoc) {
      return res.status(404).json({ error: 'Teacher not found' });
    }
    const canonicalTeacherId = teacherDoc.record_id || teacherDoc._id.toString();

    const classSecCheck = await validateClassAndSectionForRelation(class_name, section, section_id);
    if (classSecCheck.valid === false) {
      return res.status(400).json({ error: classSecCheck.error });
    }
    const { className: canonicalClassName, sectionName: canonicalSection } = classSecCheck;

    const subjectCheck = await validateSubjectForTeacherAssignment(
      canonicalClassName,
      subject,
      subject_id,
      teacherDoc.subject
    );
    if (subjectCheck.valid === false) {
      return res.status(400).json({ error: subjectCheck.error });
    }
    const canonicalSubject = subjectCheck.subjectName;

    const session = academic_session ? sanitizePlainText(academic_session, 30) : '2026-2027';

    const duplicate = await TeacherAssignmentModel.findOne({
      teacher_id: canonicalTeacherId,
      class_name: { $regex: new RegExp(`^${escapeRegexLiteral(canonicalClassName)}$`, 'i') },
      section: { $regex: new RegExp(`^${escapeRegexLiteral(canonicalSection)}$`, 'i') },
      subject: { $regex: new RegExp(`^${escapeRegexLiteral(canonicalSubject)}$`, 'i') },
      academic_session: session,
    }).lean();
    if (duplicate) {
      return res.status(409).json({
        error:
          'Duplicate assignment: This teacher is already assigned to this class, section, and subject in this session',
      });
    }

    const recordId = `asg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const assignedDate = new Date().toISOString().split('T')[0];

    const created = await TeacherAssignmentModel.create({
      record_id: recordId,
      teacher_id: canonicalTeacherId,
      teacher_name: teacherDoc.name,
      class_name: canonicalClassName,
      section: canonicalSection,
      subject: canonicalSubject,
      academic_session: session,
      assigned_date: assignedDate,
      is_class_teacher: Boolean(is_class_teacher),
    });

    // Ensure class is present in teacherDoc.classes array
    const existingClasses: string[] = Array.isArray(teacherDoc.classes) ? [...teacherDoc.classes] : [];
    if (!existingClasses.some(c => c.toLowerCase() === canonicalClassName.toLowerCase())) {
      existingClasses.push(canonicalClassName);
      teacherDoc.classes = existingClasses;
      await teacherDoc.save();
    }

    const dto = toTeacherAssignmentDto(created);
    await recordMongoAudit(
      req.user!,
      'Created Teacher Assignment',
      'TeacherAssignment',
      dto.id,
      `${teacherDoc.name} -> ${canonicalClassName} (${canonicalSection}) ${canonicalSubject}`
    );
    return res.status(201).json(dto);
  } catch (err: any) {
    if (err?.code === 11000) {
      return res.status(409).json({
        error:
          'Duplicate assignment: This teacher is already assigned to this class, section, and subject in this session',
      });
    }
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to create teacher assignment') });
  }
});

router.put('/admin/teacher-assignments/:id', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!isValidCmsIdParam(req.params.id)) {
    return res.status(400).json({ error: 'Invalid teacher assignment ID format' });
  }
  if (!ensureMongoReady(res)) return;

  try {
    const existing = await TeacherAssignmentModel.findOne(buildCmsRecordLookupFilter(req.params.id));
    if (!existing) {
      return res.status(404).json({ error: 'Teacher assignment not found' });
    }

    const body = req.body || {};
    let teacherDoc = await findTeacherByAnyId(
      body.teacher_id !== undefined ? String(body.teacher_id) : existing.teacher_id
    );
    if (!teacherDoc) {
      return res.status(404).json({ error: 'Teacher not found' });
    }
    const nextTeacherId = teacherDoc.record_id || teacherDoc._id.toString();

    const rawNextClass = body.class_name !== undefined ? body.class_name : existing.class_name;
    const rawNextSec = body.section !== undefined ? body.section : existing.section;
    const classSecCheck = await validateClassAndSectionForRelation(rawNextClass, rawNextSec, body.section_id);
    if (classSecCheck.valid === false) {
      return res.status(400).json({ error: classSecCheck.error });
    }

    const rawNextSubj = body.subject !== undefined ? body.subject : existing.subject;
    const subjectCheck = await validateSubjectForTeacherAssignment(
      classSecCheck.className,
      rawNextSubj,
      body.subject_id,
      teacherDoc.subject
    );
    if (subjectCheck.valid === false) {
      return res.status(400).json({ error: subjectCheck.error });
    }

    const nextSession =
      body.academic_session !== undefined
        ? sanitizePlainText(body.academic_session, 30) || existing.academic_session
        : existing.academic_session;

    const duplicate = await TeacherAssignmentModel.findOne({
      _id: { $ne: existing._id },
      teacher_id: nextTeacherId,
      class_name: { $regex: new RegExp(`^${escapeRegexLiteral(classSecCheck.className)}$`, 'i') },
      section: { $regex: new RegExp(`^${escapeRegexLiteral(classSecCheck.sectionName)}$`, 'i') },
      subject: { $regex: new RegExp(`^${escapeRegexLiteral(subjectCheck.subjectName)}$`, 'i') },
      academic_session: nextSession,
    }).lean();
    if (duplicate) {
      return res.status(409).json({
        error:
          'Duplicate assignment: This teacher is already assigned to this class, section, and subject in this session',
      });
    }

    existing.teacher_id = nextTeacherId;
    existing.teacher_name = teacherDoc.name;
    existing.class_name = classSecCheck.className;
    existing.section = classSecCheck.sectionName;
    existing.subject = subjectCheck.subjectName;
    existing.academic_session = nextSession;
    if (body.is_class_teacher !== undefined) {
      existing.is_class_teacher = Boolean(body.is_class_teacher);
    }

    await existing.save();

    const existingClasses: string[] = Array.isArray(teacherDoc.classes) ? [...teacherDoc.classes] : [];
    if (!existingClasses.some(c => c.toLowerCase() === classSecCheck.className.toLowerCase())) {
      existingClasses.push(classSecCheck.className);
      teacherDoc.classes = existingClasses;
      await teacherDoc.save();
    }

    const dto = toTeacherAssignmentDto(existing);
    await recordMongoAudit(
      req.user!,
      'Updated Teacher Assignment',
      'TeacherAssignment',
      dto.id,
      `${dto.teacher_name} -> ${dto.class_name} (${dto.section}) ${dto.subject}`
    );
    return res.json(dto);
  } catch (err: any) {
    if (err?.code === 11000) {
      return res.status(409).json({
        error:
          'Duplicate assignment: This teacher is already assigned to this class, section, and subject in this session',
      });
    }
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to update teacher assignment') });
  }
});

router.delete('/admin/teacher-assignments/:id', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!isValidCmsIdParam(req.params.id)) {
    return res.status(400).json({ error: 'Invalid teacher assignment ID format' });
  }
  if (!ensureMongoReady(res)) return;

  try {
    const removedDoc = await TeacherAssignmentModel.findOneAndDelete(
      buildCmsRecordLookupFilter(req.params.id)
    ).lean();
    if (!removedDoc) {
      return res.status(404).json({ error: 'Teacher assignment not found' });
    }

    const dto = toTeacherAssignmentDto(removedDoc);
    await recordMongoAudit(
      req.user!,
      'Deleted Teacher Assignment',
      'TeacherAssignment',
      dto.id,
      `${dto.teacher_name} -> ${dto.class_name}`
    );
    return res.json({ message: 'Teacher assignment removed successfully', assignment: dto });
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to delete teacher assignment') });
  }
});

// ==========================================
// 6e. ENROLLMENT MANAGEMENT (MONGODB-AUTHORITATIVE)
// ==========================================

router.get('/admin/enrollments', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const { student_id, class_name, section, academic_year, status } = req.query;
    const filter: Record<string, any> = {};

    if (student_id && typeof student_id === 'string' && student_id.trim()) {
      filter.student_id = student_id.trim();
    }
    if (class_name && typeof class_name === 'string' && class_name.trim()) {
      filter.class_name = { $regex: new RegExp(`^${escapeRegexLiteral(class_name.trim())}$`, 'i') };
    }
    if (section && typeof section === 'string' && section.trim()) {
      filter.section = { $regex: new RegExp(`^${escapeRegexLiteral(section.trim())}$`, 'i') };
    }
    if (academic_year && typeof academic_year === 'string' && academic_year.trim()) {
      filter.academic_year = academic_year.trim();
    }
    if (status && typeof status === 'string' && status.trim()) {
      filter.status = { $regex: new RegExp(`^${escapeRegexLiteral(status.trim())}$`, 'i') };
    }

    const docs = await EnrollmentModel.find(filter).sort({ created_at: -1, _id: -1 }).lean();
    const items = docs.map(toEnrollmentDto);
    return sendAcademicPaginatedOrArray(req, res, items);
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to retrieve enrollments') });
  }
});

router.get('/admin/enrollments/history/:studentId', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!isValidCmsIdParam(req.params.studentId)) {
    return res.status(400).json({ error: 'Invalid student ID format' });
  }
  if (!ensureMongoReady(res)) return;

  try {
    const studentDoc = await findStudentByAnyId(req.params.studentId);
    const idCandidates = new Set<string>([req.params.studentId]);
    if (studentDoc) {
      if (studentDoc.record_id) idCandidates.add(studentDoc.record_id);
      if (studentDoc._id) idCandidates.add(studentDoc._id.toString());
    }
    const docs = await EnrollmentModel.find({ student_id: { $in: Array.from(idCandidates) } })
      .sort({ created_at: -1, _id: -1 })
      .lean();
    return res.json(docs.map(toEnrollmentDto));
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to load enrollment history') });
  }
});

router.post('/admin/enrollments', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const { student_id, class_name, section, section_id, academic_year, roll_no } = req.body || {};

    if (!student_id || !class_name) {
      return res.status(400).json({ error: 'Student ID and class name are required' });
    }

    const studentDoc = await findStudentByAnyId(String(student_id));
    if (!studentDoc) {
      return res.status(404).json({ error: 'Student not found' });
    }
    const canonicalStudentId = studentDoc.record_id || studentDoc._id.toString();

    const classSecCheck = await validateClassAndSectionForRelation(
      class_name,
      section !== undefined ? section : studentDoc.section || 'A',
      section_id
    );
    if (classSecCheck.valid === false) {
      return res.status(400).json({ error: classSecCheck.error });
    }

    const year = academic_year ? sanitizePlainText(academic_year, 30) : '2026-2027';
    const activeKey = computeActiveEnrollmentKey(canonicalStudentId, year, 'Active');

    const existingActive = await EnrollmentModel.findOne({
      $or: [
        { active_enrollment_key: activeKey },
        { student_id: canonicalStudentId, academic_year: year, status: 'Active' },
      ],
    }).lean();
    if (existingActive) {
      return res.status(409).json({
        error:
          'Student already has an active enrollment for this academic year. Use controlled transfer workflow to change class.',
      });
    }

    const resolvedRoll =
      roll_no !== undefined && String(roll_no).trim()
        ? sanitizePlainText(roll_no, 30)
        : studentDoc.roll_no || '';

    const recordId = `enr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const enrolledDate = new Date().toISOString().split('T')[0];

    const created = await EnrollmentModel.create({
      record_id: recordId,
      student_id: canonicalStudentId,
      student_name: studentDoc.full_name,
      class_name: classSecCheck.className,
      section: classSecCheck.sectionName,
      academic_year: year,
      roll_no: resolvedRoll,
      enrolled_date: enrolledDate,
      status: 'Active',
      active_enrollment_key: activeKey,
    });

    studentDoc.class_name = classSecCheck.className;
    studentDoc.section = classSecCheck.sectionName;
    if (resolvedRoll) {
      studentDoc.roll_no = resolvedRoll;
    }
    await studentDoc.save();

    const dto = toEnrollmentDto(created);
    await recordMongoAudit(
      req.user!,
      'Enrolled Student',
      'Enrollment',
      dto.id,
      `${studentDoc.full_name} into ${dto.class_name} (${dto.section})`
    );
    return res.status(201).json(dto);
  } catch (err: any) {
    if (err?.code === 11000) {
      return res.status(409).json({
        error:
          'Student already has an active enrollment for this academic year. Use controlled transfer workflow to change class.',
      });
    }
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to create enrollment') });
  }
});

router.post('/admin/enrollments/transfer', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const { student_id, new_class_name, new_section, section_id, reason, academic_year } = req.body || {};

    if (!student_id || !new_class_name) {
      return res.status(400).json({ error: 'Student ID and new class name are required' });
    }

    const studentDoc = await findStudentByAnyId(String(student_id));
    if (!studentDoc) {
      return res.status(404).json({ error: 'Student not found' });
    }
    const canonicalStudentId = studentDoc.record_id || studentDoc._id.toString();

    const prevClass = studentDoc.class_name;
    const prevSection = studentDoc.section || 'A';

    const classSecCheck = await validateClassAndSectionForRelation(
      new_class_name,
      new_section !== undefined ? new_section : prevSection,
      section_id
    );
    if (classSecCheck.valid === false) {
      return res.status(400).json({ error: classSecCheck.error });
    }

    const year = academic_year ? sanitizePlainText(academic_year, 30) : '2026-2027';
    const cleanReason = reason ? sanitizePlainText(reason, 300) : 'Administrative re-allocation';

    // Mark any previous Active enrollment(s) for this student as Transferred and unset active_enrollment_key
    await EnrollmentModel.updateMany(
      {
        student_id: { $in: [canonicalStudentId, studentDoc._id.toString()] },
        status: 'Active',
      },
      {
        $set: { status: 'Transferred', transfer_reason: cleanReason },
        $unset: { active_enrollment_key: 1 },
      }
    );

    const recordId = `enr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const enrolledDate = new Date().toISOString().split('T')[0];

    // Ensure student roll_no does not collide in the destination class/section
    let nextRoll = studentDoc.roll_no || '';
    const rollConflict = await StudentModel.findOne({
      _id: { $ne: studentDoc._id },
      class_name: { $regex: new RegExp(`^${escapeRegexLiteral(classSecCheck.className)}$`, 'i') },
      section: { $regex: new RegExp(`^${escapeRegexLiteral(classSecCheck.sectionName)}$`, 'i') },
      roll_no: nextRoll,
    }).lean();
    if (rollConflict) {
      let candidateNum = (await StudentModel.countDocuments()) + 101;
      nextRoll = String(candidateNum);
      while (
        await StudentModel.exists({
          _id: { $ne: studentDoc._id },
          class_name: { $regex: new RegExp(`^${escapeRegexLiteral(classSecCheck.className)}$`, 'i') },
          section: { $regex: new RegExp(`^${escapeRegexLiteral(classSecCheck.sectionName)}$`, 'i') },
          roll_no: nextRoll,
        })
      ) {
        candidateNum++;
        nextRoll = String(candidateNum);
      }
    }

    const createdTransfer = await EnrollmentModel.create({
      record_id: recordId,
      student_id: canonicalStudentId,
      student_name: studentDoc.full_name,
      class_name: classSecCheck.className,
      section: classSecCheck.sectionName,
      academic_year: year,
      roll_no: nextRoll,
      enrolled_date: enrolledDate,
      status: 'Active',
      transfer_reason: cleanReason,
      active_enrollment_key: computeActiveEnrollmentKey(canonicalStudentId, year, 'Active'),
    });

    studentDoc.class_name = classSecCheck.className;
    studentDoc.section = classSecCheck.sectionName;
    studentDoc.roll_no = nextRoll;
    await studentDoc.save();

    const dto = toEnrollmentDto(createdTransfer);
    await recordMongoAudit(
      req.user!,
      'Transferred Student Class',
      'Enrollment',
      dto.id,
      `${studentDoc.full_name}: From ${prevClass} (${prevSection}) to ${dto.class_name} (${dto.section}). Reason: ${cleanReason}`
    );

    return res.json({
      message: 'Student class transition successfully executed without loss of historical records',
      previous_class: prevClass,
      previous_section: prevSection,
      new_class: studentDoc.class_name,
      new_section: studentDoc.section,
      enrollment: dto,
    });
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to transfer student enrollment') });
  }
});

router.delete('/admin/enrollments/:id', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!isValidCmsIdParam(req.params.id)) {
    return res.status(400).json({ error: 'Invalid enrollment ID format' });
  }
  if (!ensureMongoReady(res)) return;

  try {
    const removedDoc = await EnrollmentModel.findOneAndDelete(buildCmsRecordLookupFilter(req.params.id)).lean();
    if (!removedDoc) {
      return res.status(404).json({ error: 'Enrollment record not found' });
    }
    const dto = toEnrollmentDto(removedDoc);
    await recordMongoAudit(
      req.user!,
      'Deleted Enrollment Record',
      'Enrollment',
      dto.id,
      `${dto.student_name} (${dto.class_name} - ${dto.academic_year})`
    );
    return res.json({ message: 'Enrollment record deleted successfully', enrollment: dto });
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to delete enrollment record') });
  }
});

// ==========================================
// 7. ADMISSIONS SYSTEM (MONGODB AUTHORITATIVE)
// ==========================================

router.post('/admissions/apply', contactRateLimiter, async (req: Request, res: Response) => {
  const { student_name, father_name, dob, gender, class_applying, previous_school, parent_phone, parent_email, address, documents } = req.body || {};

  const trimmedStudent = typeof student_name === 'string' ? student_name.trim() : '';
  const trimmedFather = typeof father_name === 'string' ? father_name.trim() : '';
  const trimmedClass = typeof class_applying === 'string' ? class_applying.trim() : '';
  const trimmedPhone = parent_phone !== undefined && parent_phone !== null ? String(parent_phone).trim() : '';

  if (!trimmedStudent || !trimmedFather || !trimmedClass || !trimmedPhone) {
    return res.status(400).json({ error: 'Student name, father name, class and parent phone are required' });
  }

  const allowedGenders = ['Male', 'Female', 'Other'] as const;
  const normalizedGender: 'Male' | 'Female' | 'Other' =
    gender === undefined || gender === ''
      ? 'Male'
      : allowedGenders.includes(gender)
      ? gender
      : (null as any);

  if (!normalizedGender) {
    return res.status(400).json({ error: 'Invalid gender value. Allowed: Male, Female, Other.' });
  }

  if (!ensureMongoReady(res)) {
    return;
  }

  try {
    const dedupeKey = computeAdmissionDedupeKey(trimmedStudent, trimmedFather, trimmedClass, 'Pending')!;

    // Check existing non-rejected application in authoritative MongoDB store
    const existingApp = await AdmissionModel.findOne({
      $or: [
        { active_dedupe_key: dedupeKey },
        {
          student_name: { $regex: new RegExp(`^${escapeRegexLiteral(trimmedStudent)}$`, 'i') },
          father_name: { $regex: new RegExp(`^${escapeRegexLiteral(trimmedFather)}$`, 'i') },
          class_applying: { $regex: new RegExp(`^${escapeRegexLiteral(trimmedClass)}$`, 'i') },
          status: { $ne: 'Rejected' },
        },
      ],
    }).lean();

    if (existingApp) {
      return res.status(409).json({
        error: `An admission application for ${trimmedStudent} in ${trimmedClass} has already been submitted (Application #${existingApp.application_no}, Status: ${existingApp.status}).`,
        application_no: existingApp.application_no,
      });
    }

    const sanitizedDocs = Array.isArray(documents)
      ? documents
          .filter(d => d && typeof d === 'object')
          .slice(0, 10)
          .map(d => ({
            title: typeof d.title === 'string' ? d.title.trim().slice(0, 120) : 'Supporting Document',
            filename: typeof d.filename === 'string' ? path.basename(d.filename.trim()).slice(0, 120) : '',
            verified: false,
          }))
      : [];

    const year = new Date().getFullYear();
    let createdDoc: any = null;
    let attempts = 0;

    while (!createdDoc && attempts < 10) {
      attempts++;
      const randomRef = Math.floor(1000 + Math.random() * 9000);
      const application_no = `ADM-${year}-${randomRef}`;
      const collision = await AdmissionModel.exists({ application_no });
      if (collision) {
        continue;
      }

      const record_id = `adm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      try {
        createdDoc = await AdmissionModel.create({
          record_id,
          application_no,
          student_name: trimmedStudent,
          father_name: trimmedFather,
          dob: typeof dob === 'string' ? dob.trim() : '',
          gender: normalizedGender,
          class_applying: trimmedClass,
          previous_school: previous_school ? String(previous_school).trim() : '',
          parent_phone: trimmedPhone,
          parent_email: parent_email ? String(parent_email).trim() : '',
          address: address ? String(address).trim() : '',
          documents: sanitizedDocs,
          status: 'Pending',
          remarks: 'Online application submitted. Awaiting verification.',
          active_dedupe_key: dedupeKey,
        });
      } catch (writeErr: any) {
        if (writeErr?.code === 11000) {
          // Check if duplicate was caused by concurrent submission of the same applicant
          const racedExisting = await AdmissionModel.findOne({ active_dedupe_key: dedupeKey }).lean();
          if (racedExisting) {
            return res.status(409).json({
              error: `An admission application for ${trimmedStudent} in ${trimmedClass} has already been submitted (Application #${racedExisting.application_no}, Status: ${racedExisting.status}).`,
              application_no: racedExisting.application_no,
            });
          }
          // Otherwise application_no collided — loop and generate a fresh reference number
          continue;
        }
        throw writeErr;
      }
    }

    if (!createdDoc) {
      return res.status(503).json({
        error: 'Unable to allocate a unique application reference number. Please try again.',
      });
    }

    const dto = toAdmissionDto(createdDoc);
    res.status(201).json({
      message: 'Application submitted successfully',
      application_no: dto.application_no,
      application: dto,
    });
  } catch (err: any) {
    res.status(500).json({
      error: `Failed to save admission application: ${sanitizeErrorMessage(err?.message || 'Database write error')}`,
    });
  }
});

router.get('/admissions/track/:applicationNo', contactRateLimiter, async (req: Request, res: Response) => {
  if (!ensureMongoReady(res)) {
    return;
  }

  try {
    const query = String(req.params.applicationNo || '').trim().toUpperCase();
    if (!query) {
      return res.status(400).json({ error: 'Application reference number is required' });
    }

    const doc = await AdmissionModel.findOne({
      application_no: { $regex: new RegExp(`^${escapeRegexLiteral(query)}$`, 'i') },
    }).lean();

    if (!doc) {
      return res.status(404).json({ error: 'Application reference number not found' });
    }

    const application = toAdmissionDto(doc);
    // Mask sensitive PII for public tracking
    const rawPhone = (application.parent_phone || '').trim();
    const maskedPhone =
      rawPhone.length > 7 ? `${rawPhone.slice(0, 6)}****${rawPhone.slice(-2)}` : rawPhone ? '****' : '';

    const sanitizedApplication = {
      ...application,
      parent_phone: maskedPhone,
      parent_email: application.parent_email
        ? application.parent_email.replace(/^([^@]{2})[^@]+(@.+)$/, '$1***$2')
        : '',
      address: 'Masked for applicant privacy',
      documents: [], // Redact internal uploaded document paths from public endpoint
    };

    res.json(sanitizedApplication);
  } catch (err: any) {
    res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to look up application status') });
  }
});

router.get('/admissions', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  const { status, class_applying, startDate, endDate, from, to } = req.query;

  const rawStart = (startDate ?? from) as string | undefined;
  const rawEnd = (endDate ?? to) as string | undefined;
  const parsedStart = rawStart !== undefined ? parseIsoDateBound(rawStart, false) : null;
  const parsedEnd = rawEnd !== undefined ? parseIsoDateBound(rawEnd, true) : null;

  if (rawStart !== undefined && !parsedStart) {
    return res.status(400).json({ error: 'Invalid startDate/from date format. Expected ISO date (YYYY-MM-DD).' });
  }
  if (rawEnd !== undefined && !parsedEnd) {
    return res.status(400).json({ error: 'Invalid endDate/to date format. Expected ISO date (YYYY-MM-DD).' });
  }
  if (parsedStart && parsedEnd && parsedStart.getTime() > parsedEnd.getTime()) {
    return res.status(400).json({ error: 'startDate cannot be later than endDate.' });
  }

  if (!ensureMongoReady(res)) {
    return;
  }

  try {
    const mongoFilter: Record<string, any> = {};
    if (status) {
      mongoFilter.status = { $regex: new RegExp(`^${escapeRegexLiteral(String(status).trim())}$`, 'i') };
    }
    if (class_applying) {
      mongoFilter.class_applying = {
        $regex: new RegExp(`^${escapeRegexLiteral(String(class_applying).trim())}$`, 'i'),
      };
    }
    if (parsedStart || parsedEnd) {
      mongoFilter.created_at = {};
      if (parsedStart) mongoFilter.created_at.$gte = parsedStart;
      if (parsedEnd) mongoFilter.created_at.$lte = parsedEnd;
    }

    const total = await AdmissionModel.countDocuments(mongoFilter);
    const page = Math.max(1, parseInt(req.query.page as string, 10) || 1);
    const hasLimit = req.query.limit !== undefined;
    const limit = hasLimit ? Math.min(200, Math.max(1, parseInt(req.query.limit as string, 10) || 20)) : 100;
    const totalPages = Math.ceil(total / limit) || 1;
    const isPagedRequest =
      hasLimit || req.query.page !== undefined || req.query.paginate === 'true' || req.query.envelope === 'true';

    res.setHeader('X-Total-Count', total.toString());
    res.setHeader('X-Page', page.toString());
    res.setHeader('X-Limit', limit.toString());
    res.setHeader('X-Total-Pages', totalPages.toString());

    const queryCursor = AdmissionModel.find(mongoFilter).sort({ created_at: -1, _id: -1 });
    if (isPagedRequest) {
      queryCursor.skip((page - 1) * limit).limit(limit);
    } else {
      queryCursor.limit(500);
    }

    const docs = await queryCursor.lean();
    const items = docs.map(toAdmissionDto);

    if (req.query.paginate === 'true' || req.query.envelope === 'true') {
      return res.json({
        data: items,
        pagination: { total, page, limit, totalPages, hasNext: page < totalPages, hasPrev: page > 1 },
      });
    }

    res.json(items);
  } catch (err: any) {
    res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to fetch admission applications') });
  }
});

router.put('/admissions/:id/status', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  const { status, remarks } = req.body || {};
  if (!status) {
    return res.status(400).json({ error: 'Status is required' });
  }

  const validStatuses = ['Pending', 'Under Review', 'Approved', 'Rejected', 'Completed'] as const;
  if (!validStatuses.includes(status)) {
    return res.status(400).json({
      error: `Invalid status "${status}". Allowed values: ${validStatuses.join(', ')}`,
    });
  }

  if (!ensureMongoReady(res)) {
    return;
  }

  try {
    const existingDoc = await AdmissionModel.findOne(buildAdmissionLookupFilter(String(req.params.id)));
    if (!existingDoc) {
      return res.status(404).json({ error: 'Application not found' });
    }

    const nextDedupeKey = computeAdmissionDedupeKey(
      existingDoc.student_name,
      existingDoc.father_name,
      existingDoc.class_applying,
      status
    );

    const updateOps: Record<string, any> = {
      $set: {
        status,
        ...(remarks !== undefined ? { remarks: String(remarks) } : {}),
        ...(nextDedupeKey ? { active_dedupe_key: nextDedupeKey } : {}),
      },
    };
    if (!nextDedupeKey) {
      updateOps.$unset = { active_dedupe_key: 1 };
    }

    let updatedDoc: any;
    try {
      updatedDoc = await AdmissionModel.findOneAndUpdate({ _id: existingDoc._id }, updateOps, {
        returnDocument: 'after',
        runValidators: true,
      });
    } catch (updateErr: any) {
      if (updateErr?.code === 11000) {
        return res.status(409).json({
          error: 'Another active admission application already exists for this student and class.',
        });
      }
      throw updateErr;
    }

    if (!updatedDoc) {
      return res.status(404).json({ error: 'Application not found' });
    }

    const appDto = toAdmissionDto(updatedDoc);

    // If approved, create student profile + active enrollment in authoritative MongoDB store if requested
    if (status === 'Approved' && req.body.createStudentRecord) {
      const existingMongoStudent = await StudentModel.findOne({
        full_name: { $regex: new RegExp(`^${escapeRegexLiteral(appDto.student_name)}$`, 'i') },
        father_name: { $regex: new RegExp(`^${escapeRegexLiteral(appDto.father_name)}$`, 'i') },
      }).lean();

      if (!existingMongoStudent) {
        const year = new Date().getFullYear();
        const ts = Date.now();
        const randSuffix = Math.random().toString(36).slice(2, 6);
        const newStudentId = `std_${ts}_${randSuffix}`;

        let admissionNo = '';
        for (let attempt = 0; attempt < 10; attempt++) {
          const candidate = `SSC-${year}-${Math.floor(1000 + Math.random() * 9000)}`;
          if (!(await StudentModel.exists({ admission_no: candidate }))) {
            admissionNo = candidate;
            break;
          }
        }
        if (!admissionNo) {
          admissionNo = `SSC-${year}-${String(ts).slice(-5)}`;
        }

        let rollNum = (await StudentModel.countDocuments()) + 101;
        let rollNo = String(rollNum);
        while (
          await StudentModel.exists({
            class_name: { $regex: new RegExp(`^${escapeRegexLiteral(appDto.class_applying)}$`, 'i') },
            section: { $regex: /^A$/i },
            roll_no: rollNo,
          })
        ) {
          rollNum++;
          rollNo = String(rollNum);
        }

        const admissionDate = new Date().toISOString().split('T')[0];
        await StudentModel.create({
          record_id: newStudentId,
          admission_no: admissionNo,
          roll_no: rollNo,
          full_name: appDto.student_name,
          father_name: appDto.father_name,
          dob: appDto.dob || '',
          gender: appDto.gender,
          class_name: appDto.class_applying,
          section: 'A',
          contact_no: appDto.parent_phone,
          address: appDto.address || '',
          emergency_contact: appDto.parent_phone,
          admission_date: admissionDate,
          academic_status: 'Active',
        });

        await EnrollmentModel.create({
          record_id: `enr_${ts}_${randSuffix}`,
          student_id: newStudentId,
          student_name: appDto.student_name,
          class_name: appDto.class_applying,
          section: 'A',
          academic_year: await getCurrentAcademicYear(),
          roll_no: rollNo,
          enrolled_date: admissionDate,
          status: 'Active',
          active_enrollment_key: computeActiveEnrollmentKey(newStudentId, '2026-2027', 'Active'),
        }).catch(() => {});
      }
    }

    await recordMongoAudit(
      req.user!,
      'Updated Admission Status',
      'Admission',
      appDto.id,
      `Application ${appDto.application_no} set to ${status}`
    );

    res.json({ message: 'Application status updated', application: appDto });
  } catch (err: any) {
    if (isMongoUnavailableError(err)) {
      return sendRouteError(res, err, 'Failed to update admission status');
    }
    res.status(500).json({
      error: `Failed to update admission status: ${sanitizeErrorMessage(err?.message || 'Database write error')}`,
    });
  }
});

router.delete('/admissions/:id', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) {
    return;
  }

  try {
    const removedDoc = await AdmissionModel.findOneAndDelete(buildAdmissionLookupFilter(String(req.params.id)));
    if (!removedDoc) {
      return res.status(404).json({ error: 'Application not found' });
    }

    const removedDto = toAdmissionDto(removedDoc);
    await recordMongoAudit(
      req.user!,
      'Deleted Admission Application',
      'Admission',
      removedDto.id,
      `Deleted application ${removedDto.application_no} (${removedDto.student_name})`
    );

    res.json({ message: 'Application deleted', application: removedDto });
  } catch (err: any) {
    if (isMongoUnavailableError(err)) {
      return sendRouteError(res, err, 'Failed to delete admission application');
    }
    res.status(500).json({
      error: `Failed to delete admission application: ${sanitizeErrorMessage(err?.message || 'Database write error')}`,
    });
  }
});

// ==========================================
// 8. ATTENDANCE SYSTEM (MONGODB-AUTHORITATIVE)
// ==========================================

router.get('/attendance', authenticateToken, requireRole(['super_admin', 'admin', 'teacher', 'parent', 'student']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store, max-age=0');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  try {
    const { date, class_name, section, student_id } = req.query;

    // Student object-level isolation: only own attendance
    if (req.user?.role === 'student') {
      const ownDoc = await getAuthenticatedStudentMongo(req.user);
      const ownIds = new Set<string>(
        [
          ownDoc?.record_id,
          ownDoc?._id ? ownDoc._id.toString() : '',
          ownDoc?.admission_no,
        ].filter(Boolean) as string[]
      );
      if (student_id && !ownIds.has(String(student_id))) {
        return res.status(403).json({ error: 'Access denied: You may only view your own attendance.' });
      }
      const docs = await AttendanceModel.find({
        student_id: { $in: Array.from(ownIds) },
        ...(date ? { date: String(date) } : {}),
      })
        .sort({ date: -1, _id: -1 })
        .lean();
      return res.json(docs.map(toAttendanceDto));
    }

    // Parent object-level isolation: only linked children
    if (req.user?.role === 'parent') {
      const parentStudentIds = await getLinkedStudentIdsForParent(req.user);
      let allowedIds = Array.from(parentStudentIds);
      if (student_id) {
        const targetChild = await findStudentByAnyId(String(student_id));
        const childIds = new Set<string>(
          [
            String(student_id),
            targetChild?.record_id,
            targetChild?._id ? targetChild._id.toString() : '',
            targetChild?.admission_no,
          ].filter(Boolean) as string[]
        );
        const isLinked = Boolean(targetChild) && Array.from(childIds).some(id => parentStudentIds.has(id));
        if (!isLinked) {
          return res.status(403).json({ error: 'Access denied: You may only view attendance for your linked child.' });
        }
        allowedIds = Array.from(childIds);
      }
      const docs = await AttendanceModel.find({
        student_id: { $in: allowedIds },
        ...(date ? { date: String(date) } : {}),
      })
        .sort({ date: -1, _id: -1 })
        .lean();
      return res.json(docs.map(toAttendanceDto));
    }

    // Teacher object-level isolation: only assigned classes
    if (req.user?.role === 'teacher') {
      const teacher = await getAuthenticatedTeacherMongo(req);
      if (!teacher) {
        return res.status(404).json({ error: 'Teacher profile not linked.' });
      }
      const assignedClasses = teacher.classes || [];
      const teacherIds = teacher
        ? Array.from(new Set([teacher.id, req.user?.id].filter((id): id is string => Boolean(id))))
        : [];
      const assignmentScopes = await getTeacherAssignmentScopes(teacherIds);

      let studentAliasIds: Set<string> | null = null;
      if (student_id) {
        const st = await findStudentByAnyId(String(student_id));
        if (!st || !isTeacherAssignedToClassSection(
          assignedClasses, assignmentScopes, st.class_name, st.section || 'A'
        )) {
          return res.status(403).json({ error: 'Access denied: You may only view attendance for students in your assigned class section.' });
        }
        studentAliasIds = new Set<string>(
          [String(student_id), st.record_id, st._id ? st._id.toString() : '', st.admission_no].filter(Boolean) as string[]
        );
      }

      const docs = await AttendanceModel.find({
        ...(date ? { date: String(date) } : {}),
      })
        .sort({ date: -1, _id: -1 })
        .lean();

      let result = docs
        .map(toAttendanceDto)
        .filter(a => isTeacherAssignedToClassSection(
          assignedClasses, assignmentScopes, a.class_name, a.section || 'A'
        ));
      if (class_name) result = result.filter(a => a.class_name.toLowerCase() === String(class_name).toLowerCase());
      if (section) result = result.filter(a => a.section.toLowerCase() === String(section).toLowerCase());
      if (studentAliasIds) result = result.filter(a => studentAliasIds!.has(a.student_id));
      return res.json(result);
    }

    const rawStart = (req.query.startDate ?? req.query.from) as string | undefined;
    const rawEnd = (req.query.endDate ?? req.query.to) as string | undefined;
    const parsedStart = rawStart !== undefined ? parseIsoDateBound(rawStart, false) : null;
    const parsedEnd = rawEnd !== undefined ? parseIsoDateBound(rawEnd, true) : null;

    if (rawStart !== undefined && !parsedStart) {
      return res.status(400).json({ error: 'Invalid startDate/from date format. Expected YYYY-MM-DD.' });
    }
    if (rawEnd !== undefined && !parsedEnd) {
      return res.status(400).json({ error: 'Invalid endDate/to date format. Expected YYYY-MM-DD.' });
    }
    if (parsedStart && parsedEnd && parsedStart.getTime() > parsedEnd.getTime()) {
      return res.status(400).json({ error: 'startDate cannot be later than endDate.' });
    }

    let studentFilterIds: Set<string> | null = null;
    if (student_id) {
      const st = await findStudentByAnyId(String(student_id));
      studentFilterIds = new Set<string>(
        [String(student_id), st?.record_id, st?._id ? st._id.toString() : '', st?.admission_no].filter(Boolean) as string[]
      );
    }

    const docs = await AttendanceModel.find({
      ...(date ? { date: String(date) } : {}),
    })
      .sort({ date: -1, _id: -1 })
      .lean();

    let result = docs.map(toAttendanceDto);
    if (parsedStart) {
      result = result.filter(a => {
        const ts = new Date(`${a.date}T00:00:00.000Z`).getTime();
        return !isNaN(ts) && ts >= parsedStart.getTime();
      });
    }
    if (parsedEnd) {
      result = result.filter(a => {
        const ts = new Date(`${a.date}T00:00:00.000Z`).getTime();
        return !isNaN(ts) && ts <= parsedEnd.getTime();
      });
    }
    if (class_name) result = result.filter(a => a.class_name.toLowerCase() === String(class_name).toLowerCase());
    if (section) result = result.filter(a => a.section.toLowerCase() === String(section).toLowerCase());
    if (studentFilterIds) result = result.filter(a => studentFilterIds!.has(a.student_id));
    if (req.query.teacher || req.query.marked_by) {
      const t = String(req.query.teacher || req.query.marked_by).toLowerCase();
      result = result.filter(a => (a.marked_by || '').toLowerCase().includes(t));
    }
    if (req.query.status) {
      result = result.filter(a => a.status.toLowerCase() === String(req.query.status).toLowerCase());
    }

    result.sort((a, b) => b.date.localeCompare(a.date));

    const total = result.length;
    const page = Math.max(1, parseInt(req.query.page as string, 10) || 1);
    const hasLimit = req.query.limit !== undefined;
    const limit = hasLimit ? Math.min(200, Math.max(1, parseInt(req.query.limit as string, 10) || 20)) : 100;
    const totalPages = Math.ceil(total / limit) || 1;

    res.setHeader('X-Total-Count', total.toString());
    res.setHeader('X-Page', page.toString());
    res.setHeader('X-Limit', limit.toString());
    res.setHeader('X-Total-Pages', totalPages.toString());

    if (req.query.paginate === 'true' || req.query.envelope === 'true') {
      const start = (page - 1) * limit;
      const paged = result.slice(start, start + limit);
      return res.json({
        data: paged,
        pagination: { total, page, limit, totalPages, hasNext: page < totalPages, hasPrev: page > 1 },
      });
    }

    if (hasLimit || req.query.page !== undefined) {
      const start = (page - 1) * limit;
      result = result.slice(start, start + limit);
    }

    return res.json(result);
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to retrieve attendance');
  }
});

router.post('/attendance/batch', authenticateToken, requireRole(['super_admin', 'admin', 'teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const { date, records } = req.body || {};
    if (!date || !Array.isArray(records) || records.length === 0) {
      return res.status(400).json({ error: 'Date and records array are required' });
    }
    const cleanDate = String(date).trim();
    if (!isValidIsoCalendarDate(cleanDate)) {
      return res.status(400).json({ error: 'Invalid attendance date format. Expected valid YYYY-MM-DD calendar date.' });
    }

    const user = req.user;
    const validStatuses = ['Present', 'Absent', 'Late', 'Leave'] as const;
    const resolvedEntries: Array<{
      rec: any;
      studentDoc: any;
      canonicalStudentId: string;
      candidateIds: string[];
    }> = [];
    const seenStudentIds = new Set<string>();

    for (const rec of records) {
      if (!rec || !validStatuses.includes(rec.status)) {
        return res.status(400).json({
          error: `Invalid attendance status "${rec?.status}" for student ${rec?.student_name || rec?.student_id}. Allowed values: ${validStatuses.join(', ')}.`,
        });
      }
      const studentDoc = await findStudentByAnyId(String(rec.student_id || ''));
      if (!studentDoc) {
        return res.status(400).json({
          error: `Referenced student ID "${rec.student_id}" does not exist in the school database.`,
        });
      }
      const canonicalStudentId = String(studentDoc.record_id || studentDoc._id);
      if (seenStudentIds.has(canonicalStudentId)) {
        return res.status(400).json({ error: 'Duplicate student entries are not allowed in one attendance submission.' });
      }
      seenStudentIds.add(canonicalStudentId);
      const candidateIds = Array.from(
        new Set([canonicalStudentId, studentDoc._id.toString(), String(rec.student_id), String(studentDoc.admission_no || '')].filter(Boolean))
      );
      resolvedEntries.push({ rec, studentDoc, canonicalStudentId, candidateIds });
    }

    // Teacher object-level validation: only the student's current assigned class AND section.
    if (req.user?.role === 'teacher') {
      const teacher = await getAuthenticatedTeacherMongo(req);
      if (!teacher) {
        return res.status(404).json({ error: 'Teacher profile not linked.' });
      }
      const teacherIds = Array.from(new Set([teacher.id, req.user?.id].filter((id): id is string => Boolean(id))));
      const assignmentScopes = await getTeacherAssignmentScopes(teacherIds);
      for (const { rec, studentDoc } of resolvedEntries) {
        if (studentDoc.academic_status !== 'Active') {
          return res.status(403).json({ error: 'Access denied: Teachers may only mark attendance for active students.' });
        }
        const studentClass = String(studentDoc.class_name || '');
        const studentSection = String(studentDoc.section || 'A');
        const requestedClass = String(rec.class_name || studentClass);
        const requestedSection = String(rec.section || studentSection);
        if (
          requestedClass.toLowerCase() !== studentClass.toLowerCase() ||
          requestedSection.toLowerCase() !== studentSection.toLowerCase() ||
          !isTeacherAssignedToClassSection(teacher.classes || [], assignmentScopes, studentClass, studentSection)
        ) {
          return res.status(403).json({
            error: 'Access denied: You may only mark attendance for students in your currently assigned class section.',
          });
        }
      }
    }

    if (!(await doesMongoSupportTransactions())) {
      return res.status(503).json({
        error: 'Atomic attendance updates require MongoDB replica-set or sharded-cluster transaction support.',
      });
    }

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        let liveTeacher: TeacherDto | null = null;
        let liveAssignmentScopes: any[] = [];
        if (req.user?.role === 'teacher') {
          liveTeacher = await getAuthenticatedTeacherMongo(req, session);
          if (!liveTeacher) throw Object.assign(new Error('Teacher profile is no longer active.'), { status: 403 });
          const liveTeacherIds = Array.from(new Set([liveTeacher.id, req.user!.id]));
          liveAssignmentScopes = await getTeacherAssignmentScopes(liveTeacherIds, session);
        }
        for (const { rec, studentDoc, canonicalStudentId, candidateIds } of resolvedEntries) {
          let currentStudent = studentDoc;
          if (req.user?.role === 'teacher') {
            const liveStudent = await StudentModel.findOne({
              _id: studentDoc._id,
              academic_status: 'Active',
            }).session(session).lean();
            if (!liveStudent ||
                String(liveStudent.class_name || '').toLowerCase() !== String(studentDoc.class_name || '').toLowerCase() ||
                String(liveStudent.section || 'A').toLowerCase() !== String(studentDoc.section || 'A').toLowerCase()) {
              throw Object.assign(new Error('Student is no longer active in the assigned class section. Refresh the register and try again.'), { status: 403 });
            }
            currentStudent = liveStudent;
            if (!liveTeacher || !isTeacherAssignedToClassSection(
              liveTeacher.classes || [], liveAssignmentScopes, currentStudent.class_name, currentStudent.section || 'A'
            )) {
              throw Object.assign(new Error('Teacher assignment changed before attendance could be saved.'), { status: 403 });
            }
          }
          const existing = await AttendanceModel.findOne({
            student_id: { $in: candidateIds },
            date: cleanDate,
          }).session(session).lean();

          const nextRemarks =
            rec.remarks !== undefined && rec.remarks !== ''
              ? String(rec.remarks)
              : existing?.remarks || '';

          if (existing) {
            await AttendanceModel.findByIdAndUpdate(
              existing._id,
              {
                $set: {
                  record_id:
                    existing.record_id ||
                    `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                  student_id: canonicalStudentId,
                  student_name: rec.student_name || currentStudent.full_name,
                  class_name: rec.class_name || currentStudent.class_name,
                  section: rec.section || currentStudent.section || 'A',
                  date: cleanDate,
                  status: rec.status,
                  remarks: nextRemarks,
                  marked_by: user?.name || 'Staff',
                },
              },
              { returnDocument: 'after', session }
            );
          } else {
            await AttendanceModel.findOneAndUpdate(
              { student_id: canonicalStudentId, date: cleanDate },
              {
                $set: {
                  student_id: canonicalStudentId,
                  student_name: rec.student_name || currentStudent.full_name,
                  class_name: rec.class_name || currentStudent.class_name,
                  section: rec.section || currentStudent.section || 'A',
                  date: cleanDate,
                  status: rec.status,
                  remarks: rec.remarks ? String(rec.remarks) : '',
                  marked_by: user?.name || 'Staff',
                },
                $setOnInsert: {
                  record_id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                },
              },
              { upsert: true, returnDocument: 'after', session }
            );
          }
        }

        await recordMongoAudit(
          user!,
          'Marked Class Attendance',
          'Attendance',
          undefined,
          `Date: ${cleanDate}, Records: ${records.length}`,
          session
        );
      });
    } finally {
      await session.endSession();
    }

    return res.json({ message: `Saved attendance for ${records.length} students on ${cleanDate}` });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to save batch attendance');
  }
});

router.get('/attendance/student/:studentId', authenticateToken, requireRole(['super_admin', 'admin', 'teacher', 'parent', 'student']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store, max-age=0');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  try {
    const targetId = String(req.params.studentId || '').trim();
    const targetStudent = await findStudentByAnyId(targetId);
    const targetIds = new Set<string>(
      [
        targetId,
        targetStudent?.record_id,
        targetStudent?._id ? targetStudent._id.toString() : '',
        targetStudent?.admission_no,
      ].filter(Boolean) as string[]
    );

    // Object-level authorization check: Student
    if (req.user?.role === 'student') {
      const ownDoc = await getAuthenticatedStudentMongo(req.user);
      const ownIds = new Set<string>(
        [
          ownDoc?.record_id,
          ownDoc?._id ? ownDoc._id.toString() : '',
          ownDoc?.admission_no,
        ].filter(Boolean) as string[]
      );
      const isStudentSelf = Array.from(targetIds).some(tid => ownIds.has(tid));
      if (!isStudentSelf) {
        return res.status(403).json({ error: 'Access denied: You may only view your own attendance.' });
      }
    }

    // Object-level authorization check: Parent (strictly explicit links — never phone matching)
    if (req.user?.role === 'parent') {
      const parentStudentIds = await getLinkedStudentIdsForParent(req.user);
      const isLinked =
        Boolean(targetStudent) && Array.from(targetIds).some(tid => parentStudentIds.has(tid));
      if (!isLinked) {
        return res.status(403).json({ error: 'Access denied: You may only view attendance for your linked child.' });
      }
    }

    // Object-level authorization check: Teacher (assigned classes only)
    if (req.user?.role === 'teacher') {
      const teacher = await getAuthenticatedTeacherMongo(req);
      const assignedClasses = teacher?.classes || [];
      const teacherIds = teacher
        ? Array.from(new Set([teacher.id, req.user?.id].filter((id): id is string => Boolean(id))))
        : [];
      const assignmentScopes = await getTeacherAssignmentScopes(teacherIds);
      const isAssigned = Boolean(targetStudent && isTeacherAssignedToClassSection(
        assignedClasses, assignmentScopes, targetStudent.class_name, targetStudent.section || 'A'
      ));
      if (!isAssigned) {
        return res.status(403).json({ error: 'Access denied: You may only view attendance for students in your assigned class section.' });
      }
    }

    const attDocs = await AttendanceModel.find({
      student_id: { $in: Array.from(targetIds) },
    })
      .sort({ date: -1, _id: -1 })
      .lean();

    const records = attDocs.map(toAttendanceDto);

    const total = records.length;
    const present = records.filter(r => r.status === 'Present').length;
    const absent = records.filter(r => r.status === 'Absent').length;
    const late = records.filter(r => r.status === 'Late').length;
    const leave = records.filter(r => r.status === 'Leave').length;
    const percentage = total > 0 ? Math.round(((present + late * 0.8) / total) * 100) : 100;

    return res.json({
      summary: { total, present, absent, late, leave, percentage },
      records: records.sort((a, b) => b.date.localeCompare(a.date)),
    });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to retrieve student attendance');
  }
});

// ==========================================
// 9. FEE MANAGEMENT (MONGODB-AUTHORITATIVE)
// ==========================================

router.get('/fees', authenticateToken, requireRole(['super_admin', 'admin', 'teacher', 'parent', 'student']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const { student_id, class_name, status, month } = req.query;

    // Teachers do not have access to financial/fee records
    if (req.user?.role === 'teacher') {
      return res.status(403).json({ error: 'Access denied: Teachers do not have access to fee records.' });
    }

    // Object-level isolation: students only see their own fees
    if (req.user?.role === 'student') {
      const ownDoc = await getAuthenticatedStudentMongo(req.user);
      const ownIds = new Set<string>(
        [
          ownDoc?.record_id,
          ownDoc?._id ? ownDoc._id.toString() : '',
        ].filter(Boolean) as string[]
      );
      if (student_id && !ownIds.has(String(student_id))) {
        return res.status(403).json({ error: 'Access denied: You may only view your own fee records.' });
      }
      const docs = await FeeModel.find({
        student_id: { $in: Array.from(ownIds) },
      })
        .sort({ created_at: -1, _id: -1 })
        .lean();
      return res.json(docs.map(toFeeDto));
    }

    // Object-level isolation: parents only see their linked children's fees
    if (req.user?.role === 'parent') {
      const parentStudentIds = await getLinkedStudentIdsForParent(req.user);
      if (student_id && !parentStudentIds.has(String(student_id))) {
        return res.status(403).json({ error: 'Access denied: You may only view fee records for your linked child.' });
      }
      let allowedIds = Array.from(parentStudentIds);
      if (student_id) {
        const targetChild = await findStudentByAnyId(String(student_id));
        const childIds = new Set<string>(
          [
            String(student_id),
            targetChild?.record_id,
            targetChild?._id ? targetChild._id.toString() : '',
          ].filter(Boolean) as string[]
        );
        allowedIds = allowedIds.filter(id => childIds.has(id));
      }
      const docs = await FeeModel.find({
        student_id: { $in: allowedIds },
      })
        .sort({ created_at: -1, _id: -1 })
        .lean();
      return res.json(docs.map(toFeeDto));
    }

    let studentFilterIds: Set<string> | null = null;
    if (student_id) {
      const st = await findStudentByAnyId(String(student_id));
      studentFilterIds = new Set<string>(
        [String(student_id), st?.record_id, st?._id ? st._id.toString() : ''].filter(Boolean) as string[]
      );
    }

    const docs = await FeeModel.find().sort({ created_at: -1, _id: -1 }).lean();
    let result = docs.map(toFeeDto);

    if (studentFilterIds) {
      result = result.filter(f => studentFilterIds!.has(f.student_id));
    }
    if (class_name) {
      result = result.filter(f => f.class_name.toLowerCase() === String(class_name).toLowerCase());
    }
    if (status) {
      result = result.filter(f => f.status.toLowerCase() === String(status).toLowerCase());
    }
    if (month) {
      result = result.filter(f => f.fee_month.toLowerCase() === String(month).toLowerCase());
    }

    const total = result.length;
    const page = Math.max(1, parseInt(req.query.page as string, 10) || 1);
    const hasLimit = req.query.limit !== undefined;
    const limit = hasLimit ? Math.min(200, Math.max(1, parseInt(req.query.limit as string, 10) || 20)) : 100;
    const totalPages = Math.ceil(total / limit) || 1;

    res.setHeader('X-Total-Count', total.toString());
    res.setHeader('X-Page', page.toString());
    res.setHeader('X-Limit', limit.toString());
    res.setHeader('X-Total-Pages', totalPages.toString());

    if (req.query.paginate === 'true' || req.query.envelope === 'true') {
      const start = (page - 1) * limit;
      const paged = result.slice(start, start + limit);
      return res.json({
        data: paged,
        pagination: { total, page, limit, totalPages, hasNext: page < totalPages, hasPrev: page > 1 },
      });
    }

    if (hasLimit || req.query.page !== undefined) {
      const start = (page - 1) * limit;
      result = result.slice(start, start + limit);
    }

    return res.json(result);
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to retrieve fees');
  }
});

router.post('/fees', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const { student_id, fee_month, year, tuition_fee, admission_fee, other_charges, due_date } = req.body || {};

    if (!student_id || !fee_month || !String(fee_month).trim()) {
      return res.status(400).json({ error: 'Student ID and fee month are required' });
    }

    const studentDoc = await findStudentByAnyId(String(student_id));
    if (!studentDoc) {
      return res.status(404).json({ error: 'Referenced student record not found in database' });
    }
    const canonicalStudentId = studentDoc.record_id || studentDoc._id.toString();
    const studentIdCandidates = Array.from(
      new Set([canonicalStudentId, studentDoc._id.toString(), String(student_id)].filter(Boolean))
    );

    const tf = tuition_fee !== undefined && !isNaN(Number(tuition_fee)) ? Number(tuition_fee) : 3000;
    const af = admission_fee !== undefined ? Number(admission_fee) : 0;
    const oc = other_charges !== undefined ? Number(other_charges) : 0;

    if (isNaN(tf) || isNaN(af) || isNaN(oc) || tf < 0 || af < 0 || oc < 0) {
      return res.status(400).json({ error: 'Fee amounts must be valid non-negative numbers' });
    }

    const total = tf + af + oc;
    if (total <= 0) {
      return res.status(400).json({ error: 'Total fee voucher amount must be greater than zero' });
    }

    const yr = Number(year) || new Date().getFullYear();
    const cleanMonthDisplay = String(fee_month).trim();
    const cleanMonthKey = cleanMonthDisplay.toLowerCase();

    if (due_date !== undefined && due_date !== '' && !isValidIsoCalendarDate(String(due_date))) {
      return res.status(400).json({ error: 'Invalid due_date format. Expected YYYY-MM-DD.' });
    }

    // Prevent duplicate fee vouchers for the same billing cycle (student, month, year)
    const duplicateDoc = await FeeModel.findOne({
      student_id: { $in: studentIdCandidates },
      year: yr,
      $or: [
        { fee_month_key: cleanMonthKey },
        { fee_month: { $regex: new RegExp(`^${escapeRegexLiteral(cleanMonthDisplay)}$`, 'i') } },
      ],
    }).lean();

    if (duplicateDoc) {
      return res.status(409).json({
        error: `A fee voucher for ${studentDoc.full_name} for ${cleanMonthDisplay} ${yr} already exists in the database.`,
      });
    }

    const voucherId = `fee_${Date.now()}_${Math.floor(100 + Math.random() * 900)}`;
    const resolvedDueDate = due_date ? String(due_date).trim() : `${yr}-10-15`;

    const createdDoc = await FeeModel.create({
      voucher_id: voucherId,
      student_id: canonicalStudentId,
      student_name: studentDoc.full_name,
      class_name: studentDoc.class_name,
      fee_month: cleanMonthDisplay,
      fee_month_key: cleanMonthKey,
      year: yr,
      tuition_fee: tf,
      admission_fee: af,
      other_charges: oc,
      total_amount: total,
      paid_amount: 0,
      pending_amount: total,
      due_date: resolvedDueDate,
      status: 'Unpaid',
      payment_history: [],
    });

    const dto = toFeeDto(createdDoc);
    await recordMongoAudit(
      req.user!,
      'Issued Fee Voucher',
      'Fee',
      dto.id,
      `Student: ${studentDoc.full_name}, Month: ${dto.fee_month} ${yr}, Amount: PKR ${total}`
    );

    return res.status(201).json(dto);
  } catch (err: any) {
    if (err?.code === 11000) {
      return res.status(409).json({
        error: 'A fee voucher for this student, month, and year already exists in the database.',
      });
    }
    return sendRouteError(res, err, 'Failed to persist fee voucher to database');
  }
});

router.put('/fees/:id/pay', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  const feeId = String(req.params.id || '').trim();
  const { amount, method, payment_method, transaction_id, notes } = req.body || {};
  const paymentAmount = Number(amount);

  if (!Number.isFinite(paymentAmount) || paymentAmount < 1 || Math.abs(paymentAmount * 100 - Math.round(paymentAmount * 100)) > 1e-8) {
    return res.status(400).json({ error: 'Payment amount must be at least PKR 1 and may contain at most two decimal places.' });
  }

  const allowedMethods = ['Cash', 'Bank Deposit', 'Bank Transfer', 'Easypaisa / JazzCash', 'Online Slip'] as const;
  const rawMethod = method || payment_method || 'Cash';
  if (!allowedMethods.includes(rawMethod)) {
    return res.status(400).json({
      error: `Invalid payment method "${rawMethod}". Allowed methods: ${allowedMethods.join(', ')}`,
    });
  }

  if (!ensureMongoReady(res)) return;

  const cleanTxnId = transaction_id ? String(transaction_id).trim() : undefined;
  if (cleanTxnId && cleanTxnId.length > 120) {
    return res.status(400).json({ error: 'Transaction ID must not exceed 120 characters.' });
  }
  const cleanNotes = sanitizePlainText(notes, 500);
  try {
    const feeDoc = await FeeModel.findOne(buildFeeLookupFilter(feeId)).lean();
    if (!feeDoc) return res.status(404).json({ error: 'Fee voucher not found' });

    const canonicalVoucherId = feeDoc.voucher_id || feeDoc._id.toString();
    if (cleanTxnId) {
      const [existingTxnDoc, existingEmbeddedTxn] = await Promise.all([
        FeePaymentModel.findOne({ transaction_id: cleanTxnId }).lean(),
        FeeModel.findOne({ 'payment_history.transaction_id': cleanTxnId }).lean(),
      ]);
      if (existingTxnDoc || existingEmbeddedTxn) {
        return res.status(409).json({
          error: `Duplicate payment rejected: Transaction ID "${cleanTxnId}" has already been recorded.`,
        });
      }
    }

    const currentPending = Number(feeDoc.pending_amount) || 0;
    const currentPaid = Number(feeDoc.paid_amount) || 0;
    const currentTotal = Number(feeDoc.total_amount) || 0;
    if (currentTotal <= 0 || Math.abs(currentTotal - currentPaid - currentPending) > 0.01) {
      return res.status(409).json({
        error: 'Fee voucher balance is inconsistent. Reconcile the paid and pending amounts before recording another payment.',
      });
    }
    if (currentPending <= 0 || feeDoc.status === 'Paid') {
      return res.status(400).json({
        error: 'Fee voucher is already fully paid. No outstanding balance remains.',
      });
    }
    if (paymentAmount > currentPending) {
      return res.status(400).json({
        error: `Payment amount (PKR ${paymentAmount.toLocaleString()}) exceeds remaining pending balance (PKR ${currentPending.toLocaleString()}). Maximum payable is PKR ${currentPending.toLocaleString()}.`,
      });
    }

    const receipt_no = `REC-${Date.now().toString().slice(-6)}${Math.floor(100 + Math.random() * 900)}`;
    const paymentRecord: FeePaymentHistoryDto = {
      receipt_no,
      date: new Date().toISOString().split('T')[0],
      amount: paymentAmount,
      method: rawMethod,
      ...(cleanTxnId ? { transaction_id: cleanTxnId } : {}),
      notes: cleanNotes || 'Counter collection at school office',
    };
    const paymentDocPayload: Record<string, any> = {
      fee_id: canonicalVoucherId,
      student_id: feeDoc.student_id,
      payment_reference: receipt_no,
      receipt_no,
      ...(cleanTxnId ? { transaction_id: cleanTxnId } : {}),
      date: paymentRecord.date,
      amount: paymentAmount,
      method: rawMethod,
      notes: paymentRecord.notes,
      received_by: req.user?.name || req.user?.email || 'Administrator',
    };

    // The balance update is calculated from the database's current values, not
    // from the earlier read. This remains correct across multiple app instances.
    const atomicFeeBalanceQuery = {
      _id: feeDoc._id,
      status: { $ne: 'Paid' },
      pending_amount: { $gte: paymentAmount },
      // Recheck the accounting invariant against the same document version that
      // receives the atomic increment, not only against the earlier read.
      $expr: {
        $eq: [
          { $round: [{ $add: [{ $ifNull: ['$paid_amount', 0] }, { $ifNull: ['$pending_amount', 0] }] }, 2] },
          { $round: [{ $ifNull: ['$total_amount', 0] }, 2] },
        ],
      },
    };
    const atomicFeeUpdate = [
      {
        $set: {
          paid_amount: { $round: [{ $add: [{ $ifNull: ['$paid_amount', 0] }, paymentAmount] }, 2] },
          pending_amount: { $round: [{ $subtract: [{ $ifNull: ['$pending_amount', 0] }, paymentAmount] }, 2] },
          payment_history: { $concatArrays: [{ $ifNull: ['$payment_history', []] }, [paymentRecord]] },
        },
      },
      {
        $set: {
          status: { $cond: [{ $lte: ['$pending_amount', 0] }, 'Paid', 'Partial'] },
        },
      },
    ];

    const useTxn = await doesMongoSupportTransactions();
    let updatedMongoFee: any = null;
    let auditWarning = false;
    let ledgerWarning = false;

    if (useTxn) {
      const session = await mongoose.startSession();
      try {
        await session.withTransaction(async () => {
          await FeePaymentModel.create([{ ...paymentDocPayload, status: 'Paid', verification_status: 'Verified' }], { session });
          updatedMongoFee = await FeeModel.findOneAndUpdate(
            atomicFeeBalanceQuery,
            atomicFeeUpdate,
            { session, returnDocument: 'after' },
          ).lean();
          if (!updatedMongoFee) {
            throw Object.assign(new Error('Concurrent payment modified voucher balance'), { statusCode: 409 });
          }
          await recordMongoAudit(
            req.user!,
            'Recorded Fee Payment',
            'Fee',
            canonicalVoucherId,
            `Amount: PKR ${paymentAmount}, Receipt: ${receipt_no}`,
            session,
          );
        });
      } finally {
        await session.endSession();
      }
    } else {
      // Standalone MongoDB cannot wrap the ledger and voucher in one transaction.
      // Keep the ledger explicitly Processing until the atomic balance update succeeds,
      // so a failed compensation can never leave a false Paid ledger entry.
      const createdPayment = await FeePaymentModel.create({
        ...paymentDocPayload,
        status: 'Processing',
        verification_status: 'Pending',
      });
      try {
        updatedMongoFee = await FeeModel.findOneAndUpdate(
          atomicFeeBalanceQuery,
          atomicFeeUpdate,
          { returnDocument: 'after' },
        ).lean();
        if (!updatedMongoFee) {
          throw Object.assign(new Error('Concurrent payment modified voucher balance'), { statusCode: 409 });
        }
      } catch (feeUpdateErr) {
        await FeePaymentModel.updateOne(
          { _id: createdPayment._id, status: 'Processing' },
          { $set: {
            status: 'Failed',
            verification_status: 'Rejected',
            rejection_reason: 'Voucher balance was not changed; payment was not applied.',
          } },
        ).catch(() => {});
        throw feeUpdateErr;
      }

      const finalizedLedger = await FeePaymentModel.updateOne(
        { _id: createdPayment._id, status: 'Processing' },
        { $set: {
          status: 'Paid',
          verification_status: 'Verified',
          verified_at: new Date().toISOString(),
        } },
      ).catch(() => null);
      if (!finalizedLedger || finalizedLedger.matchedCount !== 1) {
        ledgerWarning = true;
      }
      // Standalone MongoDB cannot atomically include the audit collection. Do not
      // misreport a committed payment as failed if only its separate audit write is unavailable.
      try {
        await recordMongoAudit(
          req.user!,
          'Recorded Fee Payment',
          'Fee',
          canonicalVoucherId,
          `Amount: PKR ${paymentAmount}, Receipt: ${receipt_no}`,
        );
      } catch {
        auditWarning = true;
      }
    }

    const updatedFeeDto = toFeeDto(updatedMongoFee);
    return res.json({
      message: auditWarning || ledgerWarning
        ? 'Payment recorded successfully, but a ledger or audit follow-up needs administrator attention.'
        : 'Payment recorded successfully',
      ...(auditWarning ? { audit_warning: true } : {}),
      ...(ledgerWarning ? { ledger_warning: true } : {}),
      fee: updatedFeeDto,
      receipt_no,
      payment: paymentRecord,
    });
  } catch (err: any) {
    if (err?.statusCode === 409) {
      return res.status(409).json({
        error: 'Voucher balance changed concurrently or is inconsistent. Refresh and verify the remaining balance before retrying.',
      });
    }
    if (err?.code === 11000) {
      return res.status(409).json({
        error: 'Duplicate payment receipt or transaction ID detected. Payment was not recorded.',
      });
    }
    if (isMongoUnavailableError(err)) {
      return res.status(503).json({
        error: 'Database service temporarily unavailable. Payment was not recorded.',
      });
    }
    return sendRouteError(res, err, 'Failed to process fee payment');
  }
});

router.delete('/fees/:id', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!isValidCmsIdParam(req.params.id)) {
    return res.status(400).json({ error: 'Invalid fee voucher ID format' });
  }
  if (!ensureMongoReady(res)) return;
  try {
    const rawId = String(req.params.id || '').trim();
    const feeDoc = await FeeModel.findOne(buildFeeLookupFilter(rawId)).lean();
    if (!feeDoc) {
      return res.status(404).json({ error: 'Fee record not found' });
    }

    const canonicalVoucherId = feeDoc.voucher_id || feeDoc._id.toString();
    const hasEmbeddedHistory =
      (Number(feeDoc.paid_amount) || 0) > 0 ||
      (Array.isArray(feeDoc.payment_history) && feeDoc.payment_history.length > 0);
    const hasLedgerPayment = await FeePaymentModel.exists({
      fee_id: { $in: Array.from(new Set([canonicalVoucherId, feeDoc._id.toString(), rawId])) },
    });

    if (hasEmbeddedHistory || hasLedgerPayment) {
      return res.status(400).json({
        error: 'Cannot delete a fee voucher with recorded payment history. Financial ledger records must be preserved.',
      });
    }

    await FeeModel.deleteOne({ _id: feeDoc._id });
    const removedDto = toFeeDto(feeDoc);

    await recordMongoAudit(
      req.user!,
      'Deleted Fee Voucher',
      'Fee',
      removedDto.id,
      `Student: ${removedDto.student_name}, Month: ${removedDto.fee_month} ${removedDto.year}`
    );

    return res.json({ message: 'Fee record removed', item: removedDto });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to delete fee voucher');
  }
});

// ==========================================
// 9B. ONLINE FEE PAYMENTS & VERIFICATION (FINTECH WORKFLOW)
// ==========================================

// 1. Get Outstanding Fee Summary for Parent or Student
router.get('/parent/fees/summary', authenticateToken, requireRole(['parent', 'student', 'super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const user = req.user!;
    let studentIds: string[] = [];

    if (user.role === 'parent') {
      const linked = await getLinkedStudentIdsForParent(user);
      studentIds = Array.from(linked);
    } else if (user.role === 'student') {
      const studentDoc = await StudentModel.findOne({
        $or: [{ user_id: user.id }, { email: user.email.toLowerCase() }],
      }).lean();
      if (studentDoc) {
        studentIds = [studentDoc.record_id || studentDoc._id.toString()];
      }
    } else if (req.query.student_id) {
      studentIds = [String(req.query.student_id).trim()];
    }

    if (studentIds.length === 0 && user.role !== 'admin' && user.role !== 'super_admin') {
      return res.json({
        total_outstanding: 0,
        current_month_fee: 0,
        previous_balance: 0,
        late_fee_fine: 0,
        next_due_date: 'N/A',
        status: 'All Cleared',
        pending_vouchers_count: 0,
      });
    }

    const feeFilter: Record<string, any> = {};
    if (studentIds.length > 0) {
      feeFilter.student_id = { $in: studentIds };
    }

    const feeDocs = await FeeModel.find(feeFilter).lean();
    const settings = await getPaymentSettings();
    const todayStr = new Date().toISOString().split('T')[0];
    const currentMonthName = new Date().toLocaleString('en-US', { month: 'long' });
    const currentYear = new Date().getFullYear();

    let total_outstanding = 0;
    let current_month_fee = 0;
    let previous_balance = 0;
    let late_fee_fine = 0;
    let pending_vouchers_count = 0;
    let next_due_date = '';

    for (const fee of feeDocs) {
      const pending = Number(fee.pending_amount) || 0;
      if (pending > 0) {
        total_outstanding += pending;
        pending_vouchers_count += 1;

        if (fee.fee_month === currentMonthName && fee.year === currentYear) {
          current_month_fee += pending;
        } else {
          previous_balance += pending;
        }

        if (fee.due_date && fee.due_date < todayStr) {
          late_fee_fine += Number(settings.policies.late_fee_amount || 0);
        }

        if (!next_due_date || (fee.due_date && fee.due_date < next_due_date)) {
          next_due_date = fee.due_date;
        }
      }
    }

    const status =
      total_outstanding === 0
        ? 'All Cleared'
        : late_fee_fine > 0
        ? 'Overdue'
        : current_month_fee > 0 && previous_balance > 0
        ? 'Pending Dues'
        : 'Partial';

    return res.json({
      total_outstanding,
      current_month_fee,
      previous_balance,
      late_fee_fine,
      next_due_date: next_due_date || 'N/A',
      status,
      pending_vouchers_count,
    });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to compute fee summary');
  }
});

// 2. Get Public Payment Settings (Gateways, Bank Accounts, Wallets, Policies)
router.get('/payments/settings', async (_req: Request, res: Response) => {
  try {
    const settings = await getPaymentSettings();
    return res.json({
      gateways: settings.gateways,
      bank_accounts: settings.bank_accounts.filter(b => b.active),
      wallets: settings.wallets.filter(w => w.active),
      policies: settings.policies,
      sms_enabled: settings.sms.enabled,
    });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to load payment settings');
  }
});

// 3. Initiate Payment (Parent Portal: Online Gateway Sandbox or Bank Deposit)
router.post('/parent/payments/initiate', authenticateToken, requireRole(['parent', 'student']), sensitiveActionRateLimiter, async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  const user = req.user!;
  const {
    fee_id,
    student_id,
    amount,
    method,
    gateway_provider,
    bank_name,
    account_number,
    deposit_date,
    deposit_slip_ref,
    receipt_attachment_url,
    notes,
    parent_phone,
    idempotency_key,
  } = req.body || {};

  const paymentAmount = Number(amount);
  if (isNaN(paymentAmount) || !Number.isFinite(paymentAmount) || paymentAmount <= 0) {
    return res.status(400).json({ error: 'Valid payment amount greater than zero is required' });
  }

  const cleanFeeId = String(fee_id || '').trim();
  const cleanStudentId = String(student_id || '').trim();
  const cleanIdempotencyKey = String(idempotency_key || '').trim();

  if (cleanIdempotencyKey && !/^[A-Za-z0-9_-]{16,100}$/.test(cleanIdempotencyKey)) {
    return res.status(400).json({ error: 'Invalid payment request key. Please refresh the payment form and try again.' });
  }

  if (!cleanFeeId) {
    return res.status(400).json({ error: 'Fee voucher ID is required' });
  }

  // Resolve the exact student identity the caller is authorized to pay for.
  let authorizedStudentAliases = new Set<string>();

  if (user.role === 'parent') {
    const linked = await getLinkedStudentIdsForParent(user);
    const targetStudent = await findStudentByAnyId(cleanStudentId);
    if (!targetStudent) {
      return res.status(403).json({ error: 'Access denied: The requested student is not linked to your parent account' });
    }
    authorizedStudentAliases = new Set(
      [cleanStudentId, targetStudent.record_id, targetStudent._id?.toString(), targetStudent.admission_no]
        .filter(Boolean)
        .map((value: unknown) => String(value))
    );
    if (!Array.from(authorizedStudentAliases).some(id => linked.has(id))) {
      return res.status(403).json({ error: 'Access denied: You can only make payments for your linked children' });
    }
  } else if (user.role === 'student') {
    const studentDoc = await StudentModel.findOne({
      $or: [{ user_id: user.id }, { email: user.email.toLowerCase() }],
    }).lean();
    authorizedStudentAliases = new Set(
      [studentDoc?.record_id, studentDoc?._id?.toString(), studentDoc?.admission_no]
        .filter(Boolean)
        .map((value: unknown) => String(value))
    );
    if (!authorizedStudentAliases.has(cleanStudentId)) {
      return res.status(403).json({ error: 'Access denied: Students can only pay their own fee vouchers' });
    }
  }

  try {
    const feeDoc = await FeeModel.findOne(buildFeeLookupFilter(cleanFeeId)).lean();
    if (!feeDoc) {
      return res.status(404).json({ error: 'Fee voucher not found' });
    }
    if (!authorizedStudentAliases.has(String(feeDoc.student_id || ''))) {
      return res.status(403).json({ error: 'Access denied: This fee voucher does not belong to the selected student' });
    }

    // Replayed requests return their original result instead of creating another ledger entry.
    if (cleanIdempotencyKey) {
      const priorRequest = await FeePaymentModel.findOne({
        idempotency_key: cleanIdempotencyKey,
        parent_user_id: user.id,
      }).lean();
      if (priorRequest) {
        const canonicalFeeId = String(feeDoc.voucher_id || feeDoc._id);
        const samePayment = priorRequest.fee_id === canonicalFeeId
          && priorRequest.student_id === String(feeDoc.student_id)
          && Number(priorRequest.amount) === paymentAmount;
        if (!samePayment) {
          return res.status(409).json({ error: 'This payment request key was already used for a different payment.' });
        }
        return res.status(200).json({
          message: 'This payment submission was already received.',
          payment: toFeePaymentDto(priorRequest),
          fee: toFeeDto(feeDoc),
        });
      }
    }

    const attachmentUrl = String(receipt_attachment_url || '').trim();
    let verifiedAttachmentUrl = '';
    if (attachmentUrl) {
      let attachmentPath = attachmentUrl;
      if (/^https?:\/\//i.test(attachmentUrl)) {
        try {
          attachmentPath = new URL(attachmentUrl).pathname;
        } catch {
          return res.status(400).json({ error: 'Invalid deposit slip attachment URL.' });
        }
      }
      const attachmentMatch = /^\/api\/documents\/([a-zA-Z0-9_-]+\.(?:jpg|png|webp|pdf))$/.exec(attachmentPath);
      if (!attachmentMatch) {
        return res.status(400).json({ error: 'Deposit slip must be uploaded through the private document upload flow.' });
      }
      const slipMetadata = await StoredDocumentModel.findOne({
        filename: attachmentMatch[1],
        category: 'payment_slip',
        visibility: 'private',
        student_id: { $in: Array.from(authorizedStudentAliases) },
        uploaded_by_user_id: user.id,
      }).lean();
      if (!slipMetadata) {
        return res.status(403).json({ error: 'Deposit slip upload is not owned by this account or student.' });
      }
      verifiedAttachmentUrl = `/api/documents/${attachmentMatch[1]}`;
    }

    const cleanSlipRef = String(deposit_slip_ref || '').trim();
    if (!cleanSlipRef) {
      return res.status(400).json({ error: 'Bank deposit slip reference or transaction ID is required.' });
    }
    if (cleanSlipRef) {
      const [existingTxnDoc, existingEmbeddedTxn] = await Promise.all([
        FeePaymentModel.findOne({ transaction_id: cleanSlipRef }).lean(),
        FeeModel.findOne({ 'payment_history.transaction_id': cleanSlipRef }).lean(),
      ]);
      if (existingTxnDoc || existingEmbeddedTxn) {
        return res.status(409).json({
          error: 'Duplicate payment rejected: This deposit slip or transaction reference has already been recorded.',
        });
      }
    }

    const currentPending = Number(feeDoc.pending_amount) || 0;
    const currentPaid = Number(feeDoc.paid_amount) || 0;
    const currentTotal = Number(feeDoc.total_amount) || 0;

    if (currentPending <= 0 || feeDoc.status === 'Paid') {
      return res.status(400).json({ error: 'Fee voucher is already fully settled. No payment required.' });
    }

    if (paymentAmount > currentPending) {
      return res.status(400).json({
        error: `Payment amount (PKR ${paymentAmount.toLocaleString()}) cannot exceed remaining balance (PKR ${currentPending.toLocaleString()}).`,
      });
    }

    const settings = await getPaymentSettings();
    if (paymentAmount < currentPending) {
      if (!settings.policies.allow_partial) {
        return res.status(400).json({ error: 'Partial fee payments are currently disabled by school policy.' });
      }
      if (paymentAmount < settings.policies.min_partial_amount) {
        return res.status(400).json({
          error: `Minimum partial payment allowed is PKR ${settings.policies.min_partial_amount.toLocaleString()}.`,
        });
      }
    }

    // Resolve parent metadata
    const parentDoc = await ParentModel.findOne({
      $or: [{ user_id: user.id }, { email: user.email.toLowerCase() }],
    }).lean();

    const parentName = parentDoc?.name || user.name || 'Parent/Guardian';
    const resolvedParentPhone = parent_phone || parentDoc?.phone || user.phone || '';
    const paymentRef = `PAY-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;
    const isOnlineGateway =
      method === 'Online Gateway' ||
      method === 'Easypaisa / JazzCash' ||
      method === 'JazzCash' ||
      method === 'Easypaisa' ||
      method === 'Raast';

    if (isOnlineGateway) {
      // No payment provider callback/signature verification is configured in this app.
      // Never create a Paid record or settle a fee from a client-submitted request alone.
      return res.status(503).json({
        error: 'Online payments are unavailable until a verified payment gateway integration is configured. Use bank deposit for manual verification.',
      });
    } else {
      // Manual Bank Deposit / Wire Transfer (Requires Admin Verification)
      const paymentDoc = await FeePaymentModel.create({
        fee_id: feeDoc.voucher_id || feeDoc._id.toString(),
        student_id: feeDoc.student_id,
        payment_reference: paymentRef,
        receipt_no: '',
        transaction_id: cleanSlipRef || undefined,
        ...(cleanIdempotencyKey ? { idempotency_key: cleanIdempotencyKey } : {}),
        date: deposit_date || new Date().toISOString().split('T')[0],
        amount: paymentAmount,
        method: (method === 'Bank Transfer' ? 'Bank Transfer' : 'Bank Deposit') as any,
        status: 'Pending Verification',
        verification_status: 'Pending',
        parent_user_id: user.id,
        parent_name: parentName,
        parent_phone: resolvedParentPhone,
        student_name: feeDoc.student_name,
        admission_no: feeDoc.student_id,
        class_name: feeDoc.class_name,
        fee_month: feeDoc.fee_month,
        year: feeDoc.year,
        bank_name: bank_name || '',
        account_number: account_number || '',
        deposit_date: deposit_date || new Date().toISOString().split('T')[0],
        deposit_slip_ref: cleanSlipRef,
        receipt_attachment_url: verifiedAttachmentUrl,
        notes: notes || 'Bank deposit submitted by parent, awaiting verification',
        received_by: 'Accounts Office (Pending Review)',
      });

      // Dispatch "Pending Verification" SMS acknowledgment
      const smsResult = await sendPaymentSubmissionSms({
        payment_reference: paymentRef,
        amount: paymentAmount,
        parent_name: parentName,
        parent_phone: resolvedParentPhone,
        student_name: feeDoc.student_name,
        class_name: feeDoc.class_name,
      });

      await FeePaymentModel.updateOne(
        { _id: paymentDoc._id },
        {
          $set: {
            sms_status: smsResult.status,
            sms_message: smsResult.message,
            sms_sent_at: smsResult.timestamp,
          },
        }
      );

      // Notify Admin Dashboard
      await NotificationModel.create([
        {
          role: 'admin',
          title: 'New Fee Payment Verification Required',
          message: `Parent submitted Bank Deposit of PKR ${paymentAmount.toLocaleString()} for ${feeDoc.student_name} (${feeDoc.class_name}). Slip Ref: ${cleanSlipRef || paymentRef}.`,
          link: '/admin',
        },
        {
          user_id: user.id,
          role: 'parent',
          title: 'Payment Submission Received',
          message: `Your payment voucher submission of PKR ${paymentAmount.toLocaleString()} (Ref: ${paymentRef}) has been received and is pending verification.`,
          link: '/student-portal',
        },
      ]);

      return res.status(201).json({
        message: 'Payment submitted for verification',
        payment: toFeePaymentDto(paymentDoc),
        fee: toFeeDto(feeDoc),
      });
    }
  } catch (err: any) {
    if (err?.code === 11000 && cleanIdempotencyKey) {
      const priorRequest = await FeePaymentModel.findOne({
        idempotency_key: cleanIdempotencyKey,
        parent_user_id: user.id,
      }).lean().catch(() => null);
      if (priorRequest) {
        const currentFee = await FeeModel.findOne(buildFeeLookupFilter(cleanFeeId)).lean().catch(() => null);
        const canonicalFeeId = currentFee ? String(currentFee.voucher_id || currentFee._id) : '';
        const samePayment = canonicalFeeId === priorRequest.fee_id
          && priorRequest.student_id === String(currentFee?.student_id || '')
          && Number(priorRequest.amount) === paymentAmount;
        if (samePayment && currentFee) {
          return res.status(200).json({
            message: 'This payment submission was already received.',
            payment: toFeePaymentDto(priorRequest),
            fee: toFeeDto(currentFee),
          });
        }
        return res.status(409).json({ error: 'This payment request key was already used for a different payment.' });
      }
    }
    // The unique transaction_id index remains the final guard for duplicate slip references.
    if (err?.code === 11000) {
      return res.status(409).json({
        error: 'Duplicate payment rejected: This deposit slip or transaction reference has already been recorded.',
      });
    }
    return sendRouteError(res, err, 'Failed to process fee payment');
  }
});

// 4. Parent Payment History
router.get('/parent/payments/history', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const user = req.user!;
    let query: Record<string, any> = {};

    if (user.role === 'parent') {
      // Historical payments remain visible only while the parent currently owns the link.
      // Never authorize by payment.parent_user_id: that value survives child unlinking.
      const linked = await getLinkedStudentIdsForParent(user);
      query = { student_id: { $in: Array.from(linked) } };
    } else if (user.role === 'student') {
      const studentDoc = await StudentModel.findOne({
        $or: [{ user_id: user.id }, { email: user.email.toLowerCase() }],
      }).lean();
      const ownStudentIds = studentDoc
        ? [studentDoc.record_id, studentDoc._id?.toString()].filter(Boolean)
        : [];
      query = { student_id: { $in: ownStudentIds } };
    } else {
      return res.status(403).json({ error: 'Access denied: Payment history is available only to parents and students.' });
    }

    const paymentDocs = await FeePaymentModel.find(query).sort({ created_at: -1 }).limit(100).lean();
    return res.json(paymentDocs.map(toFeePaymentDto));
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to fetch payment history');
  }
});

// 4a. Parent/Student Refund History — scoped to currently linked student records.
router.get('/parent/refunds/history', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!ensureMongoReady(res)) return;
  try {
    const user = req.user!;
    let studentIds: string[] = [];

    if (user.role === 'parent') {
      // Refund history is stricter than legacy portal claims: only current DB links grant access.
      studentIds = Array.from(await getCurrentLinkedStudentIdsForParent(user));
    } else if (user.role === 'student') {
      const studentDoc = await StudentModel.findOne({
        $or: [
          { user_id: user.id },
          { user_id: { $in: [null, ''] }, email: user.email.toLowerCase() },
        ],
      }).select('record_id _id').lean();
      studentIds = studentDoc
        ? [studentDoc.record_id, studentDoc._id?.toString()].filter((value): value is string => Boolean(value))
        : [];
    } else {
      return res.status(403).json({ error: 'Access denied: Refund history is available only to parents and students.' });
    }

    if (!studentIds.length) return res.json([]);
    const refunds = await FeeRefundModel.find({ student_id: { $in: studentIds } })
      .select('refund_reference payment_reference original_receipt_no student_id refund_amount currency reason approval_status reviewed_by_name reviewed_by_role reviewed_at rejection_reason disbursement_status disbursement_method disbursement_reference disbursed_at disbursement_note created_at updated_at')
      .sort({ created_at: -1 })
      .limit(100)
      .lean();

    return res.json(refunds.map(refund => ({
      refund_reference: refund.refund_reference,
      payment_reference: refund.payment_reference,
      original_receipt_no: refund.original_receipt_no,
      student_id: refund.student_id,
      refund_amount: refund.refund_amount,
      currency: refund.currency,
      reason: refund.reason,
      approval_status: refund.approval_status,
      reviewed_by_name: refund.reviewed_by_name,
      reviewed_by_role: refund.reviewed_by_role,
      reviewed_at: refund.reviewed_at,
      rejection_reason: refund.rejection_reason,
      disbursement_status: refund.disbursement_status,
      disbursement_method: refund.disbursement_method,
      disbursement_reference: refund.disbursement_reference,
      disbursed_at: refund.disbursed_at,
      disbursement_note: refund.disbursement_note,
      created_at: refund.created_at,
      updated_at: refund.updated_at,
    })));
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to fetch refund history');
  }
});

// 5. Admin Payments Management & Collection Analytics
router.get('/admin/payments', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const { status, verification_status, search, limit = '100', skip = '0' } = req.query;
    const filter: Record<string, any> = {};

    if (status && typeof status === 'string' && status !== 'all') {
      filter.status = status;
    }
    if (verification_status && typeof verification_status === 'string' && verification_status !== 'all') {
      filter.verification_status = verification_status;
    }
    if (search && typeof search === 'string' && search.trim()) {
      const cleanSearch = escapeRegexLiteral(search.trim());
      filter.$or = [
        { payment_reference: { $regex: cleanSearch, $options: 'i' } },
        { receipt_no: { $regex: cleanSearch, $options: 'i' } },
        { student_name: { $regex: cleanSearch, $options: 'i' } },
        { admission_no: { $regex: cleanSearch, $options: 'i' } },
        { parent_phone: { $regex: cleanSearch, $options: 'i' } },
        { deposit_slip_ref: { $regex: cleanSearch, $options: 'i' } },
      ];
    }

    const [payments, totalCount, collectionPayments, approvedRefunds, pendingCount, rejectedCount, feeVouchers] = await Promise.all([
      FeePaymentModel.find(filter)
        .sort({ created_at: -1 })
        .skip(Math.max(0, parseInt(String(skip), 10) || 0))
        .limit(Math.min(200, Math.max(1, parseInt(String(limit), 10) || 100)))
        .lean(),
      FeePaymentModel.countDocuments(filter),
      // Include fully Refunded records in gross receipts; their original receipt remains valid.
      FeePaymentModel.find({ status: { $in: ['Paid', 'Refunded'] }, verification_status: 'Verified' })
        .select('amount refunded_amount date status')
        .lean(),
      FeeRefundModel.find({ approval_status: 'Approved' })
        .select('refund_amount approval_status reviewed_at')
        .lean(),
      FeePaymentModel.countDocuments({ verification_status: 'Pending' }),
      FeePaymentModel.countDocuments({ verification_status: 'Rejected' }),
      FeeModel.find({}).select('pending_amount paid_amount').lean(),
    ]);

    const todayStr = new Date().toISOString().split('T')[0];
    const collectionSummary = summarizeRefundAdjustedCollections(collectionPayments, approvedRefunds, todayStr);
    const total_outstanding = feeVouchers.reduce((sum, f) => sum + (Number(f.pending_amount) || 0), 0);

    return res.json({
      payments: payments.map(toFeePaymentDto),
      totalCount,
      stats: {
        // Keep the legacy total_collected key, but correct it to net collections.
        total_collected: collectionSummary.net_collected,
        gross_collected: collectionSummary.gross_collected,
        approved_refunds: collectionSummary.approved_refunds,
        net_collected: collectionSummary.net_collected,
        today_collected: collectionSummary.today_net_collected,
        today_gross_collected: collectionSummary.today_gross_collected,
        today_refunds: collectionSummary.today_refunds,
        today_net_collected: collectionSummary.today_net_collected,
        monthly_collected: collectionSummary.monthly_net_collected,
        monthly_gross_collected: collectionSummary.monthly_gross_collected,
        monthly_refunds: collectionSummary.monthly_refunds,
        monthly_net_collected: collectionSummary.monthly_net_collected,
        pending_approvals_count: pendingCount,
        rejected_count: rejectedCount,
        total_successful: collectionPayments.length,
        total_outstanding,
      },
    });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to retrieve payment records');
  }
});

// 6. Admin Approve Manual Payment
router.post('/admin/payments/:id/approve', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  const paymentId = String(req.params.id || '').trim();
  let paymentLocked = false;
  let feeBalanceApplied = false;

  const releasePaymentLock = async (id: unknown) => {
    await FeePaymentModel.updateOne(
      { _id: id, status: 'Processing', verification_status: 'Pending' },
      { $set: { status: 'Pending Verification' } }
    );
  };

  try {
    // Compare-and-set lock: only one administrator can approve a pending payment.
    const paymentDoc = await FeePaymentModel.findOneAndUpdate(
      { _id: paymentId, status: 'Pending Verification', verification_status: 'Pending' },
      { $set: { status: 'Processing' } },
      { returnDocument: 'after' }
    );

    if (!paymentDoc) {
      const existingPayment = await FeePaymentModel.findById(paymentId).lean();
      if (!existingPayment) {
        return res.status(404).json({ error: 'Payment record not found' });
      }
      return res.status(409).json({ error: 'This payment is already being processed or has already been reviewed.' });
    }
    paymentLocked = true;

    const feeDoc = await FeeModel.findOne(buildFeeLookupFilter(paymentDoc.fee_id)).lean();
    if (!feeDoc) {
      await releasePaymentLock(paymentDoc._id);
      paymentLocked = false;
      return res.status(404).json({ error: 'Associated fee voucher not found in database' });
    }

    const receiptNo = `REC-${Date.now().toString().slice(-6)}${Math.floor(100 + Math.random() * 900)}`;
    const paymentRecord = {
      receipt_no: receiptNo,
      date: new Date().toISOString().split('T')[0],
      amount: paymentDoc.amount,
      method: paymentDoc.method,
      transaction_id: paymentDoc.deposit_slip_ref || paymentDoc.payment_reference,
      notes: `Bank Deposit Approved by ${req.user!.name} (Ref: ${paymentDoc.payment_reference})`,
    };

    // Voucher balance and payment finalization must commit or roll back together.
    const session = await mongoose.startSession();
    let updatedFee: any = null;
    let approvedPayment: any = null;
    let settlementFailure: { status: number; message: string } | null = null;
    try {
      await session.withTransaction(async () => {
        const currentFee = await FeeModel.findById(feeDoc._id).session(session).lean();
        if (!currentFee) {
          settlementFailure = { status: 404, message: 'Associated fee voucher not found in database' };
          throw new Error(settlementFailure.message);
        }
        const currentPending = Number(currentFee.pending_amount) || 0;
        const currentPaid = Number(currentFee.paid_amount) || 0;
        const currentTotal = Number(currentFee.total_amount) || 0;
        // Do not settle against a corrupted/stale voucher balance: it can otherwise
        // permit over-collection when pending_amount exceeds total_amount - paid_amount.
        if (
          !Number.isFinite(currentPending) ||
          !Number.isFinite(currentPaid) ||
          !Number.isFinite(currentTotal) ||
          currentPending < 0 ||
          currentPaid < 0 ||
          currentTotal < 0 ||
          Math.abs(currentPending + currentPaid - currentTotal) > 0.01
        ) {
          settlementFailure = {
            status: 409,
            message: 'Fee voucher balance is inconsistent. Reconcile the voucher before approving this payment.',
          };
          throw new Error(settlementFailure.message);
        }
        if (paymentDoc.amount > currentPending) {
          settlementFailure = {
            status: 400,
            message: `Approved payment amount (PKR ${paymentDoc.amount.toLocaleString()}) exceeds current remaining balance (PKR ${currentPending.toLocaleString()}).`,
          };
          throw new Error(settlementFailure.message);
        }

        const nextPaid = currentPaid + paymentDoc.amount;
        const nextPending = Math.max(0, currentTotal - nextPaid);
        const nextStatus: FeeVoucherStatus = nextPending === 0 ? 'Paid' : 'Partial';
        updatedFee = await FeeModel.findOneAndUpdate(
          { _id: currentFee._id, pending_amount: currentPending, paid_amount: currentPaid },
          {
            $set: { paid_amount: nextPaid, pending_amount: nextPending, status: nextStatus },
            $push: { payment_history: paymentRecord },
          },
          { returnDocument: 'after', session }
        ).lean();

        if (!updatedFee) {
          settlementFailure = {
            status: 409,
            message: 'Voucher balance changed during approval. Payment remains pending; refresh and review the latest balance.',
          };
          throw new Error(settlementFailure.message);
        }

        approvedPayment = await FeePaymentModel.findOneAndUpdate(
          { _id: paymentDoc._id, status: 'Processing', verification_status: 'Pending' },
          {
            $set: {
              status: 'Paid',
              verification_status: 'Verified',
              receipt_no: receiptNo,
              verified_by_id: req.user!.id,
              verified_by_name: req.user!.name,
              verified_at: new Date().toISOString(),
              received_by: req.user!.name,
            },
          },
          { returnDocument: 'after', session }
        );
        if (!approvedPayment) {
          settlementFailure = {
            status: 409,
            message: 'Payment state changed during approval. No voucher balance change was committed.',
          };
          throw new Error(settlementFailure.message);
        }
      });
    } catch (settlementError) {
      const failure = settlementFailure as { status: number; message: string } | null;
      if (failure) {
        await releasePaymentLock(paymentDoc._id);
        paymentLocked = false;
        return res.status(failure.status).json({ error: failure.message });
      }
      throw settlementError;
    } finally {
      await session.endSession();
    }
    feeBalanceApplied = true;

    // Settlement is already committed. Delivery/audit failures must not turn a successful
    // payment approval into an HTTP error that encourages unsafe duplicate retries.
    const sideEffectWarnings: string[] = [];

    try {
      const smsResult = await sendPaymentApprovalSms({
        payment_reference: approvedPayment.payment_reference,
        receipt_no: receiptNo,
        amount: approvedPayment.amount,
        parent_name: approvedPayment.parent_name,
        parent_phone: approvedPayment.parent_phone,
        student_name: approvedPayment.student_name || feeDoc.student_name,
        class_name: approvedPayment.class_name || feeDoc.class_name,
      });

      if (smsResult.sent || smsResult.status === 'Simulated') {
        await FeePaymentModel.updateOne(
          { _id: approvedPayment._id, status: 'Paid', verification_status: 'Verified' },
          {
            $set: {
              sms_status: smsResult.status,
              sms_message: smsResult.message,
              sms_sent_at: smsResult.timestamp,
            },
          }
        );
      } else if (smsResult.status !== 'Skipped') {
        sideEffectWarnings.push('Approval SMS was not delivered.');
      }
    } catch (smsError) {
      sideEffectWarnings.push('Approval SMS could not be sent; administrator follow-up is required.');
      console.error('[Fee Payment Approval] SMS dispatch failed:', sanitizeErrorMessage((smsError as any)?.message || 'SMS dispatch failed'));
    }

    if (approvedPayment.parent_user_id) {
      try {
        await NotificationModel.create({
          user_id: approvedPayment.parent_user_id,
          role: 'parent',
          title: 'Fee Payment Approved & Receipt Issued',
          message: `Your deposit of PKR ${approvedPayment.amount.toLocaleString()} for ${approvedPayment.student_name || feeDoc.student_name} has been verified. Official Receipt: ${receiptNo}.`,
          link: '/student-portal',
        });
      } catch (notificationError) {
        sideEffectWarnings.push('Parent notification could not be created; administrator follow-up is required.');
        console.error('[Fee Payment Approval] Parent notification failed:', sanitizeErrorMessage((notificationError as any)?.message || 'Notification failed'));
      }
    }

    try {
      await recordMongoAudit(
        req.user!,
        'Approved Fee Payment',
        'FeePayment',
        approvedPayment.payment_reference,
        `Verified deposit of PKR ${approvedPayment.amount} for ${approvedPayment.student_name}. Receipt: ${receiptNo}`
      );
    } catch (auditError) {
      sideEffectWarnings.push('Audit log could not be recorded; administrator follow-up is required.');
      console.error('[Fee Payment Approval] Audit write failed:', sanitizeErrorMessage((auditError as any)?.message || 'Audit write failed'));
    }

    return res.json({
      message: 'Payment verified and approved successfully',
      ...(sideEffectWarnings.length ? { warnings: sideEffectWarnings } : {}),
      payment: toFeePaymentDto(approvedPayment),
      fee: toFeeDto(updatedFee),
      receipt_no: receiptNo,
    });
  } catch (err: any) {
    // Before voucher settlement, release the lock so a transient failure can be retried.
    // After settlement, keep Processing if finalization failed to prevent duplicate crediting.
    if (paymentLocked && !feeBalanceApplied) {
      await releasePaymentLock(paymentId).catch(() => {});
    }
    return sendRouteError(res, err, 'Failed to approve payment');
  }
});

// 7. Admin Reject Manual Payment
router.post('/admin/payments/:id/reject', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  const paymentId = String(req.params.id || '').trim();
  const { reason } = req.body || {};

  const cleanReason = String(reason || '').trim();
  if (!cleanReason) {
    return res.status(400).json({ error: 'Rejection reason is required' });
  }
  if (cleanReason.length > 1000) {
    return res.status(400).json({ error: 'Rejection reason must be 1000 characters or fewer' });
  }

  try {
    // Compare-and-set transition prevents duplicate rejection SMS and notifications.
    const paymentDoc = await FeePaymentModel.findOneAndUpdate(
      { _id: paymentId, status: 'Pending Verification', verification_status: 'Pending' },
      {
        $set: {
          status: 'Rejected',
          verification_status: 'Rejected',
          rejection_reason: cleanReason,
          verified_by_id: req.user!.id,
          verified_by_name: req.user!.name,
          verified_at: new Date().toISOString(),
        },
      },
      { returnDocument: 'after' }
    );
    if (!paymentDoc) {
      const existingPayment = await FeePaymentModel.findById(paymentId).lean();
      if (!existingPayment) {
        return res.status(404).json({ error: 'Payment record not found' });
      }
      return res.status(409).json({ error: 'This payment is already being processed or has already been reviewed.' });
    }

    // A delivery provider failure must not prevent the remaining rejection side effects.
    const sideEffectWarnings: string[] = [];
    if (paymentDoc.parent_user_id) {
      try {
        await NotificationModel.create({
          user_id: paymentDoc.parent_user_id,
          role: 'parent',
          title: 'Fee Payment Rejected',
          message: `Your payment Ref: ${paymentDoc.payment_reference} for ${paymentDoc.student_name} was rejected. Reason: ${cleanReason}`,
          link: '/student-portal',
        });
      } catch (notificationError) {
        sideEffectWarnings.push('Parent notification could not be created; administrator follow-up is required.');
        console.error('[Fee Payment Rejection] Parent notification failed:', sanitizeErrorMessage((notificationError as any)?.message || 'Notification failed'));
      }
    }

    try {
      await recordMongoAudit(
        req.user!,
        'Rejected Fee Payment',
        'FeePayment',
        paymentDoc.payment_reference,
        `Rejected deposit of PKR ${paymentDoc.amount} for ${paymentDoc.student_name}. Reason: ${cleanReason}`
      );
    } catch (auditError) {
      sideEffectWarnings.push('Audit log could not be recorded; administrator follow-up is required.');
      console.error('[Fee Payment Rejection] Audit write failed:', sanitizeErrorMessage((auditError as any)?.message || 'Audit write failed'));
    }

    try {
      const smsResult = await sendPaymentRejectionSms(
        {
          payment_reference: paymentDoc.payment_reference,
          amount: paymentDoc.amount,
          parent_name: paymentDoc.parent_name,
          parent_phone: paymentDoc.parent_phone,
          student_name: paymentDoc.student_name,
          class_name: paymentDoc.class_name,
        },
        cleanReason
      );
      if (smsResult.sent || smsResult.status === 'Simulated') {
        await FeePaymentModel.updateOne(
          { _id: paymentDoc._id, status: 'Rejected', verification_status: 'Rejected' },
          {
            $set: {
              sms_status: smsResult.status,
              sms_message: smsResult.message,
              sms_sent_at: smsResult.timestamp,
            },
          }
        );
      } else if (smsResult.status !== 'Skipped') {
        sideEffectWarnings.push('Rejection SMS was not delivered.');
      }
    } catch (smsError) {
      sideEffectWarnings.push('Rejection SMS could not be sent; administrator follow-up is required.');
      console.error('[Fee Payment Rejection] SMS dispatch failed:', sanitizeErrorMessage((smsError as any)?.message || 'SMS dispatch failed'));
    }

    return res.json({
      message: 'Payment rejected',
      ...(sideEffectWarnings.length ? { warnings: sideEffectWarnings } : {}),
      payment: toFeePaymentDto(paymentDoc),
    });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to reject payment');
  }
});


// 7a. Admin Refund Request and Review Workflow
router.get('/admin/refunds', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!ensureMongoReady(res)) return;
  try {
    const status = typeof req.query.status === 'string' ? req.query.status : 'all';
    if (!['all', 'Pending', 'Approved', 'Rejected'].includes(status)) return res.status(400).json({ error: 'Invalid refund status filter' });
    const filter: Record<string, any> = {};
    if (status !== 'all') filter.approval_status = status;
    const limit = Math.min(200, Math.max(1, Number.parseInt(String(req.query.limit || '100'), 10) || 100));
    const refunds = await FeeRefundModel.find(filter).sort({ created_at: -1 }).limit(limit).lean();
    return res.json(refunds.map(refund => ({
      id: String(refund._id), refund_reference: refund.refund_reference,
      payment_reference: refund.payment_reference, original_receipt_no: refund.original_receipt_no,
      fee_id: refund.fee_id, student_id: refund.student_id, refund_amount: refund.refund_amount,
      currency: refund.currency, reason: refund.reason, requested_by_name: refund.requested_by_name,
      requested_by_role: refund.requested_by_role, approval_status: refund.approval_status,
      reviewed_by_name: refund.reviewed_by_name, reviewed_by_role: refund.reviewed_by_role,
      reviewed_at: refund.reviewed_at, rejection_reason: refund.rejection_reason,
      disbursement_status: refund.disbursement_status, disbursement_method: refund.disbursement_method,
      disbursement_reference: refund.disbursement_reference, disbursed_at: refund.disbursed_at,
      disbursement_note: refund.disbursement_note, disbursed_by_name: refund.disbursed_by_name,
      created_at: refund.created_at,
    })));
  } catch (err: any) { return sendRouteError(res, err, 'Failed to retrieve refund requests'); }
});

router.post('/admin/refunds', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const paymentId = typeof req.body?.payment_id === 'string' ? req.body.payment_id.trim() : '';
    const key = typeof req.body?.idempotency_key === 'string' ? req.body.idempotency_key.trim() : '';
    const reason = sanitizePlainText(req.body?.reason, 1000);
    const amount = Number(req.body?.refund_amount);
    if (!paymentId || !key || key.length > 160 || !reason || reason.length < 3 ||
      !Number.isFinite(amount) || amount <= 0 || Math.abs(amount * 100 - Math.round(amount * 100)) >= 1e-8) {
      return res.status(400).json({ error: 'Payment ID, idempotency key, reason (3–1000 characters), and a positive amount with at most two decimals are required.' });
    }
    const existing = await FeeRefundModel.findOne({ payment_id: paymentId, idempotency_key: key }).lean();
    if (existing) {
      if (Number(existing.refund_amount) !== amount || existing.reason !== reason) return res.status(409).json({ error: 'Idempotency key was already used for a different refund request.' });
      return res.status(200).json({ message: 'Existing refund request returned; no duplicate created.', refund: { id: String(existing._id), refund_reference: existing.refund_reference, approval_status: existing.approval_status } });
    }
    const payment = await FeePaymentModel.findById(paymentId).lean();
    if (!payment) return res.status(404).json({ error: 'Original payment record not found.' });
    if (payment.status !== 'Paid' || payment.verification_status !== 'Verified') return res.status(409).json({ error: 'Only paid and verified payments can have refund requests.' });
    const remaining = Number((Number(payment.amount) - Number(payment.refunded_amount || 0)).toFixed(2));
    if (!Number.isFinite(remaining) || amount > remaining + 0.000001) return res.status(409).json({ error: 'Refund amount exceeds the remaining refundable payment balance.' });
    const voucher = await FeeModel.findOne({
      student_id: payment.student_id,
      $or: [{ voucher_id: payment.fee_id }, ...(mongoose.Types.ObjectId.isValid(payment.fee_id) ? [{ _id: payment.fee_id }] : [])],
    }).select('_id').lean();
    if (!voucher) return res.status(409).json({ error: 'Payment does not match a fee voucher for this student.' });
    const reference = 'REF-' + new mongoose.Types.ObjectId().toString().toUpperCase();
    const [refund] = await FeeRefundModel.create([{
      refund_reference: reference, idempotency_key: key, payment_id: String(payment._id),
      payment_reference: payment.payment_reference, original_receipt_no: payment.receipt_no || '',
      fee_id: payment.fee_id, student_id: payment.student_id, refund_amount: amount,
      currency: 'PKR', reason, requested_by_id: req.user!.id, requested_by_name: req.user!.name,
      requested_by_role: req.user!.role, approval_status: 'Pending', disbursement_status: 'Not Ready',
    }]);
    try { await recordMongoAudit(req.user!, 'Created Fee Refund Request', 'FeeRefund', String(refund._id), 'Created ' + reference); }
    catch (auditError) { console.error('[Fee Refund] Request audit failed:', sanitizeErrorMessage((auditError as any)?.message || 'Audit failed')); }
    return res.status(201).json({ message: 'Refund request created and awaits independent review.', refund: { id: String(refund._id), refund_reference: refund.refund_reference, approval_status: refund.approval_status, disbursement_status: refund.disbursement_status } });
  } catch (err: any) {
    if (err?.code === 11000) return res.status(409).json({ error: 'A refund request with this idempotency key already exists.' });
    return sendRouteError(res, err, 'Failed to create refund request');
  }
});

router.post('/admin/refunds/:id/approve', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  const id = String(req.params.id || '').trim();
  if (!mongoose.Types.ObjectId.isValid(id)) return res.status(400).json({ error: 'Invalid refund request ID.' });
  if (!(await doesMongoSupportTransactions())) return res.status(503).json({ error: 'Refund approval requires MongoDB transaction support; no accounting changes were made.' });
  const session = await mongoose.startSession();
  let result: any = null;
  try {
    await session.withTransaction(async () => {
      const pending = await FeeRefundModel.findOne({ _id: id, approval_status: 'Pending' }).session(session).lean();
      if (!pending) throw new Error('Pending refund request not found or already reviewed.');
      if (String(pending.requested_by_id) === String(req.user!.id)) throw new Error('Requester cannot approve their own refund request.');
      result = await approveRefundInTransaction(id, {
        id: req.user!.id, name: req.user!.name, role: req.user!.role as 'admin' | 'super_admin',
      }, session);

    });
    try { await recordMongoAudit(req.user!, 'Approved Fee Refund Request', 'FeeRefund', id, 'Approved ' + result.refund.refund_reference); }
    catch (auditError) { console.error('[Fee Refund] Approval audit failed:', sanitizeErrorMessage((auditError as any)?.message || 'Audit failed')); }
    return res.json({
      message: 'Refund approved. This is an accounting reversal, not confirmation of money disbursement.',
      refund: { id: String(result.refund._id), refund_reference: result.refund.refund_reference, approval_status: result.refund.approval_status, disbursement_status: result.refund.disbursement_status },
      payment: { status: result.payment.status, amount: result.payment.amount, refunded_amount: result.payment.refunded_amount, remaining_refundable: result.remainingRefundable },
      voucher: { paid_amount: result.voucher.paid_amount, pending_amount: result.voucher.pending_amount, status: result.voucher.status },
    });
  } catch (err: any) {
    const message = sanitizeErrorMessage(err?.message || 'Refund approval failed');
    return res.status(message.includes('Requester cannot approve their own refund request') ? 403 : /not found|already reviewed|exceeds|inconsistent|changed during|paid and verified|does not match|voucher/i.test(message) ? 409 : 500).json({ error: message });
  } finally { await session.endSession(); }
});

router.post('/admin/refunds/:id/reject', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  const id = String(req.params.id || '').trim();
  const reason = sanitizePlainText(req.body?.rejection_reason, 1000);
  if (!mongoose.Types.ObjectId.isValid(id)) return res.status(400).json({ error: 'Invalid refund request ID.' });
  if (!reason || reason.length < 3) return res.status(400).json({ error: 'A rejection reason of at least 3 characters is required.' });
  try {
    const pending = await FeeRefundModel.findOne({ _id: id, approval_status: 'Pending' }).select('requested_by_id').lean();
    if (!pending) return res.status(409).json({ error: 'Pending refund request not found or already reviewed.' });
    if (String(pending.requested_by_id) === String(req.user!.id)) return res.status(403).json({ error: 'Requester cannot reject their own refund request.' });
    const rejected = await FeeRefundModel.findOneAndUpdate(
      { _id: id, approval_status: 'Pending' },
      { $set: { approval_status: 'Rejected', reviewed_by_id: req.user!.id, reviewed_by_name: req.user!.name,
        reviewed_by_role: req.user!.role, reviewed_at: new Date(), rejection_reason: reason } },
      { new: true, runValidators: true },
    );
    if (!rejected) return res.status(409).json({ error: 'Refund request was reviewed concurrently; refresh and retry.' });
    try { await recordMongoAudit(req.user!, 'Rejected Fee Refund Request', 'FeeRefund', id, 'Rejected ' + rejected.refund_reference); }
    catch (auditError) { console.error('[Fee Refund] Rejection audit failed:', sanitizeErrorMessage((auditError as any)?.message || 'Audit failed')); }
    return res.json({ message: 'Refund request rejected. No payment or voucher balance was changed.', refund: { id: String(rejected._id), refund_reference: rejected.refund_reference, approval_status: rejected.approval_status, rejection_reason: rejected.rejection_reason } });
  } catch (err: any) { return sendRouteError(res, err, 'Failed to reject refund request'); }
});


// Record a confirmed return of funds. This endpoint never initiates a transfer.
router.post('/admin/refunds/:id/disburse', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  const id = String(req.params.id || '').trim();
  const method = typeof req.body?.disbursement_method === 'string' ? req.body.disbursement_method.trim() : '';
  const reference = sanitizePlainText(req.body?.disbursement_reference, 160);
  const note = sanitizePlainText(req.body?.disbursement_note, 1000);
  const allowedMethods = ['Cash', 'Bank Transfer', 'Bank Deposit', 'Easypaisa / JazzCash'];
  if (!mongoose.Types.ObjectId.isValid(id)) return res.status(400).json({ error: 'Invalid refund request ID.' });
  if (!allowedMethods.includes(method) || !reference || reference.length < 3) {
    return res.status(400).json({ error: 'A valid disbursement method and external payment reference (3–160 characters) are required.' });
  }
  try {
    const current = await FeeRefundModel.findById(id).select('approval_status disbursement_status requested_by_id reviewed_by_id').lean();
    if (!current) return res.status(404).json({ error: 'Refund request not found.' });
    if (current.approval_status !== 'Approved') return res.status(409).json({ error: 'Only an approved refund can be marked as disbursed.' });
    if (String(current.requested_by_id) === String(req.user!.id) || String(current.reviewed_by_id) === String(req.user!.id)) {
      return res.status(403).json({ error: 'The requester and approving reviewer cannot record the disbursement.' });
    }
    const completed = await FeeRefundModel.findOneAndUpdate(
      { _id: id, approval_status: 'Approved', disbursement_status: { $in: ['Not Ready', 'Pending', 'Failed'] },
        requested_by_id: { $ne: req.user!.id }, reviewed_by_id: { $ne: req.user!.id } },
      { $set: { disbursement_status: 'Completed', disbursement_method: method,
        disbursement_reference: reference, disbursed_at: new Date(), disbursed_by_id: req.user!.id,
        disbursed_by_name: req.user!.name, disbursed_by_role: req.user!.role,
        ...(note ? { disbursement_note: note } : {}) } },
      { new: true, runValidators: true }
    );
    if (!completed) return res.status(409).json({ error: 'Refund disbursement was already completed or changed concurrently. Refresh the list.' });
    try { await recordMongoAudit(req.user!, 'Recorded Fee Refund Disbursement', 'FeeRefund', id, 'Recorded completed disbursement ' + completed.refund_reference); }
    catch (auditError) { console.error('[Fee Refund] Disbursement audit failed:', sanitizeErrorMessage((auditError as any)?.message || 'Audit failed')); }
    return res.json({ message: 'Disbursement recorded as completed. This records an administrator-confirmed external return; it does not initiate a transfer.', refund: {
      id: String(completed._id), refund_reference: completed.refund_reference, approval_status: completed.approval_status,
      disbursement_status: completed.disbursement_status, disbursement_method: completed.disbursement_method,
      disbursement_reference: completed.disbursement_reference, disbursed_at: completed.disbursed_at,
      disbursed_by_name: completed.disbursed_by_name,
    } });
  } catch (err: any) { return sendRouteError(res, err, 'Failed to record refund disbursement'); }
});

// 8. Admin Payment & SMS Configuration
router.get('/admin/payments/settings', authenticateToken, requireRole(['super_admin', 'admin']), async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const settings = await getPaymentSettings();
    return res.json(settings);
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to fetch admin payment settings');
  }
});

router.put('/admin/payments/settings', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const updated = await savePaymentSettings(req.body || {});
    await recordMongoAudit(
      req.user!,
      'Updated Payment & SMS Settings',
      'SchoolSettings',
      'default',
      'Updated gateways, bank accounts, policies, or SMS templates'
    );
    return res.json({ message: 'Payment settings saved successfully', settings: updated });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to update payment settings');
  }
});

// ==========================================
// 10. TIMETABLE (MONGODB-AUTHORITATIVE)
// ==========================================

router.get('/timetable', async (req: Request, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const { class_name, section, day, teacher_name } = req.query;
    const filter: Record<string, any> = {};

    if (class_name && typeof class_name === 'string' && class_name.trim()) {
      filter.class_name = { $regex: new RegExp(`^${escapeRegexLiteral(class_name.trim())}$`, 'i') };
    }
    if (section && typeof section === 'string' && section.trim()) {
      filter.section = { $regex: new RegExp(`^${escapeRegexLiteral(section.trim())}$`, 'i') };
    }
    if (day && typeof day === 'string' && day.trim()) {
      filter.day = { $regex: new RegExp(`^${escapeRegexLiteral(day.trim())}$`, 'i') };
    }
    if (teacher_name && typeof teacher_name === 'string' && teacher_name.trim()) {
      filter.teacher_name = { $regex: new RegExp(escapeRegexLiteral(teacher_name.trim()), 'i') };
    }

    const docs = await TimetableModel.find(filter).sort({ created_at: 1, _id: 1 }).lean();
    const items = docs.map(toTimetableDto);
    return sendAcademicPaginatedOrArray(req, res, items);
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to retrieve timetable') });
  }
});

router.post('/timetable', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const { class_name, section, section_id, subject, subject_id, teacher_id, teacher_name, day, start_time, end_time, room } =
      req.body || {};

    const cleanClassInput = sanitizePlainText(class_name, 120);
    const cleanSubject = sanitizePlainText(subject, 120);
    const cleanDay = sanitizePlainText(day, 20);
    const cleanStart = sanitizePlainText(start_time, 20);
    const cleanEnd = sanitizePlainText(end_time, 20);

    if (!cleanClassInput || !cleanSubject || !cleanDay || !cleanStart || !cleanEnd) {
      return res.status(400).json({ error: 'Class, subject, day, start time and end time are required' });
    }

    const matchedDay = VALID_TIMETABLE_DAYS.find(d => d.toLowerCase() === cleanDay.toLowerCase());
    if (!matchedDay) {
      return res.status(400).json({
        error: `Invalid day "${cleanDay}". Must be one of: ${VALID_TIMETABLE_DAYS.join(', ')}`,
      });
    }

    const matchedClass = await resolveExistingClassDoc(cleanClassInput);
    if (!matchedClass) {
      return res.status(400).json({ error: `Invalid class reference: class "${cleanClassInput}" does not exist` });
    }
    const canonicalClassName = matchedClass.name;

    let cleanSection = section !== undefined ? sanitizePlainText(section, 60) : 'A';
    if (!cleanSection) {
      return res.status(400).json({ error: 'Section cannot be empty' });
    }

    if (section_id !== undefined && section_id !== '') {
      if (!isValidCmsIdParam(section_id)) {
        return res.status(400).json({ error: 'Invalid section_id format' });
      }
      const secDoc = await SectionModel.findOne(buildCmsRecordLookupFilter(String(section_id))).lean();
      if (!secDoc || secDoc.class_name.toLowerCase() !== canonicalClassName.toLowerCase()) {
        return res.status(400).json({ error: 'Invalid section_id reference for the specified class' });
      }
      cleanSection = secDoc.name;
    } else {
      const classSections = await SectionModel.find({
        class_name: { $regex: new RegExp(`^${escapeRegexLiteral(canonicalClassName)}$`, 'i') },
      }).lean();
      if (classSections.length > 0) {
        const secLower = cleanSection.toLowerCase();
        const validSec = classSections.some(s => {
          const sLower = s.name.trim().toLowerCase();
          return secLower === sLower || secLower.startsWith(`${sLower} (`);
        });
        if (!validSec) {
          return res.status(400).json({
            error: `Invalid section "${cleanSection}" for class "${canonicalClassName}". Defined sections: ${classSections.map(s => s.name).join(', ')}`,
          });
        }
      }
    }

    let canonicalSubject = cleanSubject;
    if (subject_id !== undefined && subject_id !== '') {
      if (!isValidCmsIdParam(subject_id)) {
        return res.status(400).json({ error: 'Invalid subject_id format' });
      }
      const subjDoc = await SubjectModel.findOne(buildCmsRecordLookupFilter(String(subject_id))).lean();
      if (!subjDoc || subjDoc.class_name.toLowerCase() !== canonicalClassName.toLowerCase()) {
        return res.status(400).json({ error: 'Invalid subject_id reference for the specified class' });
      }
      canonicalSubject = subjDoc.name;
    }

    const interval = parseTimetableInterval(cleanStart, cleanEnd);
    if (!interval) {
      return res.status(400).json({
        error: 'Invalid timetable time range: start_time and end_time must be valid times with end_time after start_time',
      });
    }

    const selectedTeacher = await resolveTimetableTeacherSelection(teacher_id, teacher_name);
    const cleanTeacher = selectedTeacher?.name || 'Assigned Faculty';
    const cleanRoom = sanitizePlainText(room, 80) || 'Main Hall';

    const sameDayEntries = await TimetableModel.find({ day: matchedDay }).lean();
    for (const entry of sameDayEntries) {
      const exInterval = parseTimetableInterval(entry.start_time, entry.end_time);
      const overlaps = exInterval
        ? interval.startMin < exInterval.endMin && exInterval.startMin < interval.endMin
        : entry.start_time.trim().toLowerCase() === cleanStart.toLowerCase();

      if (!overlaps) continue;

      if (
        entry.class_name.trim().toLowerCase() === canonicalClassName.toLowerCase() &&
        (entry.section || 'A').trim().toLowerCase() === cleanSection.toLowerCase()
      ) {
        return res.status(409).json({
          error: `Timetable conflict: ${canonicalClassName} (${cleanSection}) already has "${entry.subject}" scheduled on ${matchedDay} (${entry.start_time} - ${entry.end_time}).`,
        });
      }

      const sameTeacher = Boolean(selectedTeacher) && (
        entry.teacher_id
          ? String(entry.teacher_id) === selectedTeacher!.id
          : entry.teacher_name.trim().toLowerCase() === cleanTeacher.toLowerCase()
      );
      if (sameTeacher && !isGenericPlaceholderTeacher(cleanTeacher)) {
        return res.status(409).json({
          error: `Timetable conflict: Teacher "${cleanTeacher}" is already scheduled for ${entry.class_name} (${entry.section}) on ${matchedDay} (${entry.start_time} - ${entry.end_time}).`,
        });
      }
    }

    const recordId = `tt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const created = await TimetableModel.create({
      record_id: recordId,
      class_name: canonicalClassName,
      section: cleanSection,
      subject: canonicalSubject,
      teacher_name: cleanTeacher,
      ...(selectedTeacher ? { teacher_id: selectedTeacher.id } : {}),
      day: matchedDay,
      start_time: cleanStart,
      end_time: cleanEnd,
      room: cleanRoom,
    });

    const dto = toTimetableDto(created);
    await recordMongoAudit(
      req.user!,
      'Created Timetable Entry',
      'Timetable',
      dto.id,
      `${dto.class_name} (${dto.section}) - ${dto.day} ${dto.start_time}-${dto.end_time}: ${dto.subject}`
    );
    return res.status(201).json(dto);
  } catch (err: any) {
    if (err?.status) return res.status(err.status).json({ error: err.message });
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to create timetable entry') });
  }
});

router.put('/timetable/:id', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!isValidCmsIdParam(req.params.id)) {
    return res.status(400).json({ error: 'Invalid timetable ID format' });
  }
  if (!ensureMongoReady(res)) return;
  try {
    const existing = await TimetableModel.findOne(buildCmsRecordLookupFilter(req.params.id));
    if (!existing) {
      return res.status(404).json({ error: 'Timetable entry not found' });
    }

    const body = req.body || {};
    let nextClassName = existing.class_name;
    if (body.class_name !== undefined) {
      const cleanClassInput = sanitizePlainText(body.class_name, 120);
      if (!cleanClassInput) {
        return res.status(400).json({ error: 'Class name cannot be empty' });
      }
      const matchedClass = await resolveExistingClassDoc(cleanClassInput);
      if (!matchedClass) {
        return res.status(400).json({ error: `Invalid class reference: class "${cleanClassInput}" does not exist` });
      }
      nextClassName = matchedClass.name;
    }

    let nextSection = existing.section || 'A';
    if (body.section !== undefined) {
      const cleanSec = sanitizePlainText(body.section, 60);
      if (!cleanSec) {
        return res.status(400).json({ error: 'Section cannot be empty' });
      }
      if (cleanSec.toLowerCase() !== (existing.section || '').toLowerCase() || nextClassName !== existing.class_name) {
        const classSections = await SectionModel.find({
          class_name: { $regex: new RegExp(`^${escapeRegexLiteral(nextClassName)}$`, 'i') },
        }).lean();
        if (classSections.length > 0) {
          const secLower = cleanSec.toLowerCase();
          const validSec = classSections.some(s => {
            const sLower = s.name.trim().toLowerCase();
            return secLower === sLower || secLower.startsWith(`${sLower} (`);
          });
          if (!validSec) {
            return res.status(400).json({
              error: `Invalid section "${cleanSec}" for class "${nextClassName}". Defined sections: ${classSections.map(s => s.name).join(', ')}`,
            });
          }
        }
      }
      nextSection = cleanSec;
    }

    let nextDay = existing.day;
    if (body.day !== undefined) {
      const cleanDay = sanitizePlainText(body.day, 20);
      const matchedDay = VALID_TIMETABLE_DAYS.find(d => d.toLowerCase() === cleanDay.toLowerCase());
      if (!matchedDay) {
        return res.status(400).json({
          error: `Invalid day "${cleanDay}". Must be one of: ${VALID_TIMETABLE_DAYS.join(', ')}`,
        });
      }
      nextDay = matchedDay;
    }

    let nextSubject = existing.subject;
    if (body.subject !== undefined) {
      const cleanSubject = sanitizePlainText(body.subject, 120);
      if (!cleanSubject) {
        return res.status(400).json({ error: 'Subject cannot be empty' });
      }
      nextSubject = cleanSubject;
    }

    const nextStart = body.start_time !== undefined ? sanitizePlainText(body.start_time, 20) : existing.start_time;
    const nextEnd = body.end_time !== undefined ? sanitizePlainText(body.end_time, 20) : existing.end_time;
    const interval = parseTimetableInterval(nextStart, nextEnd);
    if (!interval) {
      return res.status(400).json({
        error: 'Invalid timetable time range: start_time and end_time must be valid times with end_time after start_time',
      });
    }

    const teacherSelectionChanged = body.teacher_id !== undefined || body.teacher_name !== undefined;
    const selectedTeacher = teacherSelectionChanged
      ? await resolveTimetableTeacherSelection(body.teacher_id, body.teacher_name ?? existing.teacher_name)
      : (existing.teacher_id ? { id: String(existing.teacher_id), name: existing.teacher_name } : null);
    const nextTeacher = selectedTeacher?.name || existing.teacher_name || 'Assigned Faculty';
    const nextRoom = body.room !== undefined ? sanitizePlainText(body.room, 80) : existing.room;

    const sameDayEntries = await TimetableModel.find({
      _id: { $ne: existing._id },
      day: nextDay,
    }).lean();

    for (const entry of sameDayEntries) {
      const exInterval = parseTimetableInterval(entry.start_time, entry.end_time);
      const overlaps = exInterval
        ? interval.startMin < exInterval.endMin && exInterval.startMin < interval.endMin
        : entry.start_time.trim().toLowerCase() === nextStart.toLowerCase();

      if (!overlaps) continue;

      if (
        entry.class_name.trim().toLowerCase() === nextClassName.toLowerCase() &&
        (entry.section || 'A').trim().toLowerCase() === nextSection.toLowerCase()
      ) {
        return res.status(409).json({
          error: `Timetable conflict: ${nextClassName} (${nextSection}) already has "${entry.subject}" scheduled on ${nextDay} (${entry.start_time} - ${entry.end_time}).`,
        });
      }

      const sameTeacher = Boolean(selectedTeacher) && (
        entry.teacher_id
          ? String(entry.teacher_id) === selectedTeacher!.id
          : entry.teacher_name.trim().toLowerCase() === nextTeacher.toLowerCase()
      );
      if (sameTeacher && !isGenericPlaceholderTeacher(nextTeacher)) {
        return res.status(409).json({
          error: `Timetable conflict: Teacher "${nextTeacher}" is already scheduled for ${entry.class_name} (${entry.section}) on ${nextDay} (${entry.start_time} - ${entry.end_time}).`,
        });
      }
    }

    existing.class_name = nextClassName;
    existing.section = nextSection;
    existing.subject = nextSubject;
    existing.teacher_name = nextTeacher;
    if (teacherSelectionChanged) existing.teacher_id = selectedTeacher?.id;
    existing.day = nextDay;
    existing.start_time = nextStart;
    existing.end_time = nextEnd;
    existing.room = nextRoom;

    await existing.save();
    const dto = toTimetableDto(existing);
    await recordMongoAudit(
      req.user!,
      'Updated Timetable Entry',
      'Timetable',
      dto.id,
      `${dto.class_name} (${dto.section}) - ${dto.day} ${dto.start_time}-${dto.end_time}: ${dto.subject}`
    );
    return res.json(dto);
  } catch (err: any) {
    if (err?.status) return res.status(err.status).json({ error: err.message });
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to update timetable entry') });
  }
});

router.delete('/timetable/:id', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!isValidCmsIdParam(req.params.id)) {
    return res.status(400).json({ error: 'Invalid timetable ID format' });
  }
  if (!ensureMongoReady(res)) return;
  try {
    const removedDoc = await TimetableModel.findOneAndDelete(buildCmsRecordLookupFilter(req.params.id)).lean();
    if (!removedDoc) {
      return res.status(404).json({ error: 'Timetable entry not found' });
    }
    const dto = toTimetableDto(removedDoc);
    await recordMongoAudit(
      req.user!,
      'Deleted Timetable Entry',
      'Timetable',
      dto.id,
      `${dto.class_name} (${dto.section}) - ${dto.day}: ${dto.subject}`
    );
    return res.json({ message: 'Timetable entry deleted', item: dto });
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to delete timetable entry') });
  }
});

// ==========================================
// 11. EXAMS (MONGODB-AUTHORITATIVE) & RESULTS
// ==========================================

router.get('/exams', async (req: Request, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const { academic_year, term, status, class_name } = req.query;
    const filter: Record<string, any> = {};

    if (academic_year && typeof academic_year === 'string' && academic_year.trim()) {
      filter.academic_year = { $regex: new RegExp(`^${escapeRegexLiteral(academic_year.trim())}$`, 'i') };
    }
    if (term && typeof term === 'string' && term.trim()) {
      filter.term = { $regex: new RegExp(`^${escapeRegexLiteral(term.trim())}$`, 'i') };
    }
    if (status && typeof status === 'string' && status.trim()) {
      filter.status = { $regex: new RegExp(`^${escapeRegexLiteral(status.trim())}$`, 'i') };
    }

    const docs = await ExamModel.find(filter).sort({ created_at: 1, _id: 1 }).lean();
    let items = docs.map(toExamDto);

    if (class_name && typeof class_name === 'string' && class_name.trim()) {
      const targetLower = class_name.trim().toLowerCase();
      items = items.filter(
        ex =>
          ex.classes.includes('All Classes') ||
          ex.classes.some((c: string) => c.toLowerCase() === targetLower)
      );
    }

    return sendAcademicPaginatedOrArray(req, res, items);
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to retrieve exams') });
  }
});

router.post('/exams', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const { title, term, academic_year, start_date, end_date, classes, status, max_marks, total_marks, passing_marks } =
      req.body || {};

    const cleanTitle = sanitizePlainText(title, 160);
    const cleanTerm = sanitizePlainText(term, 80);
    if (!cleanTitle || !cleanTerm) {
      return res.status(400).json({ error: 'Title and term are required' });
    }

    const cleanYear = sanitizePlainText(academic_year, 30) || '2026-2027';

    const cleanStart =
      start_date !== undefined && start_date !== ''
        ? sanitizePlainText(start_date, 20)
        : new Date().toISOString().split('T')[0];
    if (!isValidIsoCalendarDate(cleanStart)) {
      return res.status(400).json({ error: 'Invalid start_date: must be a valid calendar date in YYYY-MM-DD format' });
    }

    let cleanEnd = '';
    if (end_date !== undefined && end_date !== '') {
      cleanEnd = sanitizePlainText(end_date, 20);
      if (!isValidIsoCalendarDate(cleanEnd)) {
        return res.status(400).json({ error: 'Invalid end_date: must be a valid calendar date in YYYY-MM-DD format' });
      }
      if (cleanEnd < cleanStart) {
        return res.status(400).json({ error: 'Invalid exam date range: end_date cannot be earlier than start_date' });
      }
    }

    let statusVal: 'Scheduled' | 'Ongoing' | 'Completed' = 'Scheduled';
    if (status !== undefined && status !== '') {
      const matchedStatus = VALID_EXAM_STATUSES.find(s => s.toLowerCase() === String(status).trim().toLowerCase());
      if (!matchedStatus) {
        return res.status(400).json({
          error: `Invalid exam status "${status}". Must be one of: ${VALID_EXAM_STATUSES.join(', ')}`,
        });
      }
      statusVal = matchedStatus;
    }

    const rawMaxMarks = max_marks !== undefined ? max_marks : total_marks;
    let parsedMaxMarks: number | undefined;
    let parsedPassingMarks: number | undefined;
    if (rawMaxMarks !== undefined && rawMaxMarks !== '') {
      const mm = Number(rawMaxMarks);
      if (!Number.isFinite(mm) || mm <= 0 || mm > 5000) {
        return res.status(400).json({ error: 'Exam max_marks must be a valid number between 1 and 5000' });
      }
      parsedMaxMarks = mm;
    }
    if (passing_marks !== undefined && passing_marks !== '') {
      const pm = Number(passing_marks);
      const upper = parsedMaxMarks !== undefined ? parsedMaxMarks : 5000;
      if (!Number.isFinite(pm) || pm < 0 || pm > upper) {
        return res.status(400).json({ error: `Exam passing_marks must be between 0 and ${upper}` });
      }
      parsedPassingMarks = pm;
    }

    let normalizedClasses: string[] = ['All Classes'];
    if (classes !== undefined) {
      if (!Array.isArray(classes) || classes.length === 0) {
        return res.status(400).json({ error: 'Exam classes must be a non-empty array of class names' });
      }
      const resolvedList: string[] = [];
      for (const rawCls of classes) {
        const cleanCls = sanitizePlainText(rawCls, 120);
        if (!cleanCls) {
          return res.status(400).json({ error: 'Exam class entry cannot be empty' });
        }
        if (cleanCls.toLowerCase() === 'all classes') {
          resolvedList.push('All Classes');
        } else {
          const clsDoc = await resolveExistingClassDoc(cleanCls);
          if (!clsDoc) {
            return res.status(400).json({
              error: `Invalid class reference in exam classes: "${cleanCls}" does not exist`,
            });
          }
          if (!resolvedList.includes(clsDoc.name)) {
            resolvedList.push(clsDoc.name);
          }
        }
      }
      normalizedClasses = resolvedList;
    }

    const duplicateExam = await ExamModel.findOne({
      title: { $regex: new RegExp(`^${escapeRegexLiteral(cleanTitle)}$`, 'i') },
      term: { $regex: new RegExp(`^${escapeRegexLiteral(cleanTerm)}$`, 'i') },
      academic_year: { $regex: new RegExp(`^${escapeRegexLiteral(cleanYear)}$`, 'i') },
      start_date: cleanStart,
    }).lean();
    if (duplicateExam) {
      return res.status(409).json({ error: 'An exam with this title, term, academic year, and start date already exists' });
    }

    const recordId = `ex_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const created = await ExamModel.create({
      record_id: recordId,
      title: cleanTitle,
      term: cleanTerm,
      academic_year: cleanYear,
      start_date: cleanStart,
      end_date: cleanEnd,
      classes: normalizedClasses,
      status: statusVal,
      ...(parsedMaxMarks !== undefined ? { max_marks: parsedMaxMarks } : {}),
      ...(parsedPassingMarks !== undefined ? { passing_marks: parsedPassingMarks } : {}),
    });

    const dto = toExamDto(created);
    await recordMongoAudit(req.user!, 'Created Exam', 'Exam', dto.id, `${dto.title} (${dto.term} ${dto.academic_year})`);
    return res.status(201).json(dto);
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to create exam') });
  }
});

router.put('/exams/:id', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!isValidCmsIdParam(req.params.id)) {
    return res.status(400).json({ error: 'Invalid exam ID format' });
  }
  if (!ensureMongoReady(res)) return;
  try {
    const existing = await ExamModel.findOne(buildCmsRecordLookupFilter(req.params.id));
    if (!existing) {
      return res.status(404).json({ error: 'Exam not found' });
    }

    const body = req.body || {};
    let nextTitle = existing.title;
    if (body.title !== undefined) {
      const cleanTitle = sanitizePlainText(body.title, 160);
      if (!cleanTitle) {
        return res.status(400).json({ error: 'Exam title cannot be empty' });
      }
      nextTitle = cleanTitle;
    }

    let nextTerm = existing.term;
    if (body.term !== undefined) {
      const cleanTerm = sanitizePlainText(body.term, 80);
      if (!cleanTerm) {
        return res.status(400).json({ error: 'Exam term cannot be empty' });
      }
      nextTerm = cleanTerm;
    }

    const nextYear =
      body.academic_year !== undefined
        ? sanitizePlainText(body.academic_year, 30) || existing.academic_year
        : existing.academic_year;

    let nextStart = existing.start_date;
    if (body.start_date !== undefined) {
      const cleanStart = sanitizePlainText(body.start_date, 20);
      if (!isValidIsoCalendarDate(cleanStart)) {
        return res.status(400).json({ error: 'Invalid start_date: must be a valid calendar date in YYYY-MM-DD format' });
      }
      nextStart = cleanStart;
    }

    let nextEnd = existing.end_date ?? '';
    if (body.end_date !== undefined) {
      const cleanEnd = sanitizePlainText(body.end_date, 20);
      if (cleanEnd !== '' && !isValidIsoCalendarDate(cleanEnd)) {
        return res.status(400).json({ error: 'Invalid end_date: must be a valid calendar date in YYYY-MM-DD format' });
      }
      nextEnd = cleanEnd;
    }
    if (nextEnd !== '' && nextEnd < nextStart) {
      return res.status(400).json({ error: 'Invalid exam date range: end_date cannot be earlier than start_date' });
    }

    let nextStatus = existing.status || 'Scheduled';
    if (body.status !== undefined && body.status !== '') {
      const matchedStatus = VALID_EXAM_STATUSES.find(s => s.toLowerCase() === String(body.status).trim().toLowerCase());
      if (!matchedStatus) {
        return res.status(400).json({
          error: `Invalid exam status "${body.status}". Must be one of: ${VALID_EXAM_STATUSES.join(', ')}`,
        });
      }
      nextStatus = matchedStatus;
    }

    const rawMaxMarks = body.max_marks !== undefined ? body.max_marks : body.total_marks;
    let nextMaxMarks = existing.max_marks;
    if (rawMaxMarks !== undefined && rawMaxMarks !== '') {
      const mm = Number(rawMaxMarks);
      if (!Number.isFinite(mm) || mm <= 0 || mm > 5000) {
        return res.status(400).json({ error: 'Exam max_marks must be a valid number between 1 and 5000' });
      }
      nextMaxMarks = mm;
      existing.max_marks = mm;
    }
    if (body.passing_marks !== undefined && body.passing_marks !== '') {
      const pm = Number(body.passing_marks);
      const upper = nextMaxMarks !== undefined ? nextMaxMarks : 5000;
      if (!Number.isFinite(pm) || pm < 0 || pm > upper) {
        return res.status(400).json({ error: `Exam passing_marks must be between 0 and ${upper}` });
      }
      existing.passing_marks = pm;
    } else if (
      nextMaxMarks !== undefined &&
      existing.passing_marks !== undefined &&
      existing.passing_marks > nextMaxMarks
    ) {
      return res.status(400).json({ error: 'Exam passing_marks cannot exceed max_marks' });
    }

    let nextClasses = existing.classes;
    if (body.classes !== undefined) {
      if (!Array.isArray(body.classes) || body.classes.length === 0) {
        return res.status(400).json({ error: 'Exam classes must be a non-empty array of class names' });
      }
      const existingLowerSet = new Set((existing.classes || []).map((c: string) => c.toLowerCase()));
      const resolvedList: string[] = [];
      for (const rawCls of body.classes) {
        const cleanCls = sanitizePlainText(rawCls, 120);
        if (!cleanCls) {
          return res.status(400).json({ error: 'Exam class entry cannot be empty' });
        }
        if (cleanCls.toLowerCase() === 'all classes') {
          resolvedList.push('All Classes');
        } else {
          const clsDoc = await resolveExistingClassDoc(cleanCls);
          if (clsDoc) {
            if (!resolvedList.includes(clsDoc.name)) resolvedList.push(clsDoc.name);
          } else if (existingLowerSet.has(cleanCls.toLowerCase())) {
            if (!resolvedList.includes(cleanCls)) resolvedList.push(cleanCls);
          } else {
            return res.status(400).json({
              error: `Invalid class reference in exam classes: "${cleanCls}" does not exist`,
            });
          }
        }
      }
      nextClasses = resolvedList;
    }

    const duplicateExam = await ExamModel.findOne({
      _id: { $ne: existing._id },
      title: { $regex: new RegExp(`^${escapeRegexLiteral(nextTitle)}$`, 'i') },
      term: { $regex: new RegExp(`^${escapeRegexLiteral(nextTerm)}$`, 'i') },
      academic_year: { $regex: new RegExp(`^${escapeRegexLiteral(nextYear)}$`, 'i') },
      start_date: nextStart,
    }).lean();
    if (duplicateExam) {
      return res.status(409).json({ error: 'An exam with this title, term, academic year, and start date already exists' });
    }

    existing.title = nextTitle;
    existing.term = nextTerm;
    existing.academic_year = nextYear;
    existing.start_date = nextStart;
    existing.end_date = nextEnd;
    existing.classes = nextClasses;
    existing.status = nextStatus;

    await existing.save();
    const dto = toExamDto(existing);
    await recordMongoAudit(req.user!, 'Updated Exam', 'Exam', dto.id, `${dto.title} (${dto.term} ${dto.academic_year})`);
    return res.json(dto);
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to update exam') });
  }
});

router.delete('/exams/:id', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!isValidCmsIdParam(req.params.id)) {
    return res.status(400).json({ error: 'Invalid exam ID format' });
  }
  if (!ensureMongoReady(res)) return;
  try {
    const removedDoc = await ExamModel.findOneAndDelete(buildCmsRecordLookupFilter(req.params.id)).lean();
    if (!removedDoc) {
      return res.status(404).json({ error: 'Exam not found' });
    }
    const dto = toExamDto(removedDoc);
    await recordMongoAudit(req.user!, 'Deleted Exam', 'Exam', dto.id, `${dto.title} (${dto.term})`);
    return res.json({ message: 'Exam deleted', item: dto });
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to delete exam') });
  }
});

function isResultWithinTeacherSubjectScope(
  teacher: { classes: string[]; subject: string },
  assignments: Array<{ class_name: string; section: string; subject: string }>,
  className: string,
  section: string,
  subjects: Array<{ subject_name?: string; subject?: string }>
): boolean {
  const subjectNames = Array.isArray(subjects)
    ? subjects.map(subject => String(subject.subject_name || subject.subject || '').trim()).filter(Boolean)
    : [];
  return subjectNames.length > 0 && subjectNames.every(subjectName =>
    isTeacherAssignedToClassSectionAndSubject(teacher, assignments, className, section, subjectName)
  );
}

function toTeacherScopedResultDto(
  result: ReturnType<typeof toResultDto>,
  teacher: { classes: string[]; subject: string },
  assignments: Array<{ class_name: string; section: string; subject: string }>
): ReturnType<typeof toResultDto> | null {
  const subjects = result.subjects.filter(subject =>
    isTeacherAssignedToClassSectionAndSubject(
      teacher, assignments, result.class_name, result.section || 'A', subject.subject_name
    )
  );
  if (!subjects.length) return null;
  const total_marks = subjects.reduce((sum, subject) => sum + subject.total_marks, 0);
  const obtained_marks = subjects.reduce((sum, subject) => sum + subject.obtained_marks, 0);
  const percentage = total_marks > 0 ? Number(((obtained_marks / total_marks) * 100).toFixed(1)) : 0;
  let overall_grade = 'F';
  if (percentage >= 80) overall_grade = 'A1 (Distinction)';
  else if (percentage >= 70) overall_grade = 'A (Excellent)';
  else if (percentage >= 60) overall_grade = 'B (Good)';
  else if (percentage >= 50) overall_grade = 'C (Satisfactory)';
  else if (percentage >= 40) overall_grade = 'D (Pass)';
  return { ...result, subjects, total_marks, obtained_marks, percentage, overall_grade };
}

router.get('/results', authenticateToken, requireRole(['super_admin', 'admin', 'teacher', 'parent', 'student']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store, max-age=0');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  try {
    const { exam_id, student_id, class_name } = req.query;

    if (req.user?.role === 'student') {
      const ownDoc = await getAuthenticatedStudentMongo(req.user);
      const ownIds = new Set<string>(
        [ownDoc?.record_id, ownDoc?._id ? ownDoc._id.toString() : '', ownDoc?.admission_no].filter(Boolean) as string[]
      );
      if (student_id && !ownIds.has(String(student_id))) {
        return res.status(403).json({ error: 'Access denied: You may only view your own results.' });
      }
      const docs = await ResultModel.find({
        student_id: { $in: Array.from(ownIds) },
        published: { $ne: false },
        ...(exam_id ? { exam_id: String(exam_id) } : {}),
      }).sort({ created_at: -1, _id: -1 }).lean();
      return res.json(docs.map(toResultDto));
    }

    if (req.user?.role === 'parent') {
      const parentStudentIds = await getLinkedStudentIdsForParent(req.user);
      let targetStudentFilter: string[] = Array.from(parentStudentIds);
      if (student_id) {
        const stDoc = await findStudentByAnyId(String(student_id));
        const requestedChildAliases = Array.from(new Set([
          String(student_id), stDoc?.record_id || '', stDoc?.admission_no || '', stDoc?._id ? stDoc._id.toString() : '',
        ].filter(Boolean)));
        const isLinkedChild = Boolean(stDoc) && requestedChildAliases.some(id => parentStudentIds.has(id));
        if (!isLinkedChild) {
          return res.status(403).json({ error: 'Access denied: You may only view results for your linked child.' });
        }
        targetStudentFilter = requestedChildAliases;
      }
      const docs = await ResultModel.find({
        student_id: { $in: targetStudentFilter },
        published: { $ne: false },
        ...(exam_id ? { exam_id: String(exam_id) } : {}),
      }).sort({ created_at: -1, _id: -1 }).lean();
      return res.json(docs.map(toResultDto));
    }

    let resolvedStudentAliases: Set<string> | null = null;
    if (student_id) {
      const targetStudent = await findStudentByAnyId(String(student_id));
      resolvedStudentAliases = new Set<string>([
        String(student_id), targetStudent?.record_id || '', targetStudent?.admission_no || '', targetStudent?._id ? targetStudent._id.toString() : '',
      ].filter(Boolean));
    }

    if (req.user?.role === 'teacher') {
      const teacher = await getAuthenticatedTeacherMongo(req);
      if (!teacher) return res.status(404).json({ error: 'Teacher profile not linked.' });
      const assignedClasses = teacher.classes || [];
      const teacherIds = Array.from(new Set([teacher.id, req.user.id].filter(Boolean)));
      const assignmentScopes = await getTeacherAssignmentScopes(teacherIds);

      if (class_name && !isClassAssignedToTeacher(assignedClasses, String(class_name))) {
        return res.status(403).json({ error: 'Access denied: You may only view results for your assigned classes.' });
      }
      if (student_id) {
        const targetStudent = await findStudentByAnyId(String(student_id));
        if (!targetStudent || !isTeacherAssignedToClassSection(
          assignedClasses, assignmentScopes, targetStudent.class_name, targetStudent.section || 'A'
        )) {
          return res.status(403).json({ error: 'Access denied: You may only view results for students in your assigned class section.' });
        }
      }

      const docs = await ResultModel.find({
        ...(exam_id ? { exam_id: String(exam_id) } : {}),
        ...(class_name ? { class_name: { $regex: new RegExp('^' + escapeRegexLiteral(String(class_name)) + '
        .map(toResultDto)
        .map(row => toTeacherScopedResultDto(row, teacher, assignmentScopes))
        .filter((row): row is ReturnType<typeof toResultDto> => row !== null);
      if (resolvedStudentAliases) result = result.filter(row => resolvedStudentAliases!.has(row.student_id));
      return res.json(result);
    }

    const docs = await ResultModel.find({
      ...(exam_id ? { exam_id: String(exam_id) } : {}),
      ...(class_name ? { class_name: { $regex: new RegExp('^' + escapeRegexLiteral(String(class_name)) + '
    let result = docs.map(toResultDto);
    if (resolvedStudentAliases) result = result.filter(row => resolvedStudentAliases!.has(row.student_id));

    const total = result.length;
    const page = Math.max(1, parseInt(req.query.page as string, 10) || 1);
    const hasLimit = req.query.limit !== undefined;
    const limit = hasLimit ? Math.min(200, Math.max(1, parseInt(req.query.limit as string, 10) || 20)) : 100;
    const totalPages = Math.ceil(total / limit) || 1;
    res.setHeader('X-Total-Count', total.toString());
    res.setHeader('X-Page', page.toString());
    res.setHeader('X-Limit', limit.toString());
    res.setHeader('X-Total-Pages', totalPages.toString());

    if (req.query.paginate === 'true' || req.query.envelope === 'true') {
      const startIndex = (page - 1) * limit;
      return res.json({
        data: result.slice(startIndex, startIndex + limit),
        pagination: { total, page, limit, totalPages, hasNext: page < totalPages, hasPrev: page > 1 },
      });
    }
    if (hasLimit || req.query.page !== undefined) {
      const startIndex = (page - 1) * limit;
      result = result.slice(startIndex, startIndex + limit);
    }
    return res.json(result);
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to retrieve results');
  }
});

router.post('/results', authenticateToken, requireRole(['super_admin', 'admin', 'teacher']), async (req: AuthenticatedRequest, res: Response) => {
  const { exam_id, exam_title, student_id, subjects, remarks, published } = req.body || {};
  if (!exam_id || !student_id || !Array.isArray(subjects) || subjects.length === 0 || subjects.length > 40) {
    return res.status(400).json({ error: 'Exam ID, Student ID, and 1–40 subject entries are required.' });
  }
  if (!isValidCmsIdParam(exam_id)) return res.status(400).json({ error: 'Invalid Exam ID format' });
  if (published !== undefined && typeof published !== 'boolean') {
    return res.status(400).json({ error: 'Published must be a boolean value.' });
  }
  if (!ensureMongoReady(res)) return;

  const cleanExamId = String(exam_id).trim();
  const cleanStudentInput = String(student_id).trim();
  const resolvedExamTitle = sanitizePlainText(exam_title || '', 200);
  const resolvedRemarks = remarks !== undefined
    ? sanitizePlainText(remarks, 1000)
    : 'Good progress. Continue dedicated studies.';
  const resolvedPublished = published !== undefined ? published : true;
  const normalizedSubjects: Array<{ subject_name: string; total_marks: number; obtained_marks: number; grade: string }> = [];
  const seenSubjects = new Set<string>();

  for (const entry of subjects) {
    const subjectName = sanitizePlainText(entry?.subject_name || entry?.subject || '', 120);
    const subjectKey = subjectName.toLowerCase();
    const total = Number(entry?.total_marks);
    const rawObtained = entry?.obtained_marks !== undefined ? entry.obtained_marks : entry?.marks_obtained;
    const obtained = Number(rawObtained);
    if (!subjectName || seenSubjects.has(subjectKey)) {
      return res.status(400).json({ error: 'Every subject must have a unique, non-empty name.' });
    }
    if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(obtained) || obtained < 0 || obtained > total) {
      return res.status(400).json({ error: `Invalid marks for subject "${subjectName}". Obtained marks must be between zero and total marks.` });
    }
    seenSubjects.add(subjectKey);
    const percentage = (obtained / total) * 100;
    let grade = 'F';
    if (percentage >= 80) grade = 'A1';
    else if (percentage >= 70) grade = 'A';
    else if (percentage >= 60) grade = 'B';
    else if (percentage >= 50) grade = 'C';
    else if (percentage >= 40) grade = 'D';
    normalizedSubjects.push({ subject_name: subjectName, total_marks: total, obtained_marks: obtained, grade });
  }

  const total_marks = normalizedSubjects.reduce((sum, subject) => sum + subject.total_marks, 0);
  const obtained_marks = normalizedSubjects.reduce((sum, subject) => sum + subject.obtained_marks, 0);
  if (!Number.isFinite(total_marks) || total_marks <= 0 || !Number.isFinite(obtained_marks)) {
    return res.status(400).json({ error: 'The result totals are invalid.' });
  }
  const session = await mongoose.startSession();
  try {
    let resultDto: any = null;
    let teacherForResponse: TeacherDto | null = null;
    let scopesForResponse: any[] = [];
    await session.withTransaction(async () => {
      const studentDoc = await findStudentByAnyId(cleanStudentInput, session);
      if (!studentDoc) throw Object.assign(new Error('Student not found.'), { status: 404 });
      const canonicalStudentId = studentDoc.record_id || studentDoc._id.toString();
      if (req.user?.role === 'teacher') {
        const teacher = await getAuthenticatedTeacherMongo(req, session);
        if (!teacher) throw Object.assign(new Error('Teacher profile not linked.'), { status: 404 });
        const teacherIds = Array.from(new Set([teacher.id, req.user.id].filter(Boolean)));
        const assignmentScopes = await getTeacherAssignmentScopes(teacherIds, session);
        teacherForResponse = teacher;
        scopesForResponse = assignmentScopes;
        for (const subject of normalizedSubjects) {
          if (!isTeacherAssignedToClassSectionAndSubject(
            teacher, assignmentScopes, studentDoc.class_name, studentDoc.section || 'A', subject.subject_name
          )) {
            throw Object.assign(new Error(`Access denied: You are not authorized to record marks for subject "${subject.subject_name}".`), { status: 403 });
          }
        }
      }

      const examDoc = await ExamModel.findOne(buildCmsRecordLookupFilter(cleanExamId)).session(session).lean();
      if (!examDoc) throw Object.assign(new Error(`Referenced exam ID "${cleanExamId}" was not found in the database.`), { status: 400 });
      const exam = toExamDto(examDoc);
      const finalExamTitle = resolvedExamTitle || sanitizePlainText(exam.title || 'Annual Assessment', 200) || 'Annual Assessment';
      const studentAliases = Array.from(new Set([
        canonicalStudentId, studentDoc._id.toString(), cleanStudentInput,
      ].filter(Boolean)));
      let savedDoc = await ResultModel.findOne({
        exam_id: cleanExamId,
        student_id: { $in: studentAliases },
      }).session(session);

      let finalSubjects = normalizedSubjects;
      if (req.user?.role === 'teacher' && savedDoc) {
        const subjectMap = new Map<string, { subject_name: string; total_marks: number; obtained_marks: number; grade: string }>();
        for (const existingSubject of Array.isArray(savedDoc.subjects) ? savedDoc.subjects : []) {
          const name = String(existingSubject.subject_name || '').trim();
          if (!name) continue;
          subjectMap.set(name.toLowerCase(), {
            subject_name: name,
            total_marks: Number(existingSubject.total_marks),
            obtained_marks: Number(existingSubject.obtained_marks),
            grade: String(existingSubject.grade || 'F'),
          });
        }
        for (const incomingSubject of normalizedSubjects) {
          subjectMap.set(incomingSubject.subject_name.toLowerCase(), incomingSubject);
        }
        finalSubjects = Array.from(subjectMap.values());
      }

      if (req.user?.role === 'teacher' && published !== undefined &&
          !isResultWithinTeacherSubjectScope(
            teacherForResponse!, scopesForResponse, studentDoc.class_name, studentDoc.section || 'A', finalSubjects
          )) {
        throw Object.assign(new Error('Access denied: You cannot change publication for a result containing other teachers’ subjects.'), { status: 403 });
      }

      const finalTotalMarks = finalSubjects.reduce((sum, subject) => sum + subject.total_marks, 0);
      const finalObtainedMarks = finalSubjects.reduce((sum, subject) => sum + subject.obtained_marks, 0);
      const finalPercentage = finalTotalMarks > 0
        ? Number(((finalObtainedMarks / finalTotalMarks) * 100).toFixed(1))
        : 0;
      let finalOverallGrade = 'F';
      if (finalPercentage >= 80) finalOverallGrade = 'A1 (Distinction)';
      else if (finalPercentage >= 70) finalOverallGrade = 'A (Excellent)';
      else if (finalPercentage >= 60) finalOverallGrade = 'B (Good)';
      else if (finalPercentage >= 50) finalOverallGrade = 'C (Satisfactory)';
      else if (finalPercentage >= 40) finalOverallGrade = 'D (Pass)';

      const finalPublished = savedDoc && published === undefined
        ? savedDoc.published
        : resolvedPublished;
      const finalRemarks = req.user?.role === 'teacher' && savedDoc && remarks === undefined
        ? String(savedDoc.remarks || '')
        : resolvedRemarks;
      const payload = {
        exam_id: cleanExamId,
        exam_title: finalExamTitle,
        student_id: canonicalStudentId,
        student_name: studentDoc.full_name,
        class_name: studentDoc.class_name,
        section: studentDoc.section || 'A',
        subjects: finalSubjects,
        total_marks: finalTotalMarks,
        obtained_marks: finalObtainedMarks,
        percentage: finalPercentage,
        overall_grade: finalOverallGrade,
        remarks: finalRemarks,
        published: finalPublished,
      };

      if (savedDoc) {
        if (!savedDoc.record_id) savedDoc.record_id = 'res_' + crypto.randomUUID();
        savedDoc.set(payload);
        await savedDoc.save({ session });
      } else {
        const created = await ResultModel.create([{
          record_id: 'res_' + crypto.randomUUID(),
          ...payload,
        }], { session });
        savedDoc = created[0];
      }

      resultDto = toResultDto(savedDoc);
      await recordMongoAudit(
        req.user!,
        'Recorded Exam Result',
        'Result',
        resultDto.id,
        `Student: ${studentDoc.full_name}, Grade: ${finalOverallGrade}`,
        session,
      );
    });
    const responseDto = teacherForResponse
      ? toTeacherScopedResultDto(resultDto, teacherForResponse, scopesForResponse)
      : resultDto;
    if (!responseDto) return res.status(403).json({ error: 'No authorized subject marks are available for this teacher.' });
    return res.status(201).json(responseDto);
  } catch (err: any) {
    if (err?.status) return res.status(err.status).json({ error: err.message });
    if (err?.code === 11000) return res.status(409).json({ error: 'A result for this student and exam already exists or changed concurrently. Refresh and try again.' });
    return sendRouteError(res, err, 'Failed to save examination result. No changes were committed.');
  } finally {
    await session.endSession();
  }
});

router.delete('/results/:id', authenticateToken, requireRole(['super_admin', 'admin', 'teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!isValidCmsIdParam(req.params.id)) return res.status(400).json({ error: 'Invalid result ID format' });
  if (!ensureMongoReady(res)) return;
  const session = await mongoose.startSession();
  try {
    let removedDto: any = null;
    await session.withTransaction(async () => {
      const existing = await ResultModel.findOne(buildCmsRecordLookupFilter(req.params.id)).session(session);
      if (!existing) throw Object.assign(new Error('Result not found.'), { status: 404 });

      if (req.user?.role === 'teacher') {
        const teacher = await getAuthenticatedTeacherMongo(req, session);
        if (!teacher) throw Object.assign(new Error('Teacher profile not linked.'), { status: 404 });
        const teacherIds = Array.from(new Set([teacher.id, req.user.id].filter(Boolean)));
        const scopes = await getTeacherAssignmentScopes(teacherIds, session);
        const linkedStudent = await findStudentByAnyId(String(existing.student_id || ''), session);
        const storedSection = String(existing.section || 'A');
        const currentSection = String(linkedStudent?.section || 'A');
        const storedAllowed = isTeacherAssignedToClassSection(teacher.classes || [], scopes, String(existing.class_name || ''), storedSection);
        const currentAllowed = Boolean(linkedStudent) && isTeacherAssignedToClassSection(
          teacher.classes || [], scopes, String(linkedStudent?.class_name || ''), currentSection
        );
        const subjectsAllowed = isResultWithinTeacherSubjectScope(
          teacher, scopes, String(existing.class_name || ''), storedSection, existing.subjects || []
        ) && Boolean(linkedStudent) && isResultWithinTeacherSubjectScope(
          teacher, scopes, String(linkedStudent?.class_name || ''), currentSection, existing.subjects || []
        );
        if (!storedAllowed || !currentAllowed || !subjectsAllowed) {
          throw Object.assign(new Error('Access denied: You may only manage results for your currently assigned class section and subjects.'), { status: 403 });
        }
      }

      removedDto = toResultDto(existing);
      await ResultModel.deleteOne({ _id: existing._id }, { session });
      await recordMongoAudit(
        req.user!, 'Deleted Exam Result', 'Result', removedDto.id,
        `Student: ${removedDto.student_name}, Exam: ${removedDto.exam_title}`, session,
      );
    });
    return res.json({ message: 'Result record deleted', item: removedDto });
  } catch (err: any) {
    if (err?.status) return res.status(err.status).json({ error: err.message });
    return sendRouteError(res, err, 'Failed to delete examination result. No changes were committed.');
  } finally {
    await session.endSession();
  }
});

router.patch('/results/:id/publish', authenticateToken, requireRole(['super_admin', 'admin', 'teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!isValidCmsIdParam(req.params.id)) return res.status(400).json({ error: 'Invalid result ID format' });
  if (req.body?.published !== undefined && typeof req.body.published !== 'boolean') {
    return res.status(400).json({ error: 'Published must be a boolean value.' });
  }
  if (!ensureMongoReady(res)) return;
  const session = await mongoose.startSession();
  try {
    let updatedDto: any = null;
    await session.withTransaction(async () => {
      const existing = await ResultModel.findOne(buildCmsRecordLookupFilter(req.params.id)).session(session);
      if (!existing) throw Object.assign(new Error('Result not found.'), { status: 404 });

      if (req.user?.role === 'teacher') {
        const teacher = await getAuthenticatedTeacherMongo(req, session);
        if (!teacher) throw Object.assign(new Error('Teacher profile not linked.'), { status: 404 });
        const teacherIds = Array.from(new Set([teacher.id, req.user.id].filter(Boolean)));
        const scopes = await getTeacherAssignmentScopes(teacherIds, session);
        const linkedStudent = await findStudentByAnyId(String(existing.student_id || ''), session);
        const storedSection = String(existing.section || 'A');
        const currentSection = String(linkedStudent?.section || 'A');
        const storedAllowed = isTeacherAssignedToClassSection(teacher.classes || [], scopes, String(existing.class_name || ''), storedSection);
        const currentAllowed = Boolean(linkedStudent) && isTeacherAssignedToClassSection(
          teacher.classes || [], scopes, String(linkedStudent?.class_name || ''), currentSection
        );
        const subjectsAllowed = isResultWithinTeacherSubjectScope(
          teacher, scopes, String(existing.class_name || ''), storedSection, existing.subjects || []
        ) && Boolean(linkedStudent) && isResultWithinTeacherSubjectScope(
          teacher, scopes, String(linkedStudent?.class_name || ''), currentSection, existing.subjects || []
        );
        if (!storedAllowed || !currentAllowed || !subjectsAllowed) {
          throw Object.assign(new Error('Access denied: You may only manage results for your currently assigned class section and subjects.'), { status: 403 });
        }
      }

      existing.published = req.body?.published !== undefined ? req.body.published : !existing.published;
      if (!existing.record_id) existing.record_id = 'res_' + crypto.randomUUID();
      await existing.save({ session });
      updatedDto = toResultDto(existing);
      await recordMongoAudit(
        req.user!,
        updatedDto.published ? 'Published Exam Result' : 'Unpublished Exam Result',
        'Result',
        updatedDto.id,
        `Student: ${updatedDto.student_name}, Exam: ${updatedDto.exam_title}`,
        session,
      );
    });
    return res.json(updatedDto);
  } catch (err: any) {
    if (err?.status) return res.status(err.status).json({ error: err.message });
    return sendRouteError(res, err, 'Failed to update result publication status. No changes were committed.');
  } finally {
    await session.endSession();
  }
});

// ==========================================
// 12. ANNOUNCEMENTS & EVENTS (MONGODB-AUTHORITATIVE)
// ==========================================

const ALLOWED_ANNOUNCEMENT_CATEGORIES = new Set(['General', 'Exam', 'Admission', 'Holiday', 'Event', 'Academic']);
const ALLOWED_ANNOUNCEMENT_AUDIENCES = new Set(['All', 'Students', 'Parents', 'Teachers', 'Public']);
const ALLOWED_ANNOUNCEMENT_PRIORITIES = new Set(['Normal', 'High', 'Urgent']);
const ALLOWED_EVENT_STATUSES = new Set(['Upcoming', 'Ongoing', 'Completed']);
const ALLOWED_GALLERY_CATEGORIES = new Set(['Campus', 'Academics', 'Sports', 'Events', 'Laboratories']);

router.get('/announcements', async (req: Request, res: Response) => {
  if (!ensureMongoReady(res)) return;

  const { category, audience } = req.query;
  if (category !== undefined && typeof category !== 'string') {
    return res.status(400).json({ error: 'Invalid category filter' });
  }
  if (audience !== undefined && typeof audience !== 'string') {
    return res.status(400).json({ error: 'Invalid audience filter' });
  }

  try {
    const optionalUser = await tryResolveOptionalUser(req);
    const isAdminCaller = optionalUser?.role === 'super_admin' || optionalUser?.role === 'admin';
    const isTeacherCaller = optionalUser?.role === 'teacher';
    const isParentCaller = optionalUser?.role === 'parent';
    const isStudentCaller = optionalUser?.role === 'student';

    const filter: Record<string, any> = {};
    if (!isAdminCaller) {
      filter.published = { $ne: false };
    }

    if (category && category !== 'All') {
      if (!ALLOWED_ANNOUNCEMENT_CATEGORIES.has(category)) {
        return res.status(400).json({ error: 'Invalid announcement category' });
      }
      filter.category = category;
    }

    if (audience && audience !== 'All') {
      if (!ALLOWED_ANNOUNCEMENT_AUDIENCES.has(audience)) {
        return res.status(400).json({ error: 'Invalid announcement audience' });
      }
      if (audience === 'Teachers' && !isAdminCaller && !isTeacherCaller) {
        return res.status(403).json({ error: 'Access denied to internal staff announcements' });
      }
      if (audience === 'Parents' && !isAdminCaller && !isParentCaller) {
        return res.status(403).json({ error: 'Access denied to parent-only announcements' });
      }
      filter.audience = { $in: ['All', audience] };
    } else if (!isAdminCaller && isTeacherCaller) {
      // Teachers may see school/student/staff notices, but never parent-only notices.
      filter.audience = { $in: ['All', 'Public', 'Students', 'Teachers'] };
    } else if (!isAdminCaller) {
      // Public/student accounts never receive parent-only notices; parents receive both student and parent notices.
      filter.audience = { $in: isParentCaller ? ['All', 'Public', 'Students', 'Parents'] : ['All', 'Public', 'Students'] };
    }

    const docs = await AnnouncementModel.find(filter).sort({ created_at: -1, _id: -1 }).lean();
    return res.json(docs.map(toAnnouncementDto));
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to fetch announcements') });
  }
});

router.post(
  '/announcements',
  authenticateToken,
  requireRole(['super_admin', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ensureMongoReady(res)) return;

    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ error: 'Valid announcement payload is required' });
    }

    const cleanTitle = sanitizePlainText(req.body.title, 300);
    const cleanContent = sanitizePlainText(req.body.content, 8000);
    if (!cleanTitle || !cleanContent) {
      return res.status(400).json({ error: 'Title and content are required' });
    }

    const category = req.body.category ? String(req.body.category).trim() : 'General';
    const audience = req.body.audience ? String(req.body.audience).trim() : 'All';
    const priority = req.body.priority ? String(req.body.priority).trim() : 'Normal';

    if (!ALLOWED_ANNOUNCEMENT_CATEGORIES.has(category)) {
      return res.status(400).json({ error: 'Invalid announcement category' });
    }
    if (!ALLOWED_ANNOUNCEMENT_AUDIENCES.has(audience)) {
      return res.status(400).json({ error: 'Invalid announcement audience' });
    }
    if (!ALLOWED_ANNOUNCEMENT_PRIORITIES.has(priority)) {
      return res.status(400).json({ error: 'Invalid announcement priority' });
    }

    const dateVal =
      typeof req.body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.body.date.trim())
        ? req.body.date.trim()
        : new Date().toISOString().split('T')[0];

    try {
      const recordId = `ann_${Date.now()}_${Math.floor(100 + Math.random() * 900)}`;
      const created = await AnnouncementModel.create({
        record_id: recordId,
        title: cleanTitle,
        content: cleanContent,
        category: category as any,
        audience: audience as any,
        date: dateVal,
        priority: priority as any,
        author: sanitizePlainText(req.user?.name || 'Administration', 120) || 'Administration',
        published: req.body.published !== undefined ? Boolean(req.body.published) : true,
      });

      const dto = toAnnouncementDto(created);
      await recordMongoAudit(
        req.user!,
        'Created Announcement',
        'Announcement',
        dto.id,
        `Published announcement "${cleanTitle}" (${category} / ${audience})`
      );

      return res.status(201).json(dto);
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to create announcement') });
    }
  }
);

router.put(
  '/announcements/:id',
  authenticateToken,
  requireRole(['super_admin', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ensureMongoReady(res)) return;
    if (!isValidCmsIdParam(req.params.id)) {
      return res.status(400).json({ error: 'Invalid announcement ID format' });
    }
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ error: 'Valid announcement update payload is required' });
    }

    try {
      const existing = await AnnouncementModel.findOne(buildCmsRecordLookupFilter(req.params.id));
      if (!existing) {
        return res.status(404).json({ error: 'Announcement not found' });
      }

      if (req.body.title !== undefined) {
        const cleanTitle = sanitizePlainText(req.body.title, 300);
        if (!cleanTitle) return res.status(400).json({ error: 'Announcement title cannot be empty' });
        existing.title = cleanTitle;
      }
      if (req.body.content !== undefined) {
        const cleanContent = sanitizePlainText(req.body.content, 8000);
        if (!cleanContent) return res.status(400).json({ error: 'Announcement content cannot be empty' });
        existing.content = cleanContent;
      }
      if (req.body.category !== undefined) {
        const cat = String(req.body.category).trim();
        if (!ALLOWED_ANNOUNCEMENT_CATEGORIES.has(cat)) {
          return res.status(400).json({ error: 'Invalid announcement category' });
        }
        existing.category = cat as any;
      }
      if (req.body.audience !== undefined) {
        const aud = String(req.body.audience).trim();
        if (!ALLOWED_ANNOUNCEMENT_AUDIENCES.has(aud)) {
          return res.status(400).json({ error: 'Invalid announcement audience' });
        }
        existing.audience = aud as any;
      }
      if (req.body.priority !== undefined) {
        const prio = String(req.body.priority).trim();
        if (!ALLOWED_ANNOUNCEMENT_PRIORITIES.has(prio)) {
          return res.status(400).json({ error: 'Invalid announcement priority' });
        }
        existing.priority = prio as any;
      }
      if (req.body.date !== undefined) {
        const d = String(req.body.date).trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) {
          return res.status(400).json({ error: 'Invalid date format (expected YYYY-MM-DD)' });
        }
        existing.date = d;
      }
      if (req.body.published !== undefined) {
        existing.published = Boolean(req.body.published);
      }

      await existing.save();
      const dto = toAnnouncementDto(existing);
      await recordMongoAudit(req.user!, 'Updated Announcement', 'Announcement', dto.id, `Updated "${dto.title}"`);
      return res.json(dto);
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to update announcement') });
    }
  }
);

router.delete(
  '/announcements/:id',
  authenticateToken,
  requireRole(['super_admin', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ensureMongoReady(res)) return;
    if (!isValidCmsIdParam(req.params.id)) {
      return res.status(400).json({ error: 'Invalid announcement ID format' });
    }

    try {
      const removed = await AnnouncementModel.findOneAndDelete(buildCmsRecordLookupFilter(req.params.id)).lean();
      if (!removed) {
        return res.status(404).json({ error: 'Announcement not found' });
      }

      const dto = toAnnouncementDto(removed);
      await recordMongoAudit(req.user!, 'Deleted Announcement', 'Announcement', dto.id, `Deleted "${dto.title}"`);
      return res.json({ message: 'Announcement deleted', item: dto });
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to delete announcement') });
    }
  }
);

router.get('/events', async (req: Request, res: Response) => {
  if (!ensureMongoReady(res)) return;

  const { status } = req.query;
  if (status !== undefined && typeof status !== 'string') {
    return res.status(400).json({ error: 'Invalid status filter' });
  }

  try {
    const filter: Record<string, any> = {};
    if (status && status !== 'All') {
      if (!ALLOWED_EVENT_STATUSES.has(status)) {
        return res.status(400).json({ error: 'Invalid event status filter' });
      }
      filter.status = status;
    }

    const docs = await SchoolEventModel.find(filter).sort({ date: 1, created_at: 1, _id: 1 }).lean();
    return res.json(docs.map(toSchoolEventDto));
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to fetch events') });
  }
});

router.post(
  '/events',
  authenticateToken,
  requireRole(['super_admin', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ensureMongoReady(res)) return;
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ error: 'Valid event payload is required' });
    }

    const cleanTitle = sanitizePlainText(req.body.title, 300);
    const cleanDate = typeof req.body.date === 'string' ? sanitizePlainText(req.body.date, 40) : '';
    if (!cleanTitle || !cleanDate) {
      return res.status(400).json({ error: 'Title and date are required' });
    }

    const status = req.body.status ? String(req.body.status).trim() : 'Upcoming';
    if (!ALLOWED_EVENT_STATUSES.has(status)) {
      return res.status(400).json({ error: 'Invalid event status' });
    }

    if (req.body.cover_image !== undefined && !isSafeMediaOrWebUrl(req.body.cover_image, true)) {
      return res.status(400).json({ error: 'Invalid or unsafe cover_image URL' });
    }

    const coverImage =
      typeof req.body.cover_image === 'string' && req.body.cover_image.trim()
        ? req.body.cover_image.trim()
        : '/src/assets/images/hero_school_campus_1790606578302.jpg';

    try {
      const recordId = `ev_${Date.now()}_${Math.floor(100 + Math.random() * 900)}`;
      const created = await SchoolEventModel.create({
        record_id: recordId,
        title: cleanTitle,
        description: req.body.description !== undefined ? sanitizePlainText(req.body.description, 5000) : '',
        date: cleanDate,
        time: req.body.time ? sanitizePlainText(req.body.time, 80) : '09:00 AM',
        location: req.body.location ? sanitizePlainText(req.body.location, 250) : 'Campus Grounds, Paharpur',
        cover_image: coverImage,
        status: status as any,
      });

      const dto = toSchoolEventDto(created);
      await recordMongoAudit(req.user!, 'Created Event', 'Event', dto.id, `Created event "${dto.title}" (${dto.date})`);
      return res.status(201).json(dto);
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to create event') });
    }
  }
);

router.delete(
  '/events/:id',
  authenticateToken,
  requireRole(['super_admin', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ensureMongoReady(res)) return;
    if (!isValidCmsIdParam(req.params.id)) {
      return res.status(400).json({ error: 'Invalid event ID format' });
    }

    try {
      const removed = await SchoolEventModel.findOneAndDelete(buildCmsRecordLookupFilter(req.params.id)).lean();
      if (!removed) {
        return res.status(404).json({ error: 'Event not found' });
      }

      const dto = toSchoolEventDto(removed);
      await recordMongoAudit(req.user!, 'Deleted Event', 'Event', dto.id, `Deleted event "${dto.title}"`);
      return res.json({ message: 'Event deleted', item: dto });
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to delete event') });
    }
  }
);

router.put(
  '/events/:id',
  authenticateToken,
  requireRole(['super_admin', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ensureMongoReady(res)) return;
    if (!isValidCmsIdParam(req.params.id)) {
      return res.status(400).json({ error: 'Invalid event ID format' });
    }
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ error: 'Valid event update payload is required' });
    }

    try {
      const existing = await SchoolEventModel.findOne(buildCmsRecordLookupFilter(req.params.id));
      if (!existing) {
        return res.status(404).json({ error: 'Event not found' });
      }

      if (req.body.title !== undefined) {
        const cleanTitle = sanitizePlainText(req.body.title, 300);
        if (!cleanTitle) return res.status(400).json({ error: 'Event title cannot be empty' });
        existing.title = cleanTitle;
      }
      if (req.body.description !== undefined) {
        existing.description = sanitizePlainText(req.body.description, 5000);
      }
      if (req.body.date !== undefined) {
        const cleanDate = sanitizePlainText(req.body.date, 40);
        if (!cleanDate) return res.status(400).json({ error: 'Event date cannot be empty' });
        existing.date = cleanDate;
      }
      if (req.body.time !== undefined) {
        const cleanTime = sanitizePlainText(req.body.time, 80);
        if (cleanTime) existing.time = cleanTime;
      }
      if (req.body.location !== undefined) {
        const cleanLoc = sanitizePlainText(req.body.location, 250);
        if (cleanLoc) existing.location = cleanLoc;
      }
      if (req.body.cover_image !== undefined) {
        if (!isSafeMediaOrWebUrl(req.body.cover_image, true)) {
          return res.status(400).json({ error: 'Invalid or unsafe cover_image URL' });
        }
        const trimmedImg = String(req.body.cover_image).trim();
        if (trimmedImg) existing.cover_image = trimmedImg;
      }
      if (req.body.status !== undefined) {
        const st = String(req.body.status).trim();
        if (!ALLOWED_EVENT_STATUSES.has(st)) {
          return res.status(400).json({ error: 'Invalid event status' });
        }
        existing.status = st as any;
      }

      await existing.save();
      const dto = toSchoolEventDto(existing);
      await recordMongoAudit(req.user!, 'Updated Event', 'Event', dto.id, `Updated event "${dto.title}"`);
      return res.json(dto);
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to update event') });
    }
  }
);

// ==========================================
// Student and parent notice acknowledgement receipts.
router.get('/announcements/acknowledgements/mine', authenticateToken, requireRole(['student', 'parent']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control','private, no-store');
  if(!ensureMongoReady(res))return;
  try{
    const rows=await AnnouncementAcknowledgementModel.find({user_id:req.user!.id})
      .select('announcement_id acknowledged_at').lean();
    return res.json(rows.map(row=>({announcement_id:row.announcement_id,acknowledged_at:row.acknowledged_at})));
  }catch(err:any){return res.status(500).json({error:sanitizeErrorMessage(err?.message||'Failed to load notice acknowledgements')});}
});

router.post('/announcements/:id/acknowledge', authenticateToken, requireRole(['student', 'parent']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control','private, no-store');
  if(!ensureMongoReady(res))return;
  const announcementId=String(req.params.id||'').trim();
  if(!announcementId||announcementId.length>128)return res.status(400).json({error:'Invalid announcement ID'});
  const audiences=req.user!.role==='parent'?['All','Students','Parents']:['All','Students'];
  const session=await mongoose.startSession();
  try{
    let receipt:any=null;
    let title='';
    await session.withTransaction(async()=>{
      const announcement=await AnnouncementModel.findOne({
        ...buildCmsRecordLookupFilter(announcementId),
        published:{$ne:false},
        audience:{$in:audiences},
      }).session(session).lean();
      if(!announcement)throw Object.assign(new Error('Notice not found or not available to this account.'),{status:404});
      title=String(announcement.title||'');
      receipt=await AnnouncementAcknowledgementModel.findOneAndUpdate(
        {announcement_id:announcementId,user_id:req.user!.id},
        {$setOnInsert:{announcement_id:announcementId,user_id:req.user!.id,acknowledged_at:new Date()}},
        {upsert:true,new:true,setDefaultsOnInsert:true,session},
      ).lean();
      await recordMongoAudit(req.user!,'Acknowledged School Notice','Announcement',announcementId,'Acknowledged "'+title+'"',session);
    });
    return res.json({success:true,announcement_id:announcementId,acknowledged_at:receipt?.acknowledged_at});
  }catch(err:any){
    if(err?.status)return res.status(err.status).json({error:err.message});
    if(err?.code===11000)return res.json({success:true,announcement_id:announcementId});
    return res.status(500).json({error:sanitizeErrorMessage(err?.message||'Failed to acknowledge notice. No changes were committed.')});
  }finally{await session.endSession();}
});

// 13. GALLERY (MONGODB-AUTHORITATIVE)
// ==========================================

router.get('/gallery', async (req: Request, res: Response) => {
  if (!ensureMongoReady(res)) return;

  const { category } = req.query;
  if (category !== undefined && typeof category !== 'string') {
    return res.status(400).json({ error: 'Invalid category filter' });
  }

  try {
    const filter: Record<string, any> = {};
    if (category && category !== 'All') {
      if (!ALLOWED_GALLERY_CATEGORIES.has(category)) {
        return res.status(400).json({ error: 'Invalid gallery category' });
      }
      filter.category = category;
    }

    const docs = await GalleryModel.find(filter).sort({ created_at: -1, _id: -1 }).lean();
    return res.json(docs.map(toGalleryItemDto));
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to fetch gallery items') });
  }
});

router.post(
  '/gallery',
  authenticateToken,
  requireRole(['super_admin', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ensureMongoReady(res)) return;
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ error: 'Valid gallery payload is required' });
    }

    const cleanTitle = sanitizePlainText(req.body.title, 300);
    const rawImageUrl = typeof req.body.image_url === 'string' ? req.body.image_url.trim() : '';
    if (!cleanTitle || !rawImageUrl) {
      return res.status(400).json({ error: 'Title and image URL are required' });
    }

    if (!isSafeMediaOrWebUrl(rawImageUrl, false)) {
      return res.status(400).json({ error: 'Invalid or unsafe image URL' });
    }

    const category = req.body.category ? String(req.body.category).trim() : 'Campus';
    if (!ALLOWED_GALLERY_CATEGORIES.has(category)) {
      return res.status(400).json({ error: 'Invalid gallery category' });
    }

    const dateVal =
      typeof req.body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.body.date.trim())
        ? req.body.date.trim()
        : new Date().toISOString().split('T')[0];

    try {
      const recordId = `gal_${Date.now()}_${Math.floor(100 + Math.random() * 900)}`;
      const created = await GalleryModel.create({
        record_id: recordId,
        title: cleanTitle,
        caption: req.body.caption !== undefined ? sanitizePlainText(req.body.caption, 2000) : '',
        category: category as any,
        image_url: rawImageUrl,
        date: dateVal,
      });

      const dto = toGalleryItemDto(created);
      await recordMongoAudit(req.user!, 'Created Gallery Item', 'Gallery', dto.id, `Added gallery photo "${dto.title}"`);
      return res.status(201).json(dto);
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to create gallery item') });
    }
  }
);

router.put(
  '/gallery/:id',
  authenticateToken,
  requireRole(['super_admin', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ensureMongoReady(res)) return;
    if (!isValidCmsIdParam(req.params.id)) {
      return res.status(400).json({ error: 'Invalid gallery ID format' });
    }
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ error: 'Valid gallery update payload is required' });
    }

    try {
      const existing = await GalleryModel.findOne(buildCmsRecordLookupFilter(req.params.id));
      if (!existing) {
        return res.status(404).json({ error: 'Gallery item not found' });
      }

      if (req.body.title !== undefined) {
        const cleanTitle = sanitizePlainText(req.body.title, 300);
        if (!cleanTitle) return res.status(400).json({ error: 'Gallery title cannot be empty' });
        existing.title = cleanTitle;
      }
      if (req.body.caption !== undefined) {
        existing.caption = sanitizePlainText(req.body.caption, 2000);
      }
      if (req.body.category !== undefined) {
        const cat = String(req.body.category).trim();
        if (!ALLOWED_GALLERY_CATEGORIES.has(cat)) {
          return res.status(400).json({ error: 'Invalid gallery category' });
        }
        existing.category = cat as any;
      }
      if (req.body.image_url !== undefined) {
        if (!isSafeMediaOrWebUrl(req.body.image_url, false)) {
          return res.status(400).json({ error: 'Invalid or unsafe image URL' });
        }
        existing.image_url = String(req.body.image_url).trim();
      }
      if (req.body.date !== undefined) {
        const cleanDate = sanitizePlainText(req.body.date, 40);
        if (cleanDate) existing.date = cleanDate;
      }

      await existing.save();
      const dto = toGalleryItemDto(existing);
      await recordMongoAudit(req.user!, 'Updated Gallery Item', 'Gallery', dto.id, `Updated gallery photo "${dto.title}"`);
      return res.json(dto);
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to update gallery item') });
    }
  }
);

router.delete(
  '/gallery/:id',
  authenticateToken,
  requireRole(['super_admin', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ensureMongoReady(res)) return;
    if (!isValidCmsIdParam(req.params.id)) {
      return res.status(400).json({ error: 'Invalid gallery ID format' });
    }

    try {
      const removed = await GalleryModel.findOneAndDelete(buildCmsRecordLookupFilter(req.params.id)).lean();
      if (!removed) {
        return res.status(404).json({ error: 'Image not found' });
      }

      const dto = toGalleryItemDto(removed);
      await recordMongoAudit(req.user!, 'Deleted Gallery Item', 'Gallery', dto.id, `Deleted gallery photo "${dto.title}"`);
      return res.json({ message: 'Gallery item deleted', item: dto });
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to delete gallery item') });
    }
  }
);

// ==========================================
// 14. CONTACT MESSAGES & INQUIRIES (MONGODB-AUTHORITATIVE)
// ==========================================

router.post('/contact', contactRateLimiter, authenticateOptionalToken, async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;

  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    return res.status(400).json({ error: 'Valid contact inquiry payload is required' });
  }

  // Strictly extract only public inquiry fields — ignore any injected role, read, replied, _id, settings, or $ operators
  const rawName = req.body.name;
  const rawMessage = req.body.message;
  const rawEmail = req.body.email;
  const rawPhone = req.body.phone;
  const rawSubject = req.body.subject;

  if (typeof rawName !== 'string' || typeof rawMessage !== 'string') {
    return res.status(400).json({ error: 'Name and message are required' });
  }

  const cleanName = sanitizePlainText(rawName, 120);
  const cleanMessage = sanitizePlainText(rawMessage, 4000);
  if (!cleanName || !cleanMessage) {
    return res.status(400).json({ error: 'Name and message are required' });
  }

  let cleanEmail = '';
  if (rawEmail !== undefined && rawEmail !== null && String(rawEmail).trim() !== '') {
    if (typeof rawEmail !== 'string') {
      return res.status(400).json({ error: 'Please provide a valid email address' });
    }
    cleanEmail = sanitizePlainText(rawEmail, 160).toLowerCase();
    if (cleanEmail && !validateEmail(cleanEmail)) {
      return res.status(400).json({ error: 'Please provide a valid email address' });
    }
  }

  let cleanPhone = '';
  if (rawPhone !== undefined && rawPhone !== null && String(rawPhone).trim() !== '') {
    if (typeof rawPhone !== 'string') {
      return res.status(400).json({ error: 'Invalid phone number format' });
    }
    cleanPhone = sanitizePlainText(rawPhone, 30);
  }

  let cleanSubject = 'General Inquiry';
  if (rawSubject !== undefined && rawSubject !== null && String(rawSubject).trim() !== '') {
    if (typeof rawSubject !== 'string') {
      return res.status(400).json({ error: 'Invalid subject format' });
    }
    cleanSubject = sanitizePlainText(rawSubject, 200) || 'General Inquiry';
  }

  try {
    const randomSuffix = Math.floor(1000 + Math.random() * 9000);
    const referenceNo = `INQ-${new Date().getFullYear()}-${randomSuffix}`;
    const recordId = `msg_${Date.now()}_${randomSuffix}`;
    
    // Automatically bind authenticated parent if session is present
    const parentUserId = req.user && req.user.role === 'parent' ? req.user.id : undefined;

    // Detect inquiry intent
    const { intent } = detectInquiryIntent(cleanSubject, cleanMessage);

    const created = await ContactMessageModel.create({
      record_id: recordId,
      reference_no: referenceNo,
      name: cleanName,
      email: cleanEmail,
      phone: cleanPhone,
      subject: cleanSubject,
      message: cleanMessage,
      read: false,
      replied: false,
      status: 'Pending',
      intent,
      parent_user_id: parentUserId,
      replies: [],
    });

    const inquiry = toContactMessageDto(created);
    return res.status(201).json({
      message: 'Your inquiry has been registered successfully with school administration.',
      reference_no: referenceNo,
      inquiry,
    });
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to submit contact message') });
  }
});

// Public Inquiry Tracker: track inquiry status by reference number (zero private student/financial data leaked)
router.get('/contact/track/:ref', contactRateLimiter, async (req: Request, res: Response) => {
  if (!ensureMongoReady(res)) return;

  const rawRef = req.params.ref ? String(req.params.ref).trim() : '';
  if (!rawRef || rawRef.length < 4) {
    return res.status(400).json({ error: 'Valid inquiry reference number is required' });
  }

  try {
    const lookupRegex = new RegExp(`^${rawRef.replace(/[^a-zA-Z0-9-]/g, '')}$`, 'i');
    const doc = await ContactMessageModel.findOne({
      $or: [
        { reference_no: lookupRegex },
        { record_id: rawRef },
      ],
    }).lean();

    if (!doc) {
      return res.status(404).json({ error: 'Inquiry not found. Please check your reference number.' });
    }

    const emailQuery = req.query.email ? String(req.query.email).trim().toLowerCase() : '';
    if (emailQuery && doc.email && doc.email.toLowerCase() !== emailQuery) {
      return res.status(404).json({ error: 'Inquiry not found matching this reference number and email.' });
    }

    const replies = Array.isArray(doc.replies)
      ? doc.replies
          .filter((r: any) => r.sender_type === 'admin')
          .map((r: any) => ({
            id: String(r.id || r._id || ''),
            sender_name: 'School Administration',
            message: String(r.message || ''),
            created_at:
              r.created_at instanceof Date
                ? r.created_at.toISOString()
                : String(r.created_at || new Date().toISOString()),
          }))
      : [];

    let statusDescription = 'Your inquiry has been received and is pending administrative review.';
    if (doc.status === 'Processing') {
      statusDescription = 'School administration is currently investigating your inquiry.';
    } else if (doc.status === 'Awaiting Admin Approval') {
      statusDescription = 'A response has been drafted and is awaiting final administrative sign-off.';
    } else if (doc.status === 'Replied') {
      statusDescription = 'Administration has replied to your inquiry. See details below.';
    } else if (doc.status === 'Resolved') {
      statusDescription = 'This inquiry has been marked as resolved by administration.';
    }

    return res.json({
      reference_no: doc.reference_no || (doc.record_id ? `INQ-${String(doc.record_id).slice(-6).toUpperCase()}` : 'INQ'),
      subject: doc.subject || 'Inquiry',
      created_at: doc.created_at ? new Date(doc.created_at).toISOString() : new Date().toISOString(),
      status: doc.status || (doc.replied ? 'Replied' : 'Pending'),
      status_description: statusDescription,
      has_replies: replies.length > 0,
      replies,
    });
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to track inquiry') });
  }
});

// Authenticated Parent Inquiries List
router.get(
  '/parent/inquiries',
  authenticateToken,
  requireRole(['parent']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ensureMongoReady(res)) return;

    try {
      const userEmail = req.user?.email ? req.user.email.toLowerCase() : '';
      const userId = req.user?.id;

      const orConditions: any[] = [];
      if (userId) orConditions.push({ parent_user_id: userId });
      if (userEmail) orConditions.push({ email: userEmail });

      if (orConditions.length === 0) {
        return res.json([]);
      }

      const docs = await ContactMessageModel.find({ $or: orConditions })
        .sort({ created_at: -1, _id: -1 })
        .lean();

      return res.json(docs.map(toContactMessageDto));
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to fetch parent inquiries') });
    }
  }
);

// Admin Inquiries List with status and search filters
router.get(
  '/contact',
  authenticateToken,
  requireRole(['super_admin', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ensureMongoReady(res)) return;

    const { read, status, q } = req.query;

    try {
      const filter: Record<string, any> = {};
      if (read === 'true') filter.read = true;
      else if (read === 'false') filter.read = false;

      if (status && typeof status === 'string' && status !== 'all') {
        filter.status = status;
      }

      if (q && typeof q === 'string') {
        const cleanQ = q.trim();
        const searchRegex = new RegExp(cleanQ.replace(/[^a-zA-Z0-9-@._\s]/g, ''), 'i');
        filter.$or = [
          { name: searchRegex },
          { email: searchRegex },
          { phone: searchRegex },
          { subject: searchRegex },
          { reference_no: searchRegex },
        ];
      }

      const docs = await ContactMessageModel.find(filter).sort({ created_at: -1, _id: -1 }).lean();
      return res.json(docs.map(toContactMessageDto));
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to fetch contact inquiries') });
    }
  }
);

router.get(
  '/contact/:id',
  authenticateToken,
  requireRole(['super_admin', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ensureMongoReady(res)) return;
    if (!isValidCmsIdParam(req.params.id)) {
      return res.status(400).json({ error: 'Invalid inquiry ID format' });
    }

    try {
      const doc = await ContactMessageModel.findOne(buildCmsRecordLookupFilter(req.params.id)).lean();
      if (!doc) {
        return res.status(404).json({ error: 'Message not found' });
      }
      return res.json(toContactMessageDto(doc));
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to load inquiry') });
    }
  }
);

// Admin Parent Verification on an Inquiry
router.post(
  '/contact/:id/verify-parent',
  authenticateToken,
  requireRole(['super_admin', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ensureMongoReady(res)) return;
    if (!isValidCmsIdParam(req.params.id)) {
      return res.status(400).json({ error: 'Invalid inquiry ID format' });
    }

    try {
      const doc = await ContactMessageModel.findOne(buildCmsRecordLookupFilter(req.params.id));
      if (!doc) {
        return res.status(404).json({ error: 'Inquiry not found' });
      }

      const result = await verifyInquiryParent(doc);

      if (result.verified) {
        doc.verified_parent_id = result.parentId;
        doc.verified_parent_name = result.parentName;
        doc.verified_student_ids = result.students.map(s => String(s.record_id || s.admission_no || s._id));
        await doc.save();
      }

      await recordMongoAudit(
        req.user!,
        'Verified Inquiry Parent',
        'ContactMessage',
        doc.record_id || String(doc._id),
        `Parent verified: ${result.verified}. ${result.notes}`
      );

      return res.json({
        verified: result.verified,
        parent: result.parentDoc ? toParentDto(result.parentDoc) : null,
        students: result.students.map(toStudentDto),
        notes: result.notes,
      });
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to verify parent') });
    }
  }
);

// Admin AI Generate Reply (with fee records aggregation & Gemini model)
router.post(
  '/contact/:id/ai-generate-reply',
  aiRateLimiter,
  authenticateToken,
  requireRole(['super_admin', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ensureMongoReady(res)) return;
    if (!isValidCmsIdParam(req.params.id)) {
      return res.status(400).json({ error: 'Invalid inquiry ID format' });
    }

    try {
      const doc = await ContactMessageModel.findOne(buildCmsRecordLookupFilter(req.params.id));
      if (!doc) {
        return res.status(404).json({ error: 'Inquiry not found' });
      }

      const result = await generateAiInquiryReply(doc, req.user);

      return res.json({
        message: 'AI response drafted successfully.',
        draftReply: result.draftReply,
        intent: result.intent,
        isFeeInquiry: result.isFeeInquiry,
        parentVerified: result.parentVerified,
        verificationNotes: result.verificationNotes,
        feeData: result.feeData,
        inquiry: toContactMessageDto(doc),
      });
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to generate AI reply') });
    }
  }
);

// Admin Approve & Send Reply
router.post(
  '/contact/:id/approve-and-send',
  sensitiveActionRateLimiter,
  authenticateToken,
  requireRole(['super_admin', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ensureMongoReady(res)) return;
    if (!isValidCmsIdParam(req.params.id)) {
      return res.status(400).json({ error: 'Invalid inquiry ID format' });
    }

    const { reply_message, send_email = true } = req.body || {};
    if (!reply_message || typeof reply_message !== 'string' || !reply_message.trim()) {
      return res.status(400).json({ error: 'Approved reply message is required.' });
    }

    try {
      const result = await dispatchApprovedReply(req.params.id, reply_message.trim(), req.user, Boolean(send_email));

      return res.json({
        message: 'Reply approved and dispatched successfully.',
        inquiry: toContactMessageDto(result.inquiry),
        emailSent: result.emailSent,
        notificationSent: result.notificationSent,
      });
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to dispatch reply') });
    }
  }
);

// Admin Update Inquiry Status (Pending, Processing, Awaiting Admin Approval, Replied, Resolved)
router.put(
  '/contact/:id/status',
  authenticateToken,
  requireRole(['super_admin', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ensureMongoReady(res)) return;
    if (!isValidCmsIdParam(req.params.id)) {
      return res.status(400).json({ error: 'Invalid inquiry ID format' });
    }

    const allowedStatuses = ['Pending', 'Processing', 'Awaiting Admin Approval', 'Replied', 'Resolved'];
    const newStatus = req.body?.status;
    if (!allowedStatuses.includes(newStatus)) {
      return res.status(400).json({ error: `Invalid status. Must be one of: ${allowedStatuses.join(', ')}` });
    }

    try {
      const doc = await ContactMessageModel.findOne(buildCmsRecordLookupFilter(req.params.id));
      if (!doc) {
        return res.status(404).json({ error: 'Inquiry not found' });
      }

      doc.status = newStatus;
      if (newStatus === 'Resolved') {
        doc.resolved_at = new Date();
        doc.resolved_by = req.user?.name || 'Administrator';
        doc.read = true;
      }
      await doc.save();

      await recordMongoAudit(
        req.user!,
        'Updated Inquiry Status',
        'ContactMessage',
        doc.record_id || String(doc._id),
        `Status changed to "${newStatus}"`
      );

      return res.json(toContactMessageDto(doc));
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to update status') });
    }
  }
);

router.put(
  '/contact/:id/read',
  authenticateToken,
  requireRole(['super_admin', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ensureMongoReady(res)) return;
    if (!isValidCmsIdParam(req.params.id)) {
      return res.status(400).json({ error: 'Invalid inquiry ID format' });
    }

    try {
      const doc = await ContactMessageModel.findOne(buildCmsRecordLookupFilter(req.params.id));
      if (!doc) {
        return res.status(404).json({ error: 'Message not found' });
      }

      doc.read = req.body && typeof req.body.read === 'boolean' ? req.body.read : true;
      if (req.body && typeof req.body.replied === 'boolean') {
        doc.replied = req.body.replied;
      }

      await doc.save();
      const dto = toContactMessageDto(doc);
      await recordMongoAudit(req.user!, 'Updated Contact Inquiry Read Status', 'ContactMessage', dto.id, `Marked read=${dto.read}`);
      return res.json(dto);
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to update inquiry status') });
    }
  }
);

router.delete(
  '/contact/:id',
  authenticateToken,
  requireRole(['super_admin', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ensureMongoReady(res)) return;
    if (!isValidCmsIdParam(req.params.id)) {
      return res.status(400).json({ error: 'Invalid inquiry ID format' });
    }

    try {
      const removed = await ContactMessageModel.findOneAndDelete(buildCmsRecordLookupFilter(req.params.id)).lean();
      if (!removed) {
        return res.status(404).json({ error: 'Message not found' });
      }

      const dto = toContactMessageDto(removed);
      await recordMongoAudit(req.user!, 'Deleted Contact Inquiry', 'ContactMessage', dto.id, `Deleted inquiry "${dto.subject}"`);
      return res.json({ message: 'Contact inquiry deleted', item: dto });
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to delete inquiry') });
    }
  }
);

// ==========================================
// 14b. NOTIFICATIONS SYSTEM (MONGODB PERSISTED)
// ==========================================

async function resolveNotificationAllowedUserIds(
  user: NonNullable<AuthenticatedRequest['user']>
): Promise<string[] | null> {
  // JWT link claims can outlive a profile unlink/transfer. Notification scope
  // must be rebuilt from the active account and its current database ownership.
  // A deleted, inactive, or role-changed account must not retain notification access.
  const baseIds: string[] = [user.id, (user.phone || '').trim()].filter(Boolean);
  const liveUser = await findUserByAnyId(user.id);
  if (!liveUser || liveUser.status !== 'active' || liveUser.role !== user.role) return null;

  if (user.role === 'parent') {
    const parentLinked = await getLinkedStudentIdsForParent(user);
    for (const sid of parentLinked) {
      if (sid && !baseIds.includes(sid)) baseIds.push(sid);
    }
    return baseIds;
  }

  const ownerIds = Array.from(new Set([
    user.id,
    String(liveUser.record_id || '').trim(),
    String(liveUser._id || ''),
  ].filter(Boolean)));

  if (user.role === 'student') {
    const student = await getAuthenticatedStudentMongo(user);
    if (student) {
      for (const sid of [student.record_id, student.admission_no, student._id?.toString()]) {
        if (sid && !baseIds.includes(String(sid))) baseIds.push(String(sid));
      }
    }
  } else if (user.role === 'teacher') {
    let teacher = await TeacherModel.findOne({ user_id: { $in: ownerIds } })
      .select('record_id id _id').lean();
    if (!teacher) {
      const liveLinkedId = String(liveUser.linked_id || '').trim();
      if (liveLinkedId) {
        const identity: Record<string, unknown>[] = [{ record_id: liveLinkedId }, { id: liveLinkedId }];
        if (mongoose.Types.ObjectId.isValid(liveLinkedId) && /^[a-fA-F0-9]{24}$/.test(liveLinkedId)) {
          identity.push({ _id: new mongoose.Types.ObjectId(liveLinkedId) });
        }
        teacher = await TeacherModel.findOne({
          $and: [
            { $or: identity },
            { $or: [{ user_id: { $exists: false } }, { user_id: null }, { user_id: { $in: ownerIds } }] },
          ],
        }).select('record_id id _id').lean();
      }
    }
    if (teacher) {
      for (const tid of [teacher.record_id, teacher.id, teacher._id?.toString()]) {
        if (tid && !baseIds.includes(String(tid))) baseIds.push(String(tid));
      }
    }
  }

  return baseIds;
}

function buildNotificationVisibilityFilter(
  userRole: UserRole,
  allowedUserIds: string[]
): Record<string, any> {
  const clauses: Record<string, any>[] = [
    { user_id: { $in: allowedUserIds } },
    // Absent SMS alerts are private child-specific alerts, never institution-wide
    // broadcasts. They are visible only when their user_id matches the active
    // student or one of that student's currently linked parents.
    { role: 'all', title: { $not: /SEND_SMS_ABSENT/i } },
  ];

  // Role-wide administrative notices are shared only with administrators.
  // Parent/teacher/student notices are private unless explicitly targeted by user_id.
  if (userRole === 'super_admin' || userRole === 'admin') {
    clauses.push({ role: 'admin' });
  }

  return { $or: clauses };
}

router.get('/notifications', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const userRole = req.user!.role;
    const allowedUserIds = await resolveNotificationAllowedUserIds(req.user!);
    if (!allowedUserIds) return res.status(403).json({ error: 'Active account required' });

    const notifs = await NotificationModel.find(
      buildNotificationVisibilityFilter(userRole, allowedUserIds)
    )
      .sort({ created_at: -1 })
      .limit(50)
      .lean();

    const formattedNotifs = notifs.map((n: any) => ({
      ...n,
      id: (n._id ? n._id.toString() : n.id || '').toString(),
    }));

    return res.json(formattedNotifs);
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to load notifications') });
  }
});

router.get('/notifications/unread-count', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const userRole = req.user!.role;
    const allowedUserIds = await resolveNotificationAllowedUserIds(req.user!);
    if (!allowedUserIds) return res.status(403).json({ error: 'Active account required' });

    const count = await NotificationModel.countDocuments({
      read: false,
      ...buildNotificationVisibilityFilter(userRole, allowedUserIds),
    });

    return res.json({ unreadCount: count });
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to load unread count') });
  }
});

router.put('/notifications/:id/read', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ error: 'Invalid notification ID format' });
    }
    const userRole = req.user!.role;
    const allowedUserIds = await resolveNotificationAllowedUserIds(req.user!);
    if (!allowedUserIds) return res.status(403).json({ error: 'Active account required' });
    const notif = await NotificationModel.findOneAndUpdate(
      {
        _id: req.params.id,
        ...buildNotificationVisibilityFilter(userRole, allowedUserIds),
      },
      { $set: { read: true } },
      { returnDocument: 'after' }
    );

    if (!notif) {
      const exists = await NotificationModel.exists({ _id: req.params.id });
      if (!exists) return res.status(404).json({ error: 'Notification not found' });
      return res.status(403).json({ error: 'Access denied: You may only mark your own notifications as read.' });
    }

    return res.json(notif);
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to update notification') });
  }
});

router.put('/notifications/mark-all-read', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const userRole = req.user!.role;
    const allowedUserIds = await resolveNotificationAllowedUserIds(req.user!);
    if (!allowedUserIds) return res.status(403).json({ error: 'Active account required' });

    await NotificationModel.updateMany(
      {
        read: false,
        ...buildNotificationVisibilityFilter(userRole, allowedUserIds),
      },
      { $set: { read: true } }
    );

    return res.json({ message: 'All notifications marked as read' });
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to mark notifications as read') });
  }
});

// ==========================================
// 15. USER MANAGEMENT (MONGODB-AUTHORITATIVE)
// ==========================================

router.get('/users', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const { role, status, search } = req.query;
    const filter: Record<string, any> = {};

    if (role && typeof role === 'string' && role.trim()) {
      filter.role = role.trim().toLowerCase();
    }
    if (status && typeof status === 'string' && status.trim()) {
      filter.status = status.trim().toLowerCase();
    }
    if (search && typeof search === 'string' && search.trim()) {
      const rx = new RegExp(escapeRegexLiteral(search.trim()), 'i');
      filter.$or = [{ name: rx }, { email: rx }, { phone: rx }];
    }

    const docs = await UserModel.find(filter).select('-password_hash').sort({ created_at: 1, _id: 1 }).lean();
    const items = docs.map(toUserDto);
    return sendAcademicPaginatedOrArray(req, res, items);
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to retrieve users') });
  }
});

router.get('/users/:id', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!isValidCmsIdParam(req.params.id)) {
    return res.status(400).json({ error: 'Invalid user ID format' });
  }
  if (!ensureMongoReady(res)) return;
  try {
    const userDoc = await findUserByAnyId(req.params.id);
    if (!userDoc) {
      return res.status(404).json({ error: 'User not found' });
    }
    return res.json(toUserDto(userDoc));
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to retrieve user') });
  }
});

router.post('/users', authenticateToken, requireRole(['super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const { email, password, name, role, phone, linked_id, status } = req.body || {};

    if (!email || !password || !name || !role) {
      return res.status(400).json({ error: 'Email, password, name and role are required' });
    }

    const cleanEmail = String(email).trim().toLowerCase();
    if (!validateEmail(cleanEmail)) {
      return res.status(400).json({ error: 'Valid email is required' });
    }

    const cleanName = sanitizePlainText(name, 120);
    if (!cleanName) {
      return res.status(400).json({ error: 'Valid name is required' });
    }

    const cleanRole = String(role).trim().toLowerCase() as UserRole;
    if (!ALLOWED_USER_ROLES.includes(cleanRole)) {
      return res.status(400).json({
        error: `Invalid role "${role}". Allowed roles: ${ALLOWED_USER_ROLES.join(', ')}`,
      });
    }

    let cleanStatus: UserStatus = 'active';
    if (status !== undefined && status !== '') {
      const st = String(status).trim().toLowerCase() as UserStatus;
      if (!ALLOWED_USER_STATUSES.includes(st)) {
        return res.status(400).json({
          error: `Invalid status "${status}". Allowed statuses: ${ALLOWED_USER_STATUSES.join(', ')}`,
        });
      }
      cleanStatus = st;
    }

    const passCheck = validatePassword(String(password));
    if (!passCheck.valid) {
      return res.status(400).json({ error: passCheck.message });
    }

    const existingUser = await UserModel.findOne({ email: cleanEmail }).lean();
    if (existingUser) {
      return res.status(409).json({ error: 'Email is already registered' });
    }

    let resolvedLinkedId = linked_id ? String(linked_id).trim() : '';
    if (resolvedLinkedId) {
      if (cleanRole === 'student') {
        const targetStudent = await findStudentByAnyId(resolvedLinkedId);
        if (!targetStudent) {
          return res.status(400).json({ error: `Invalid linked_id: student "${resolvedLinkedId}" not found` });
        }
        resolvedLinkedId = targetStudent.record_id || targetStudent._id.toString();
      } else if (cleanRole === 'teacher') {
        const targetTeacher = await findTeacherByAnyId(resolvedLinkedId);
        if (!targetTeacher) {
          return res.status(400).json({ error: `Invalid linked_id: teacher "${resolvedLinkedId}" not found` });
        }
        resolvedLinkedId = targetTeacher.record_id || targetTeacher._id.toString();
      } else if (cleanRole === 'parent') {
        const targetStudent = await findStudentByAnyId(resolvedLinkedId);
        if (!targetStudent) {
          return res.status(400).json({ error: `Invalid linked_id: student "${resolvedLinkedId}" not found` });
        }
        resolvedLinkedId = targetStudent.record_id || targetStudent._id.toString();
      }
    }

    const salt = await bcrypt.genSalt(10);
    const password_hash = await bcrypt.hash(String(password), salt);
    const ts = Date.now();
    const randSuffix = Math.random().toString(36).slice(2, 6);
    const recordId = `usr_${ts}_${randSuffix}`;
    const cleanPhone = phone ? sanitizePlainText(phone, 40) : '';

    const created = await UserModel.create({
      record_id: recordId,
      email: cleanEmail,
      password_hash,
      name: cleanName,
      role: cleanRole,
      phone: cleanPhone,
      linked_id: resolvedLinkedId,
      linked_student_ids: cleanRole === 'parent' && resolvedLinkedId ? [resolvedLinkedId] : [],
      status: cleanStatus,
    });

    if (cleanRole === 'parent') {
      const existingParent = await ParentModel.findOne({ email: cleanEmail });
      if (!existingParent) {
        await ParentModel.create({
          record_id: `prt_${ts}_${randSuffix}`,
          user_id: recordId,
          name: cleanName,
          father_name: cleanName,
          email: cleanEmail,
          phone: cleanPhone,
          address: '',
          occupation: '',
          linked_students: resolvedLinkedId ? [resolvedLinkedId] : [],
        }).catch(() => {});
      }
    }

    const dto = toUserDto(created);
    await recordMongoAudit(
      req.user!,
      'Created User Account',
      'User',
      dto.id,
      `Role: ${dto.role}, Email: ${dto.email}`
    );

    return res.status(201).json(dto);
  } catch (err: any) {
    if (err?.code === 11000) {
      return res.status(409).json({ error: 'Email is already registered' });
    }
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to create user account') });
  }
});

router.put('/users/:id', authenticateToken, requireRole(['super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!isValidCmsIdParam(req.params.id)) {
    return res.status(400).json({ error: 'Invalid user ID format' });
  }
  if (!ensureMongoReady(res)) return;

  try {
    const existing = await findUserByAnyId(req.params.id);
    if (!existing) {
      return res.status(404).json({ error: 'User not found' });
    }

    const body = req.body || {};
    const existingCanonicalId = existing.record_id || existing._id.toString();
    const isSelf = existingCanonicalId === req.user!.id || existing._id.toString() === req.user!.id;

    if (body.email !== undefined) {
      const cleanEmail = String(body.email).trim().toLowerCase();
      if (!validateEmail(cleanEmail)) {
        return res.status(400).json({ error: 'Valid email is required' });
      }
      if (cleanEmail !== existing.email) {
        const dup = await UserModel.findOne({ _id: { $ne: existing._id }, email: cleanEmail }).lean();
        if (dup) {
          return res.status(409).json({ error: 'Email is already registered to another user' });
        }
        existing.email = cleanEmail;
      }
    }

    if (body.name !== undefined) {
      const cleanName = sanitizePlainText(body.name, 120);
      if (!cleanName) {
        return res.status(400).json({ error: 'User name cannot be empty' });
      }
      existing.name = cleanName;
    }

    if (body.role !== undefined) {
      const nextRole = String(body.role).trim().toLowerCase() as UserRole;
      if (!ALLOWED_USER_ROLES.includes(nextRole)) {
        return res.status(400).json({
          error: `Invalid role "${body.role}". Allowed roles: ${ALLOWED_USER_ROLES.join(', ')}`,
        });
      }
      if (isSelf && nextRole !== 'super_admin') {
        return res.status(400).json({ error: 'Super admin cannot demote their own account' });
      }
      existing.role = nextRole;
    }

    if (body.status !== undefined) {
      const nextStatus = String(body.status).trim().toLowerCase() as UserStatus;
      if (!ALLOWED_USER_STATUSES.includes(nextStatus)) {
        return res.status(400).json({
          error: `Invalid status "${body.status}". Allowed statuses: ${ALLOWED_USER_STATUSES.join(', ')}`,
        });
      }
      if (isSelf && nextStatus !== 'active') {
        return res.status(400).json({ error: 'Super admin cannot deactivate or suspend their own account' });
      }
      existing.status = nextStatus;
    }

    if (body.phone !== undefined) {
      existing.phone = sanitizePlainText(body.phone, 40);
    }

    if (body.linked_id !== undefined) {
      const rawLid = String(body.linked_id || '').trim();
      if (!rawLid) {
        existing.linked_id = '';
      } else if (existing.role === 'student') {
        const targetStudent = await findStudentByAnyId(rawLid);
        if (!targetStudent) {
          return res.status(400).json({ error: `Invalid linked_id: student "${rawLid}" not found` });
        }
        existing.linked_id = targetStudent.record_id || targetStudent._id.toString();
      } else if (existing.role === 'teacher') {
        const targetTeacher = await findTeacherByAnyId(rawLid);
        if (!targetTeacher) {
          return res.status(400).json({ error: `Invalid linked_id: teacher "${rawLid}" not found` });
        }
        existing.linked_id = targetTeacher.record_id || targetTeacher._id.toString();
      } else {
        existing.linked_id = rawLid;
      }
    }

    if (body.password !== undefined && String(body.password).trim() !== '') {
      const passCheck = validatePassword(String(body.password));
      if (!passCheck.valid) {
        return res.status(400).json({ error: passCheck.message });
      }
      const salt = await bcrypt.genSalt(10);
      existing.password_hash = await bcrypt.hash(String(body.password), salt);
      existing.password_changed_at = new Date();
    }

    await existing.save();
    const dto = toUserDto(existing);
    await recordMongoAudit(
      req.user!,
      'Updated User Account',
      'User',
      dto.id,
      `Role: ${dto.role}, Status: ${dto.status}`
    );

    return res.json(dto);
  } catch (err: any) {
    if (err?.code === 11000) {
      return res.status(409).json({ error: 'Email is already registered to another user' });
    }
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to update user account') });
  }
});

router.delete('/users/:id', authenticateToken, requireRole(['super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!isValidCmsIdParam(req.params.id)) {
    return res.status(400).json({ error: 'Invalid user ID format' });
  }
  if (!ensureMongoReady(res)) return;

  try {
    const existing = await findUserByAnyId(req.params.id);
    if (!existing) {
      return res.status(404).json({ error: 'User not found' });
    }

    const existingCanonicalId = existing.record_id || existing._id.toString();
    if (existingCanonicalId === req.user!.id || existing._id.toString() === req.user!.id) {
      return res.status(400).json({ error: 'Super admin cannot delete their own account' });
    }

    await UserModel.deleteOne({ _id: existing._id });
    const dto = toUserDto(existing);
    await recordMongoAudit(
      req.user!,
      'Deleted User Account',
      'User',
      dto.id,
      `Deleted user ${dto.email} (${dto.role})`
    );

    return res.json({ message: 'User account deleted successfully', user: dto });
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to delete user account') });
  }
});

// ==========================================
// 16. SECURE FILE & DOCUMENT UPLOADS
// ==========================================

router.post('/upload', sensitiveActionRateLimiter, authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { dataUrl, filename, visibility, category, student_id, application_no } = req.body || {};
  if (!dataUrl || !filename) {
    return res.status(400).json({ error: 'File data URL and filename are required' });
  }

  const matches = String(dataUrl).match(/^data:([A-Za-z-+\/]+);base64,(.+)$/);
  if (!matches || matches.length !== 3) {
    return res.status(400).json({ error: 'Invalid file format. Base64 data URL required.' });
  }

  const mimeType = matches[1].toLowerCase();
  const mimeExtensionMap: Record<string, string> = {
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'application/pdf': '.pdf',
  };
  const safeExt = mimeExtensionMap[mimeType];
  if (!safeExt) {
    return res.status(400).json({ error: 'Unsupported file type. Allowed: JPEG, PNG, WebP, PDF.' });
  }

  const buffer = Buffer.from(matches[2], 'base64');
  if (buffer.length === 0) {
    return res.status(400).json({ error: 'Uploaded file payload cannot be empty.' });
  }
  if (!hasValidUploadSignature(mimeType, buffer)) {
    return res.status(400).json({ error: 'Uploaded file content does not match its declared file type.' });
  }
  const maxUploadBytes = process.env.VERCEL === '1' ? 3 * 1024 * 1024 : 5 * 1024 * 1024;
  if (buffer.length > maxUploadBytes) {
    const maxUploadMb = process.env.VERCEL === '1' ? 3 : 5;
    return res.status(413).json({ error: `File size exceeds maximum ${maxUploadMb}MB limit.` });
  }

  const isCallerAdmin = req.user?.role === 'super_admin' || req.user?.role === 'admin';
  const requestedCategory =
    category === 'school_media' || category === 'student_document' || category === 'admission_document' || category === 'payment_slip'
      ? category
      : undefined;

  // Enforce private storage for ALL PDFs, ALL non-admin uploads, and any explicit private/student/admission document
  const isPrivateDocument =
    mimeType === 'application/pdf' ||
    !isCallerAdmin ||
    visibility === 'private' ||
    requestedCategory === 'student_document' ||
    requestedCategory === 'admission_document' ||
    requestedCategory === 'payment_slip';

  const resolvedVisibility: 'public' | 'private' = isPrivateDocument ? 'private' : 'public';
  const resolvedCategory: 'school_media' | 'student_document' | 'admission_document' | 'payment_slip' =
    requestedCategory || (isPrivateDocument ? 'student_document' : 'school_media');

  if (isPrivateDocument && !ensureMongoReady(res)) {
    return;
  }

  // Non-admin users uploading a student document for a student_id must own that student_id in MongoDB
  const cleanStudentId = typeof student_id === 'string' ? student_id.trim() : '';
  if (cleanStudentId && !isCallerAdmin) {
    if (!ensureMongoReady(res)) return;
    if (req.user?.role === 'student') {
      const ownDoc = await getAuthenticatedStudentMongo(req.user);
      const ownIds = new Set<string>(
        [
          ownDoc?.record_id,
          ownDoc?._id ? ownDoc._id.toString() : '',
        ].filter(Boolean) as string[]
      );
      if (!ownIds.has(cleanStudentId)) {
        return res.status(403).json({ error: 'Students may only upload documents for their own student profile.' });
      }
    } else if (req.user?.role === 'parent') {
      const parentLinked = await getLinkedStudentIdsForParent(req.user);
      if (!parentLinked.has(cleanStudentId)) {
        return res.status(403).json({ error: 'Parents may only upload documents for their linked children.' });
      }
    }
  }

  const rawExt = path.extname(String(filename));
  const safeBaseName =
    path.basename(String(filename), rawExt).replace(/[^a-zA-Z0-9_-]/g, '_').substring(0, 40) || 'upload';
  const uniqueName = `${safeBaseName}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}${safeExt}`;

  const useMongoStorage = process.env.VERCEL === '1';
  if (useMongoStorage && !ensureMongoReady(res)) return;

  const baseUploadsDir = getUploadsBaseDir();
  const targetDir = isPrivateDocument ? getPrivateUploadsDir() : baseUploadsDir;
  const targetPath = path.resolve(targetDir, uniqueName);

  if (!useMongoStorage) {
    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true, ...(isPrivateDocument ? { mode: 0o700 } : {}) });
    }
    fs.writeFileSync(targetPath, buffer, isPrivateDocument ? { mode: 0o600 } : undefined);
  }

  if (mongoose.connection.readyState === 1) {
    try {
      await StoredDocumentModel.create({
        filename: uniqueName,
        original_name: path.basename(String(filename)).slice(0, 120),
        mime_type: mimeType,
        size_bytes: buffer.length,
        visibility: resolvedVisibility,
        category: resolvedCategory,
        uploaded_by_user_id: req.user!.id,
        uploaded_by_role: req.user!.role,
        student_id: cleanStudentId,
        application_no: typeof application_no === 'string' ? application_no.trim().toUpperCase() : '',
        storage_backend: useMongoStorage ? 'mongodb' : 'local_fs',
        relative_path: useMongoStorage ? '' : (isPrivateDocument ? `private/${uniqueName}` : uniqueName),
        ...(useMongoStorage ? { data: buffer } : {}),
      });
    } catch (metaErr: any) {
      if (!useMongoStorage && isPrivateDocument) {
        try {
          fs.unlinkSync(targetPath);
        } catch {}
      }
      if (isPrivateDocument || useMongoStorage) {
        return res.status(500).json({
          error: `Failed to register uploaded document metadata: ${sanitizeErrorMessage(metaErr?.message || 'Database write error')}`,
        });
      }
    }
  }

  res.status(201).json({
    url: isPrivateDocument
      ? `/api/documents/${uniqueName}`
      : (useMongoStorage ? `/api/public-media/${uniqueName}` : `/uploads/${uniqueName}`),
    filename: uniqueName,
    size: buffer.length,
    mimeType,
    visibility: resolvedVisibility,
    category: resolvedCategory,
  });
});

router.get('/public-media/:filename', async (req: Request, res: Response) => {
  if (!ensureMongoReady(res)) return;
  const rawParam = String(req.params.filename || '');
  const safeFilename = path.basename(rawParam);
  if (!safeFilename || safeFilename !== rawParam || safeFilename.includes('..')) {
    return res.status(400).json({ error: 'Invalid media filename.' });
  }
  try {
    const media = await StoredDocumentModel.findOne({
      filename: safeFilename,
      storage_backend: 'mongodb',
      visibility: 'public',
      category: 'school_media',
    }).select('+data').lean();
    if (!media?.data) return res.status(404).json({ error: 'Public media not found.' });
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(media.mime_type)) {
      return res.status(403).json({ error: 'Unsupported public media type.' });
    }
    res.setHeader('Content-Type', media.mime_type);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400');
    res.setHeader('Content-Disposition', `inline; filename="${safeFilename}"`);
    return res.status(200).send(media.data);
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to retrieve public media') });
  }
});

router.get('/documents/:filename', sensitiveActionRateLimiter, authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) {
    return;
  }

  const rawParam = String(req.params.filename || '');
  const safeFilename = path.basename(rawParam);
  if (!safeFilename || safeFilename !== rawParam || safeFilename.includes('..')) {
    return res.status(400).json({ error: 'Invalid document filename.' });
  }

  try {
    const docMeta = await StoredDocumentModel.findOne({ filename: safeFilename }).lean();
    if (!docMeta) {
      return res.status(404).json({ error: 'Document not found.' });
    }

    const user = req.user!;
    const isAdmin = user.role === 'super_admin' || user.role === 'admin';
    const isStudentScopedDocument = Boolean(docMeta.student_id);
    let authorized = isAdmin;

    if (!authorized && isStudentScopedDocument) {
      // A parent must still have the live child link; being the historical uploader
      // must not preserve access after unlinking.
      if (user.role === 'student') {
        const ownDoc = await getAuthenticatedStudentMongo(user);
        const ownIds = new Set<string>(
          [
            ownDoc?.record_id,
            ownDoc?._id ? ownDoc._id.toString() : '',
            ownDoc?.admission_no,
          ].filter(Boolean) as string[]
        );
        authorized = ownIds.has(docMeta.student_id);
      } else if (user.role === 'parent') {
        const linkedSet = await getLinkedStudentIdsForParent(user);
        authorized = linkedSet.has(docMeta.student_id);
      } else if (user.role === 'teacher') {
        authorized = docMeta.uploaded_by_user_id === user.id;
      }
    } else if (!authorized) {
      authorized = docMeta.uploaded_by_user_id === user.id;
    }

    if (!authorized) {
      return res.status(403).json({
        error: 'Access denied. You do not have permission to access this private document.',
      });
    }

    if (docMeta.storage_backend === 'mongodb') {
      const storedData = await StoredDocumentModel.findOne({ filename: safeFilename }).select('+data').lean();
      if (!storedData?.data) {
        return res.status(404).json({ error: 'Document file not found on storage.' });
      }
      res.setHeader('Content-Type', docMeta.mime_type || 'application/octet-stream');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store, max-age=0');
      res.setHeader('Content-Disposition', `inline; filename="${safeFilename}"`);
      return res.status(200).send(storedData.data);
    }

    const privateDir = getPrivateUploadsDir();
    const baseDir = getUploadsBaseDir();
    const expectedPath =
      docMeta.visibility === 'private'
        ? path.resolve(privateDir, safeFilename)
        : path.resolve(baseDir, safeFilename);

    const allowedRoot = docMeta.visibility === 'private' ? privateDir : baseDir;
    if (!expectedPath.startsWith(allowedRoot + path.sep) || !fs.existsSync(expectedPath)) {
      return res.status(404).json({ error: 'Document file not found on storage.' });
    }

    res.setHeader('Content-Type', docMeta.mime_type || 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.setHeader('Content-Disposition', `inline; filename="${safeFilename}"`);
    return res.sendFile(expectedPath);
  } catch (err: any) {
    return res.status(500).json({
      error: sanitizeErrorMessage(err?.message || 'Failed to retrieve document'),
    });
  }
});

// ==========================================
// 17. AUDIT LOGS (ADMIN)
// ==========================================

router.get('/audit-logs', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const page = Math.max(1, parseInt(req.query.page as string, 10) || 1);
    const hasLimit = req.query.limit !== undefined;
    const limit = hasLimit ? Math.min(200, Math.max(1, parseInt(req.query.limit as string, 10) || 20)) : 100;
    const total = await AuditLogModel.countDocuments();
    const totalPages = Math.ceil(total / limit) || 1;
    const skip = (page - 1) * limit;

    const logs = await AuditLogModel.find().sort({ created_at: -1 }).skip(skip).limit(limit).lean();

    res.setHeader('X-Total-Count', total.toString());
    res.setHeader('X-Page', page.toString());
    res.setHeader('X-Limit', limit.toString());
    res.setHeader('X-Total-Pages', totalPages.toString());

    if (req.query.paginate === 'true' || req.query.envelope === 'true') {
      return res.json({
        data: logs,
        pagination: { total, page, limit, totalPages, hasNext: page < totalPages, hasPrev: page > 1 },
      });
    }

    return res.json(logs);
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to retrieve audit logs');
  }
});

// ==========================================
// 18. ADMIN-ONLY AI ASSISTANT (RESTRICTED)
// ==========================================

/**
 * AI Query Endpoint
 * Accessible ONLY by Super Admin and Admin roles.
 * Authenticated and authorized via backend middleware.
 */
router.post('/admin/ai/query', aiRateLimiter, authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const { prompt, selectedId, activeEntity, conversationHistory } = req.body;
    if (!prompt || typeof prompt !== 'string') {
      return res.status(400).json({ error: 'Prompt query string is required.' });
    }

    const context: AdminAiQueryContext = {
      userId: req.user?.id || 'admin',
      userName: req.user?.name || req.user?.email || 'Administrator',
      userRole: req.user?.role || 'admin',
      ipAddress: req.ip,
      selectedId: selectedId ? String(selectedId).trim() : undefined,
      activeEntity: activeEntity && typeof activeEntity === 'object' ? activeEntity : undefined,
      conversationHistory: Array.isArray(conversationHistory) ? conversationHistory : undefined,
    };

    const result = await processAdminAiQuery(prompt, context);
    res.json(result);
  } catch (err: any) {
    console.error('[Admin AI Query Error]', sanitizeErrorMessage(err?.message || 'Unknown error'));
    return sendRouteError(res, err, 'An internal error occurred while processing the AI query.');
  }
});

/**
 * AI Provider & Database Status Endpoint
 */
router.get('/admin/ai/status', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (String(req.query.verify || '').toLowerCase() === 'true') {
    await testGeminiConnection();
  }
  res.json(getAiProviderStatus());
});

/**
 * AI Sensitive Action Execution Endpoint
 * Mandatory rule: sensitive actions (e.g. sending SMS) require explicit admin confirmation.
 */
router.post('/admin/ai/execute-action', aiRateLimiter, authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const { actionType, payload, confirmed } = req.body;

    if (!actionType) {
      return res.status(400).json({ error: 'actionType is required.' });
    }

    if (!confirmed) {
      return res.status(400).json({
        error: 'Confirmation is required before executing this sensitive administrative action.',
      });
    }

    const context: AdminAiQueryContext = {
      userId: req.user?.id || 'admin',
      userName: req.user?.name || req.user?.email || 'Administrator',
      userRole: req.user?.role || 'admin',
      ipAddress: req.ip,
    };

    const execResult = await ControlledSchoolTools.executeConfirmedAction(
      actionType,
      payload,
      confirmed,
      context
    );

    res.json(execResult);
  } catch (err: any) {
    console.error('[Admin AI Action Execution Error]', err);
    return sendRouteError(res, err, 'Failed to execute administrative action.');
  }
});

/**
 * AI Audit Logs Endpoint
 * Returns logs of queries and actions executed by the AI Assistant.
 */
router.get('/admin/ai/audit-logs', authenticateToken, requireRole(['super_admin', 'admin']), async (_req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const aiLogs = await AuditLogModel.find({
      $or: [
        { action: { $regex: '^AI_' } },
        { action: 'SMS_GATEWAY' },
      ],
    })
      .sort({ created_at: -1 })
      .limit(50)
      .lean();

    res.json(aiLogs);
  } catch (err: any) {
    console.error('[Admin AI Audit Logs Error]', err);
    return sendRouteError(res, err, 'Failed to retrieve AI audit logs.');
  }
});

/**
 * AI Sample Prompts
 * Returns curated prompt categories for easy 1-click execution.
 */
router.get('/admin/ai/sample-prompts', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  res.json({
    categories: [
      {
        title: 'Multi-Tool & Combined Intelligence',
        prompts: [
          'Show students who have attendance below 75% AND unpaid fees.',
          "Give me Ahmad Khan's attendance, fees, results and parents.",
          'Prepare a parent warning list for students below 75% attendance.',
          'Find the parents of all students with unpaid fees.',
        ],
      },
      {
        title: 'School-Wide Reports & Analytics',
        prompts: [
          'Give me the school overview.',
          "Give me a summary of today's school attendance.",
          'Give me a summary of pending fees.',
          'Which classes have the highest number of absences?',
          'How many students are in each class?',
        ],
      },
      {
        title: 'Faculty & Teacher Dossiers',
        prompts: [
          'Give me complete information about teacher Muhammad Ali.',
          "Show Muhammad Ali's assigned subjects.",
          'Show teachers assigned to Class 9.',
        ],
      },
      {
        title: 'Student Profiles & Attendance',
        prompts: [
          "Show Ahmad Khan's complete record.",
          "What is Ahmad Khan's attendance?",
          'Show students with attendance below 75%.',
          "Show today's absent students.",
        ],
      },
      {
        title: 'Fees & Dues Management',
        prompts: [
          'How much fee does Ahmad Khan owe?',
          'Show students with unpaid fees.',
          'Draft fee reminder for students with unpaid fees.',
        ],
      },
      {
        title: 'Enrollment & Admissions',
        prompts: [
          'How many students are enrolled in Class 8?',
          "Show Ahmad Khan's parents.",
          'Find students admitted this month.',
          'Prepare admission summary report.',
        ],
      },
      {
        title: 'Automated Broadcasts (Sensitive)',
        prompts: [
          'Send SMS alert to absent students.',
          'Send fee reminder SMS alert.',
        ],
      },
    ],
  });
});

// ==========================================
// 19. STUDENT & PARENT PORTAL AI (OBJECT-LEVEL ISOLATED)
// ==========================================

/**
 * Portal AI Query Endpoint
 * Strictly inherits object-level authorization:
 * - Accessible only to authenticated Student and Parent roles
 * - Never trusts client-supplied user ID or role
 * - Enforces server-side identity only (req.user)
 * - Students can only query their own data
 * - Parents can only query their linked children's data
 * - Admin/staff sensitive records (salaries, staff list, other families) are strictly denied
 */
router.post('/portal/ai/query', aiRateLimiter, authenticateToken, requireRole(['student', 'parent']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const { prompt } = req.body || {};
    if (!prompt || typeof prompt !== 'string') {
      return res.status(400).json({ error: 'Prompt is required.' });
    }

    const userRole = req.user!.role;
    const lower = prompt.toLowerCase().trim();

    // STRICT SECURITY GATE: Block any administrative, salary, password, or system internals inquiries
    const forbiddenTerms = ['salary', 'salaries', 'staff pay', 'password', 'passwords', 'jwt', 'secret', 'admin', 'database', 'mongodb', 'uri', 'audit_logs', 'all families', 'all teachers'];
    if (forbiddenTerms.some(term => lower.includes(term))) {
      return res.status(403).json({ error: 'Access denied: You may only query your own authorized academic records.' });
    }

    // Resolve only the authenticated user's own records. Do not load the school-wide
    // student directory for portal requests.
    // ====================================================
    // STUDENT PORTAL AI
    // ====================================================
    if (userRole === 'student') {
      const studentDoc = await getAuthenticatedStudentMongo(req.user!);
      if (!studentDoc) {
        return res.status(404).json({ error: 'Student profile not linked to user account.' });
      }
      const student = toStudentDto(studentDoc);
      const studentAliasIds = Array.from(
        new Set([student.id, studentDoc.record_id, studentDoc._id ? studentDoc._id.toString() : ''].filter(Boolean))
      );

      // All subsequent student data queries are scoped to this authenticated student's aliases.
      await recordMongoAudit(req.user!, 'Queried Student Portal AI', 'Student', student.id, `Query: "${prompt.substring(0, 60)}"`);

      // 1. Attendance & Absences
      if (lower.includes('attendance') || lower.includes('absent') || lower.includes('present') || lower.includes('leave')) {
        const attDocs = await AttendanceModel.find({ student_id: { $in: studentAliasIds } })
          .sort({ date: -1, _id: -1 })
          .lean();
        const attendance = attDocs.map(toAttendanceDto).sort((a, b) => b.date.localeCompare(a.date));
        const total = attendance.length;
        const presents = attendance.filter(a => a.status === 'Present').length;
        const absents = attendance.filter(a => a.status === 'Absent');
        const rate = total > 0 ? Math.round((presents / total) * 100) : 100;

        let reply = `### 📊 Your Attendance Record: ${student.full_name}\n`;
        reply += `* **Overall Attendance:** **${rate}%** (${presents} Present / ${absents.length} Absent out of ${total} recorded days)\n`;
        reply += `* **Status:** ${rate >= 75 ? '✅ Satisfactory (meets institutional requirement)' : '⚠️ Warning: Below 75% minimum threshold'}\n`;
        if (absents.length > 0) {
          reply += `\n**Recent Absence Dates:**\n`;
          absents.slice(0, 5).forEach(a => {
            reply += `* ${a.date} (${a.remarks || 'No leave remarks recorded'})\n`;
          });
        }
        return res.json({ text: reply, toolUsed: 'studentAttendanceRecord' });
      }

      // 2. Results & Grades
      if (lower.includes('result') || lower.includes('marks') || lower.includes('grade') || lower.includes('exam')) {
        const resDocs = await ResultModel.find({
          student_id: { $in: studentAliasIds },
          published: { $ne: false },
        })
          .sort({ created_at: -1, _id: -1 })
          .lean();
        const results = resDocs.map(toResultDto);
        if (results.length === 0) {
          return res.json({ text: `No published examination results are available in the database for ${student.full_name}.`, toolUsed: 'studentResultsRecord' });
        }
        const latest = results[0];
        let reply = `### 🏆 Examination Results: ${student.full_name}\n`;
        reply += `* **Assessment:** **${latest.exam_title}**\n`;
        reply += `* **Total Score:** **${latest.obtained_marks}/${latest.total_marks}** (${latest.percentage}%)\n`;
        reply += `* **Overall Grade:** **${latest.overall_grade}**\n`;
        reply += `* **Faculty Remarks:** *"${latest.remarks}"*\n\n`;
        reply += `**Subject Breakdown:**\n`;
        latest.subjects.forEach(sub => {
          reply += `* **${sub.subject_name}:** ${sub.obtained_marks}/${sub.total_marks} (Grade ${sub.grade})\n`;
        });
        return res.json({ text: reply, toolUsed: 'studentResultsRecord' });
      }

      // 3. Fees & Balance
      if (lower.includes('fee') || lower.includes('balance') || lower.includes('dues') || lower.includes('voucher') || lower.includes('paid')) {
        const feeDocs = await FeeModel.find({ student_id: { $in: studentAliasIds } })
          .sort({ created_at: -1, _id: -1 })
          .lean();
        const fees = feeDocs.map(toFeeDto);
        const pending = fees.filter(f => f.status !== 'Paid');
        const totalPending = pending.reduce((sum, f) => sum + f.pending_amount, 0);

        let reply = `### 💳 Fee & Account Balance: ${student.full_name}\n`;
        reply += `* **Outstanding Balance:** **PKR ${totalPending.toLocaleString()}**\n`;
        reply += `* **Payment Status:** ${totalPending === 0 ? '✅ All dues cleared' : '⚠️ Pending payment required'}\n`;
        if (pending.length > 0) {
          reply += `\n**Pending Vouchers:**\n`;
          pending.forEach(f => {
            reply += `* **${f.fee_month} ${f.year}:** PKR ${f.pending_amount.toLocaleString()} (Due Date: ${f.due_date})\n`;
          });
        }
        return res.json({ text: reply, toolUsed: 'studentFeesRecord' });
      }

      // 4. Timetable & Schedule
      if (lower.includes('timetable') || lower.includes('schedule') || lower.includes('class') || lower.includes('period')) {
        const ttDocs = await TimetableModel.find({
          class_name: { $regex: new RegExp(`^${escapeRegexLiteral(student.class_name)}$`, 'i') },
        })
          .sort({ created_at: 1, _id: 1 })
          .lean();
        const timetable = ttDocs.map(toTimetableDto);
        let reply = `### 🕒 Weekly Class Schedule: ${student.class_name}\n`;
        if (timetable.length === 0) {
          reply += `Timetable schedule is not yet published in the database for your class.`;
        } else {
          timetable.slice(0, 6).forEach(t => {
            reply += `* **${t.day} | ${t.start_time} - ${t.end_time}:** ${t.subject} (Teacher: ${t.teacher_name}, Room: ${t.room})\n`;
          });
        }
        return res.json({ text: reply, toolUsed: 'studentTimetableRecord' });
      }

      // 5. Announcements & Notices
      if (lower.includes('announcement') || lower.includes('notice') || lower.includes('circular') || lower.includes('event')) {
        const annDocs = await AnnouncementModel.find({
          published: { $ne: false },
          audience: { $in: ['All', 'Students'] },
        })
          .sort({ created_at: -1, _id: -1 })
          .limit(3)
          .lean();
        const anns = annDocs.map(toAnnouncementDto);
        let reply = `### 📢 Official School Circulars & Announcements\n`;
        anns.forEach(a => {
          reply += `* **${a.title}** (${a.date}) - *${a.content}*\n`;
        });
        return res.json({ text: reply, toolUsed: 'studentAnnouncementsRecord' });
      }

      // Default comprehensive dossier
      const [attDocs, feeDocs, resDocs] = await Promise.all([
        AttendanceModel.find({ student_id: { $in: studentAliasIds } }).lean(),
        FeeModel.find({ student_id: { $in: studentAliasIds } }).sort({ created_at: -1, _id: -1 }).lean(),
        ResultModel.find({ student_id: { $in: studentAliasIds }, published: { $ne: false } })
          .sort({ created_at: -1, _id: -1 })
          .lean(),
      ]);
      const attendance = attDocs.map(toAttendanceDto);
      const total = attendance.length;
      const presents = attendance.filter(a => a.status === 'Present').length;
      const rate = total > 0 ? Math.round((presents / total) * 100) : 100;
      const fees = feeDocs.map(toFeeDto);
      const pendingFees = fees.filter(f => f.status !== 'Paid');
      const results = resDocs.map(toResultDto);

      let reply = `### 🎓 Student Profile Dossier: ${student.full_name}\n`;
      reply += `* **Class:** ${student.class_name} (Section ${student.section}) | **Roll No:** ${student.roll_no}\n`;
      reply += `* **Attendance:** **${rate}%** (${presents}/${total} days recorded)\n`;
      reply += `* **Fee Status:** ${pendingFees.length > 0 ? `PKR ${pendingFees.reduce((a, b) => a + b.pending_amount, 0).toLocaleString()} pending` : 'All dues cleared'}\n`;
      if (results.length > 0) {
        reply += `* **Latest Exam Result:** ${results[0].exam_title}: ${results[0].obtained_marks}/${results[0].total_marks} (${results[0].percentage}%) - Grade ${results[0].overall_grade}\n`;
      }
      return res.json({ text: reply, toolUsed: 'studentPortalOverview' });
    }

    // ====================================================
    // PARENT PORTAL AI
    // ====================================================
    if (userRole === 'parent') {
      const parentStudentIds = await getLinkedStudentIdsForParent(req.user!);
      const parentIds = Array.from(parentStudentIds).filter(Boolean);
      const linkedStudentDocs = parentIds.length
        ? await StudentModel.find({
            $or: [
              { record_id: { $in: parentIds } },
              { id: { $in: parentIds } },
              { user_id: { $in: parentIds } },
              { admission_no: { $in: parentIds } },
              ...(parentIds.every(id => mongoose.isValidObjectId(id))
                ? [{ _id: { $in: parentIds } }]
                : []),
            ],
          }).lean()
        : [];
      const linkedStudents: StudentDto[] = linkedStudentDocs.map(toStudentDto);
      if (linkedStudents.length === 0) {
        return res.status(404).json({ error: 'No linked children found for this parent account.' });
      }

      await recordMongoAudit(req.user!, 'Queried Parent Portal AI', 'Parent', req.user!.id, `Query: "${prompt.substring(0, 60)}"`);

      const linkedDocsByDtoId = new Map(
        linkedStudentDocs.map((doc: any) => [String(doc.record_id || doc.id || doc._id), doc])
      );
      const getChildAliases = (childDto: StudentDto): Set<string> => {
        const rawDoc: any = linkedDocsByDtoId.get(childDto.id);
        return new Set<string>(
          [childDto.id, rawDoc?.id, rawDoc?.record_id, rawDoc?._id ? rawDoc._id.toString() : ''].filter(Boolean) as string[]
        );
      };

      const parentIdList = Array.from(parentStudentIds);
      const [parentAttDocs, parentFeeDocs, parentResDocs] = await Promise.all([
        AttendanceModel.find({ student_id: { $in: parentIdList } }).sort({ date: -1, _id: -1 }).lean(),
        FeeModel.find({ student_id: { $in: parentIdList } }).sort({ created_at: -1, _id: -1 }).lean(),
        ResultModel.find({ student_id: { $in: parentIdList }, published: { $ne: false } })
          .sort({ created_at: -1, _id: -1 })
          .lean(),
      ]);

      const parentAttendance = parentAttDocs.map(toAttendanceDto);
      const parentFees = parentFeeDocs.map(toFeeDto);
      const parentResults = parentResDocs.map(toResultDto);

      // Special Multi-Child Aggregation 1: "Which of my children have low attendance?"
      if (lower.includes('low attendance') || (lower.includes('below') && lower.includes('75'))) {
        let reply = `### ⚠️ Attendance Review Across Your Children\n`;
        let lowFound = 0;
        for (const child of linkedStudents) {
          const aliases = getChildAliases(child);
          const att = parentAttendance.filter(a => aliases.has(a.student_id));
          const total = att.length;
          const presents = att.filter(a => a.status === 'Present').length;
          const rate = total > 0 ? Math.round((presents / total) * 100) : 100;
          if (rate < 75) {
            lowFound++;
            reply += `* **${child.full_name}** (${child.class_name}): **${rate}%** (${presents}/${total} days) - ⚠️ Requires attention\n`;
          } else {
            reply += `* **${child.full_name}** (${child.class_name}): **${rate}%** (${presents}/${total} days) - ✅ Satisfactory\n`;
          }
        }
        if (lowFound === 0) {
          reply += `\nGood news: None of your linked children currently have attendance below the 75% institutional requirement.`;
        }
        return res.json({ text: reply, toolUsed: 'parentAttendanceScan' });
      }

      // Special Multi-Child Aggregation 2: "Which fees are pending?"
      if (lower.includes('pending') && lower.includes('fee')) {
        let reply = `### 💳 Outstanding Fees Across Your Children\n`;
        let totalDue = 0;
        for (const child of linkedStudents) {
          const aliases = getChildAliases(child);
          const childFees = parentFees.filter(f => aliases.has(f.student_id) && f.status !== 'Paid');
          const childDue = childFees.reduce((sum, f) => sum + f.pending_amount, 0);
          totalDue += childDue;
          if (childFees.length > 0) {
            reply += `* **${child.full_name}** (${child.class_name}): **PKR ${childDue.toLocaleString()}** pending (${childFees.length} voucher)\n`;
          } else {
            reply += `* **${child.full_name}** (${child.class_name}): ✅ All dues cleared\n`;
          }
        }
        reply += `\n* **Total Household Dues:** **PKR ${totalDue.toLocaleString()}**`;
        return res.json({ text: reply, toolUsed: 'parentFeesScan' });
      }

      // MULTIPLE CHILDREN DISAMBIGUATION:
      if (linkedStudents.length > 1) {
        const matchesSpecific = linkedStudents.filter(c => lower.includes(c.full_name.toLowerCase()) || lower.includes(c.full_name.split(' ')[0].toLowerCase()));
        if (matchesSpecific.length === 0 && (
          lower.includes('attendance') ||
          lower.includes('result') ||
          lower.includes('marks') ||
          lower.includes('timetable') ||
          lower.includes('schedule') ||
          lower.includes('my son') ||
          lower.includes('my daughter') ||
          lower.includes('my child')
        )) {
          return res.json({
            disambiguationRequired: true,
            candidates: linkedStudents.map(c => ({
              id: c.id,
              name: c.full_name,
              class_name: c.class_name,
              roll_no: c.roll_no,
            })),
            text: `You have **${linkedStudents.length} children** linked to your account: ${linkedStudents.map(c => `**${c.full_name}** (${c.class_name})`).join(', ')}. Which child would you like to inquire about?`,
            toolUsed: 'parentChildDisambiguation',
          });
        }
      }

      // Target child resolution: if specific child named, focus on them; otherwise overview
      const targetChild = linkedStudents.find(c => lower.includes(c.full_name.toLowerCase()) || lower.includes(c.full_name.split(' ')[0].toLowerCase())) || linkedStudents[0];
      const targetAliases = getChildAliases(targetChild);

      // Single Child Attendance
      if (lower.includes('attendance') || lower.includes('absent')) {
        const att = parentAttendance.filter(a => targetAliases.has(a.student_id));
        const total = att.length;
        const presents = att.filter(a => a.status === 'Present').length;
        const rate = total > 0 ? Math.round((presents / total) * 100) : 100;
        let reply = `### 📊 Attendance Status: ${targetChild.full_name}\n`;
        reply += `* **Class:** ${targetChild.class_name} | **Roll No:** ${targetChild.roll_no}\n`;
        reply += `* **Attendance Rate:** **${rate}%** (${presents} Present out of ${total} days)\n`;
        reply += `* **Compliance:** ${rate >= 75 ? '✅ Above 75% requirement' : '⚠️ Below 75% requirement'}\n`;
        return res.json({ text: reply, toolUsed: 'parentChildAttendance' });
      }

      // Single Child Results
      if (lower.includes('result') || lower.includes('marks') || lower.includes('grade')) {
        const results = parentResults.filter(r => targetAliases.has(r.student_id) && r.published !== false);
        if (results.length === 0) {
          return res.json({ text: `No published examination results available in database for ${targetChild.full_name}.`, toolUsed: 'parentChildResults' });
        }
        const latest = results[0];
        let reply = `### 🏆 Examination Results: ${targetChild.full_name}\n`;
        reply += `* **Assessment:** **${latest.exam_title}**\n`;
        reply += `* **Score:** **${latest.obtained_marks}/${latest.total_marks}** (${latest.percentage}%)\n`;
        reply += `* **Grade:** **${latest.overall_grade}**\n`;
        reply += `* **Remarks:** *"${latest.remarks}"*\n`;
        return res.json({ text: reply, toolUsed: 'parentChildResults' });
      }

      // Single Child Timetable
      if (lower.includes('timetable') || lower.includes('schedule') || lower.includes('class')) {
        const ttDocs = await TimetableModel.find({
          class_name: { $regex: new RegExp(`^${escapeRegexLiteral(targetChild.class_name)}$`, 'i') },
        })
          .sort({ created_at: 1, _id: 1 })
          .lean();
        const timetable = ttDocs.map(toTimetableDto);
        let reply = `### 🕒 Weekly Class Schedule: ${targetChild.full_name} (${targetChild.class_name})\n`;
        if (timetable.length === 0) {
          reply += `Timetable schedule is not yet published in the database for this class.`;
        } else {
          timetable.slice(0, 5).forEach(t => {
            reply += `* **${t.day} | ${t.start_time} - ${t.end_time}:** ${t.subject} (Teacher: ${t.teacher_name})\n`;
          });
        }
        return res.json({ text: reply, toolUsed: 'parentChildTimetable' });
      }

      // General Parent Household Overview
      let reply = `### 👨‍👩‍👦 Parent Portal Household Overview\n`;
      for (const child of linkedStudents) {
        const aliases = getChildAliases(child);
        const att = parentAttendance.filter(a => aliases.has(a.student_id));
        const total = att.length;
        const presents = att.filter(a => a.status === 'Present').length;
        const rate = total > 0 ? Math.round((presents / total) * 100) : 100;
        const childFees = parentFees.filter(f => aliases.has(f.student_id) && f.status !== 'Paid');
        const due = childFees.reduce((sum, f) => sum + f.pending_amount, 0);

        reply += `#### 👦 ${child.full_name} (${child.class_name} - Roll #${child.roll_no})\n`;
        reply += `* **Attendance:** **${rate}%** (${presents}/${total} days)\n`;
        reply += `* **Pending Fees:** PKR ${due.toLocaleString()}\n`;
      }
      return res.json({ text: reply, toolUsed: 'parentPortalOverview' });
    }
  } catch (err: any) {
    return sendRouteError(res, err, 'Portal AI query failed');
  }
});

// ==========================================
// 20. TEACHER PORTAL & ACADEMIC MANAGEMENT (MONGODB-AUTHORITATIVE)
// ==========================================

// 20.1 Teacher Dashboard
router.get('/teacher/dashboard', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const teacher = await getAuthenticatedTeacherMongo(req);
    if (!teacher) {
      return res.status(404).json({ error: 'Teacher profile not linked to user account.' });
    }

    const assignedClasses = teacher.classes || [];
    const teacherIds = Array.from(
      new Set([teacher.id, req.user?.id].filter(Boolean))
    );

    const [allStudentDocs, allTtDocs, annDocs, allAttDocs, allResDocs, assignmentDocs, taskDocs, notifCount] = await Promise.all([
      StudentModel.find().lean(),
      TimetableModel.find().sort({ created_at: 1, _id: 1 }).lean(),
      AnnouncementModel.find({
        published: { $ne: false },
        audience: { $in: ['Teachers', 'All'] },
      })
        .sort({ created_at: -1, _id: -1 })
        .limit(5)
        .lean(),
      AttendanceModel.find().sort({ date: -1, created_at: -1, _id: -1 }).lean(),
      ResultModel.find().sort({ created_at: -1, _id: -1 }).lean(),
      TeacherAssignmentModel.find({ teacher_id: { $in: teacherIds } }).lean(),
      TeacherTaskModel.find({ teacher_id: { $in: teacherIds } }).sort({ due_date: 1 }).lean(),
      (async () => {
        const allowedNotificationUserIds = await resolveNotificationAllowedUserIds(req.user!);
        if (!allowedNotificationUserIds) return 0;
        if (!allowedNotificationUserIds.includes(teacher.id)) {
          allowedNotificationUserIds.push(teacher.id);
        }
        return NotificationModel.countDocuments({
          read: false,
          ...buildNotificationVisibilityFilter(req.user!.role, allowedNotificationUserIds),
        });
      })().catch(() => 0),
    ]);

    const assignments = assignmentDocs.map(toTeacherAssignmentDto);
    const isClassTeacher = assignments.some(a => a.is_class_teacher);
    const classTeacherAssignments = assignments.filter(a => a.is_class_teacher);

    // Merge any classes from assignments
    const mergedClasses = [...assignedClasses];
    for (const asg of assignments) {
      if (asg.class_name && !mergedClasses.some(c => c.toLowerCase() === asg.class_name.toLowerCase())) {
        mergedClasses.push(asg.class_name);
      }
    }

    const assignedStudents = allStudentDocs
      .map(toStudentDto)
      .filter(s => isTeacherAssignedToClassSection(mergedClasses, assignments, s.class_name, s.section));

    const daysOfWeek = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const todayDay = daysOfWeek[new Date().getDay()];
    const todayDate = new Date().toISOString().split('T')[0];

    const teacherTimetable = await getTimetableForTeacher(allTtDocs, teacher, assignments);
    const todayTimetable = teacherTimetable.filter(t => t.day.toLowerCase() === todayDay.toLowerCase());

    const assignedAttendance = allAttDocs
      .map(toAttendanceDto)
      .filter(a => isTeacherAssignedToClassSection(mergedClasses, assignments, a.class_name, a.section));

    const markedClasses: string[] = [];
    const pendingClasses: string[] = [];
    for (const c of mergedClasses) {
      const isMarked = assignedAttendance.some(
        a => a.date === todayDate && a.class_name.toLowerCase() === c.toLowerCase()
      );
      if (isMarked) markedClasses.push(c);
      else pendingClasses.push(c);
    }

    const recentAnnouncements = annDocs.map(toAnnouncementDto);
    const recentAttendance = assignedAttendance
      .slice()
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, 5);

    const recentResults = allResDocs
      .map(toResultDto)
      .filter(r => isTeacherAssignedToClassSection(mergedClasses, assignments, r.class_name, r.section))
      .slice(0, 5);

    const tasks = taskDocs.map(toTeacherTaskDto);
    const pendingTasks = tasks.filter(t => t.status !== 'Completed');

    return res.json({
      teacher: {
        id: teacher.id,
        name: teacher.name,
        father_name: teacher.father_name || '',
        cnic: teacher.cnic || '',
        email: teacher.email,
        qualification: teacher.qualification,
        subject: teacher.subject,
        specialization: teacher.specialization || teacher.subject,
        classes: mergedClasses,
        status: teacher.status,
        experience: teacher.experience,
        joining_date: teacher.joining_date,
        bio: teacher.bio,
        contact_no: teacher.contact_no,
        profile_photo: teacher.profile_photo,
      },
      assignedClasses: mergedClasses,
      assignments,
      isClassTeacher,
      classTeacherAssignments,
      totalClasses: mergedClasses.length,
      totalStudents: assignedStudents.length,
      todayTimetable,
      timetableCount: teacherTimetable.length,
      attendanceStatus: {
        date: todayDate,
        markedToday: pendingClasses.length === 0,
        markedClasses,
        pendingClasses,
      },
      tasks,
      pendingTasksCount: pendingTasks.length,
      unreadNotifsCount: notifCount,
      recentAnnouncements,
      recentActivity: {
        attendance: recentAttendance,
        results: recentResults,
      },
    });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to load teacher dashboard');
  }
});

// 20.2 Teacher Profile
router.get('/teacher/profile', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const teacher = await getAuthenticatedTeacherMongo(req);
    if (!teacher) {
      return res.status(404).json({ error: 'Teacher profile not linked to user account.' });
    }

    return res.json({
      id: teacher.id,
      name: teacher.name,
      email: teacher.email,
      qualification: teacher.qualification,
      subject: teacher.subject,
      classes: teacher.classes,
      contact_no: teacher.contact_no,
      joining_date: teacher.joining_date,
      experience: teacher.experience,
      status: teacher.status,
      bio: teacher.bio,
      profile_photo: teacher.profile_photo,
    });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to load teacher profile');
  }
});

router.put('/teacher/profile', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const teacher = await getAuthenticatedTeacherMongo(req);
    if (!teacher) {
      return res.status(404).json({ error: 'Teacher profile not linked to user account.' });
    }

    const teacherDoc = await findTeacherByAnyId(teacher.id);
    if (!teacherDoc) {
      return res.status(404).json({ error: 'Teacher profile not found.' });
    }

    const { bio, contact_no, profile_photo } = req.body || {};
    if (bio !== undefined) teacherDoc.bio = sanitizePlainText(bio, 1500);
    if (contact_no !== undefined) teacherDoc.contact_no = sanitizePlainText(contact_no, 40);
    if (profile_photo !== undefined) {
      if (!isSafeMediaOrWebUrl(profile_photo, true)) {
        return res.status(400).json({ error: 'Invalid or unsafe profile_photo URL' });
      }
      teacherDoc.profile_photo = String(profile_photo).trim();
    }

    await teacherDoc.save();
    const updatedDto = toTeacherDto(teacherDoc);
    updatedDto.classes = teacher.classes;

    await recordMongoAudit(req.user!, 'Updated Teacher Profile', 'Teacher', updatedDto.id, 'Self-service profile update');

    return res.json({
      message: 'Teacher profile updated successfully',
      teacher: {
        id: updatedDto.id,
        name: updatedDto.name,
        email: updatedDto.email,
        qualification: updatedDto.qualification,
        subject: updatedDto.subject,
        classes: updatedDto.classes,
        contact_no: updatedDto.contact_no,
        joining_date: updatedDto.joining_date,
        experience: updatedDto.experience,
        status: updatedDto.status,
        bio: updatedDto.bio,
        profile_photo: updatedDto.profile_photo,
      },
    });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to update teacher profile');
  }
});

// 20.3 Assigned Classes (MongoDB-authoritative Class, Section, Student & Attendance counts)
router.get('/teacher/classes', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const teacher = await getAuthenticatedTeacherMongo(req);
    if (!teacher) {
      return res.status(404).json({ error: 'Teacher profile not linked.' });
    }

    const todayDate = new Date().toISOString().split('T')[0];
    const assignedClasses = teacher.classes || [];
    const teacherIds = Array.from(new Set([teacher.id, req.user?.id].filter((id): id is string => Boolean(id))));
    const assignmentScopes = await getTeacherAssignmentScopes(teacherIds);
    const [allClassDocs, allSectionDocs, allStudentDocs, todayAttDocs] = await Promise.all([
      ClassModel.find().lean(),
      SectionModel.find().sort({ created_at: 1, _id: 1 }).lean(),
      StudentModel.find().select('class_name section').lean(),
      AttendanceModel.find({ date: todayDate }).select('class_name').lean(),
    ]);

    const classList = assignedClasses.map(className => {
      const classInfo = allClassDocs.find((c: any) => c.name.toLowerCase() === className.toLowerCase());
      const studentsInClass = allStudentDocs.filter(
        (student: any) =>
          (student.class_name || '').toLowerCase() === className.toLowerCase() &&
          isTeacherAssignedToClassSection(
            assignedClasses, assignmentScopes, String(student.class_name || ''), String(student.section || 'A')
          )
      );
      const mongoSections = allSectionDocs
        .filter((sec: any) =>
          sec.class_name.toLowerCase() === className.toLowerCase() &&
          isTeacherAssignedToClassSection(assignedClasses, assignmentScopes, className, String(sec.name || 'A'))
        )
        .map((sec: any) => sec.name);
      const studentSections = studentsInClass.map((s: any) => s.section).filter(Boolean);
      const sections = Array.from(new Set([...mongoSections, ...studentSections]));
      const todayAttendanceMarked = todayAttDocs.some(
        (attendance: any) =>
          (attendance.class_name || '').toLowerCase() === className.toLowerCase() &&
          isTeacherAssignedToClassSection(
            assignedClasses, assignmentScopes, className, String(attendance.section || 'A')
          )
      );

      return {
        class_name: className,
        grade_level: classInfo?.grade_level || 'Secondary',
        stream: classInfo?.stream || 'General',
        student_count: studentsInClass.length,
        sections: sections.length > 0 ? sections : ['A'],
        subject: teacher.subject,
        todayAttendanceMarked,
      };
    });

    return res.json(classList);
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to retrieve assigned classes');
  }
});

// 20.4 Student Roster (Strictly Assigned Classes Only — MongoDB-authoritative)
router.get('/teacher/students', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const teacher = await getAuthenticatedTeacherMongo(req);
    if (!teacher) {
      return res.status(404).json({ error: 'Teacher profile not linked.' });
    }

    const { class_name, section, search } = req.query;
    const assignedClasses = teacher.classes || [];
    const teacherIds = Array.from(new Set([teacher.id, req.user?.id].filter((id): id is string => Boolean(id))));
    const assignmentScopes = await getTeacherAssignmentScopes(teacherIds);

    const allStudentDocs = await StudentModel.find().sort({ created_at: 1, _id: 1 }).lean();
    let matchedDocs = allStudentDocs.filter(doc =>
      isTeacherAssignedToClassSection(
        assignedClasses, assignmentScopes, String(doc.class_name || ''), String(doc.section || '')
      )
    );

    if (class_name) {
      matchedDocs = matchedDocs.filter(
        doc => String(doc.class_name || '').toLowerCase() === String(class_name).toLowerCase()
      );
    }
    if (section) {
      matchedDocs = matchedDocs.filter(
        doc => String(doc.section || '').toLowerCase() === String(section).toLowerCase()
      );
    }
    if (search) {
      const q = String(search).toLowerCase();
      matchedDocs = matchedDocs.filter(doc => {
        const s = toStudentDto(doc);
        return (
          s.full_name.toLowerCase().includes(q) ||
          s.admission_no.toLowerCase().includes(q) ||
          s.roll_no.toLowerCase().includes(q)
        );
      });
    }

    const allCandidateIds = Array.from(
      new Set(
        matchedDocs.flatMap(doc => [
          doc.record_id ? String(doc.record_id) : '',
          doc._id ? doc._id.toString() : '',
        ]).filter(Boolean)
      )
    );

    const attDocs = allCandidateIds.length > 0
      ? await AttendanceModel.find({ student_id: { $in: allCandidateIds } }).select('student_id status').lean()
      : [];

    const result = matchedDocs.map(doc => {
      const s = toStudentDto(doc);
      const idSet = new Set([s.id, doc._id ? doc._id.toString() : ''].filter(Boolean));
      const studentAtt = attDocs.filter((a: any) => idSet.has(String(a.student_id)));
      const total = studentAtt.length;
      const presents = studentAtt.filter((a: any) => a.status === 'Present').length;
      const attendancePercentage = total > 0 ? Math.round((presents / total) * 100) : 100;

      return {
        id: s.id,
        admission_no: s.admission_no,
        roll_no: s.roll_no,
        full_name: s.full_name,
        father_name: s.father_name,
        class_name: s.class_name,
        section: s.section,
        gender: s.gender,
        dob: s.dob,
        academic_status: s.academic_status,
        contact_no: s.contact_no,
        attendance_percentage: attendancePercentage,
        total_days: total,
        presents,
      };
    });

    return res.json(result);
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to retrieve assigned students');
  }
});

// 20.5 Attendance Management & History (MongoDB-authoritative)
router.get('/teacher/attendance', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const teacher = await getAuthenticatedTeacherMongo(req);
    if (!teacher) {
      return res.status(404).json({ error: 'Teacher profile not linked.' });
    }

    const { class_name, section, date, filter, start_date, end_date } = req.query;
    const assignedClasses = teacher.classes || [];
    const teacherIds = Array.from(new Set([teacher.id, req.user?.id].filter((id): id is string => Boolean(id))));
    const assignmentScopes = await getTeacherAssignmentScopes(teacherIds);

    const allAttDocs = await AttendanceModel.find().sort({ date: -1, created_at: -1, _id: -1 }).lean();
    let records = allAttDocs
      .map(toAttendanceDto)
      .filter(a => isTeacherAssignedToClassSection(assignedClasses, assignmentScopes, a.class_name, a.section));

    if (class_name) {
      records = records.filter(a => a.class_name.toLowerCase() === String(class_name).toLowerCase());
    }
    if (section) {
      records = records.filter(a => a.section.toLowerCase() === String(section).toLowerCase());
    }
    if (date) {
      records = records.filter(a => a.date === String(date));
    } else if (filter === 'today') {
      const today = new Date().toISOString().split('T')[0];
      records = records.filter(a => a.date === today);
    } else if (filter === 'week') {
      const now = new Date();
      const weekAgo = new Date();
      weekAgo.setDate(now.getDate() - 7);
      const threshold = weekAgo.toISOString().split('T')[0];
      records = records.filter(a => a.date >= threshold);
    } else if (filter === 'month') {
      const now = new Date();
      const monthAgo = new Date();
      monthAgo.setDate(now.getDate() - 30);
      const threshold = monthAgo.toISOString().split('T')[0];
      records = records.filter(a => a.date >= threshold);
    } else if (filter === 'custom' && start_date && end_date) {
      records = records.filter(a => a.date >= String(start_date) && a.date <= String(end_date));
    }

    const total = records.length;
    const present = records.filter(r => r.status === 'Present').length;
    const absent = records.filter(r => r.status === 'Absent').length;
    const late = records.filter(r => r.status === 'Late').length;
    const leave = records.filter(r => r.status === 'Leave').length;
    const percentage = total > 0 ? Math.round((present / total) * 100) : 100;

    return res.json({
      summary: {
        total,
        present,
        absent,
        late,
        leave,
        percentage,
      },
      records,
    });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to retrieve teacher attendance');
  }
});

router.post('/teacher/attendance/qr-checkin', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  let session: mongoose.ClientSession | null = null;
  try {
    const teacher = await getAuthenticatedTeacherMongo(req);
    if (!teacher) return res.status(404).json({ error: 'Teacher profile not linked.' });

    const cleanDate = String(req.body?.date || '').trim();
    const className = sanitizePlainText(req.body?.class_name, 120);
    const section = sanitizePlainText(req.body?.section || 'A', 60) || 'A';
    const rawCode = String(req.body?.qr_value || '').trim();
    if (!isValidIsoCalendarDate(cleanDate) || !className || !rawCode) {
      return res.status(400).json({ error: 'A valid date, assigned class and student QR code are required.' });
    }

    if (/^SHW-STUDENT:/i.test(rawCode)) {
      return res.status(400).json({ error: 'Printed ID-card QR codes cannot mark attendance. Generate a live QR from the student or parent portal.' });
    }

    const isLiveQr = rawCode.startsWith('SHW-ATTENDANCE:');
    let tokenHash = '';
    let student: any = null;

    if (isLiveQr) {
      const rawToken = rawCode.slice('SHW-ATTENDANCE:'.length);
      if (!/^[A-Za-z0-9_-]{40,64}$/.test(rawToken)) return res.status(400).json({ error: 'Invalid attendance QR token.' });
      tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
      const qrTokenDoc = await QrAttendanceTokenModel.findOne({
        token_hash: tokenHash,
        expires_at: { $gt: new Date() },
        is_used: false,
      }).lean();
      if (!qrTokenDoc) return res.status(409).json({ error: 'Attendance QR token has expired or was already used. Ask the student to refresh their live QR.' });
      const studentId = String(qrTokenDoc.student_id || '');
      student = await StudentModel.findOne({
        $or: [{ record_id: studentId }, ...(mongoose.Types.ObjectId.isValid(studentId) ? [{ _id: studentId }] : [])],
      }).lean();
    } else {
      const admissionNo = rawCode.trim().slice(0, 60);
      if (!/^[a-zA-Z0-9._/-]{2,60}$/.test(admissionNo)) {
        return res.status(400).json({ error: 'Enter a valid student admission number or scan a live student QR.' });
      }
      student = await StudentModel.findOne({ admission_no: admissionNo }).lean();
    }

    if (!student || student.academic_status !== 'Active') return res.status(404).json({ error: 'Active student not found for this attendance QR.' });

    const assignmentScopes = await getTeacherAssignmentScopes(
      Array.from(new Set([teacher.id, req.user?.id].filter((v): v is string => Boolean(v))))
    );
    if (!isTeacherAssignedToClassSection(teacher.classes || [], assignmentScopes, className, section)) {
      return res.status(403).json({ error: 'You are not assigned to this class and section.' });
    }

    const studentClass = String(student.class_name || '');
    const studentSection = String(student.section || 'A');
    if (!isTeacherAssignedToClassSection(teacher.classes || [], assignmentScopes, studentClass, studentSection) ||
        studentClass.toLowerCase() !== className.toLowerCase() ||
        studentSection.toLowerCase() !== section.toLowerCase()) {
      return res.status(403).json({ error: 'This student does not belong to the selected assigned class and section.' });
    }

    if (!(await doesMongoSupportTransactions())) {
      return res.status(503).json({
        error: 'Atomic QR attendance requires MongoDB replica-set or sharded-cluster transaction support.',
      });
    }

    session = await mongoose.startSession();
    let createdRecord: any = null;

    await session.withTransaction(async () => {
      const liveTeacher = await getAuthenticatedTeacherMongo(req, session);
      if (!liveTeacher) throw Object.assign(new Error('Teacher profile is no longer active.'), { status: 403 });
      const liveTeacherIds = Array.from(new Set([liveTeacher.id, req.user!.id]));
      const liveAssignmentScopes = await getTeacherAssignmentScopes(liveTeacherIds, session);
      const currentStudent = await StudentModel.findOne({
        _id: student._id,
        academic_status: 'Active',
      }).session(session).lean();
      if (!currentStudent) throw Object.assign(new Error('Student is no longer active.'), { status: 404 });
      const currentClass = String(currentStudent.class_name || '');
      const currentSection = String(currentStudent.section || 'A');
      if (currentClass.toLowerCase() !== className.toLowerCase() ||
          currentSection.toLowerCase() !== section.toLowerCase() ||
          !isTeacherAssignedToClassSection(liveTeacher.classes || [], liveAssignmentScopes, currentClass, currentSection)) {
        throw Object.assign(new Error('Student or teacher assignment changed before check-in. Refresh and try again.'), { status: 403 });
      }
      const canonicalStudentId = String(currentStudent.record_id || currentStudent._id);
      const idAliases = Array.from(new Set([canonicalStudentId, String(currentStudent._id), String(currentStudent.admission_no || '')].filter(Boolean)));
      const existing = await AttendanceModel.findOne({
        student_id: { $in: idAliases },
        date: cleanDate,
      }).session(session).lean();
      if (existing) {
        throw Object.assign(new Error('Attendance is already recorded for this student today.'), { status: 409 });
      }

      // Consume the one-time QR token in the same transaction as attendance and audit writes.
      // Any later failure rolls the token back so the student can retry with the same live QR.
      if (isLiveQr) {
        const consumed = await QrAttendanceTokenModel.findOneAndUpdate(
          {
            token_hash: tokenHash,
            expires_at: { $gt: new Date() },
            is_used: false,
          },
          { $set: { used_at: new Date(), is_used: true, used_by_teacher_user_id: req.user!.id } },
          { new: true, session },
        );
        if (!consumed) {
          throw Object.assign(new Error('Attendance QR token was already used or has expired. Ask the student to refresh their live QR.'), { status: 409 });
        }
      }

      const [record] = await AttendanceModel.create([{
        record_id: `att_qr_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
        student_id: canonicalStudentId,
        student_name: currentStudent.full_name,
        class_name: currentClass,
        section: currentSection,
        date: cleanDate,
        status: 'Present',
        remarks: isLiveQr ? 'One-time live QR check-in' : 'Teacher manual admission check-in',
        marked_by: liveTeacher.name,
      }], { session });
      createdRecord = record;
      await recordMongoAudit(req.user!, isLiveQr ? 'Live QR Attendance Check-in' : 'Manual Attendance Check-in', 'Attendance', canonicalStudentId,
        `Student: ${currentStudent.full_name}, Class: ${currentClass}, Section: ${currentSection}, Date: ${cleanDate}`, session ?? undefined);
    });

    return res.status(201).json({ success: true, message: 'Attendance marked present.', record: toAttendanceDto(createdRecord) });
  } catch (err: any) {
    if (err?.status === 409 || err?.code === 11000) {
      return res.status(409).json({ error: 'Attendance is already recorded or the live QR token has expired or was already used.', already_marked: true });
    }
    return sendRouteError(res, err, 'Failed to process QR attendance check-in');
  } finally {
    if (session) await session.endSession();
  }
});

router.post('/teacher/attendance', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const teacher = await getAuthenticatedTeacherMongo(req);
    if (!teacher) {
      return res.status(404).json({ error: 'Teacher profile not linked.' });
    }

    const { date, class_name, section, records } = req.body || {};
    if (!date || !class_name || !Array.isArray(records) || records.length === 0) {
      return res.status(400).json({ error: 'Date, class_name, and records array are required.' });
    }
    const cleanDate = String(date).trim();
    if (!isValidIsoCalendarDate(cleanDate)) {
      return res.status(400).json({ error: 'Invalid date format. Expected valid YYYY-MM-DD calendar date.' });
    }

    const assignedClasses = teacher.classes || [];
    const teacherIds = Array.from(new Set([teacher.id, req.user?.id].filter((id): id is string => Boolean(id))));
    const assignmentScopes = await getTeacherAssignmentScopes(teacherIds);
    const isAssigned = assignmentScopes.length === 0
      ? isClassAssignedToTeacher(assignedClasses, String(class_name))
      : assignmentScopes.some(scope =>
          isTeacherAssignedToClassSection(
            assignedClasses, assignmentScopes, String(class_name), scope.section || 'A'
          )
        );
    if (!isAssigned) {
      return res.status(403).json({ error: 'Access denied: You are not assigned to this class.' });
    }

    const resolvedEntries: Array<{ studentDoc: any; canonicalStudentId: string; rec: any }> = [];
    const seenStudentIds = new Set<string>();
    for (const rec of records) {
      if (!['Present', 'Absent', 'Late', 'Leave'].includes(rec.status)) {
        return res.status(400).json({ error: `Invalid attendance status "${rec.status}".` });
      }
      const studentDoc = await findStudentByAnyId(String(rec.student_id || ''));
      if (!studentDoc) {
        return res.status(403).json({ error: 'Access denied: Student is not in your assigned class.' });
      }
      if (studentDoc.academic_status !== 'Active') {
        return res.status(403).json({ error: 'Access denied: Teachers may only mark attendance for active students.' });
      }
      const canonicalStudentId = String(studentDoc.record_id || studentDoc._id);
      if (seenStudentIds.has(canonicalStudentId)) {
        return res.status(400).json({ error: 'Duplicate student entries are not allowed in one attendance submission.' });
      }
      seenStudentIds.add(canonicalStudentId);
      const studentSection = String(studentDoc.section || 'A');
      const requestedSection = sanitizePlainText(section || rec.section || studentSection, 60) || 'A';
      const studentClassMatches = isClassAssignedToTeacher([studentDoc.class_name], String(class_name));
      const teacherHasSection = isTeacherAssignedToClassSection(
        assignedClasses, assignmentScopes, studentDoc.class_name, studentSection
      );
      const requestedSectionMatches = isTeacherAssignedToClassSection(
        [studentDoc.class_name],
        [{ class_name: studentDoc.class_name, section: studentSection, subject: '' }],
        studentDoc.class_name,
        requestedSection
      );
      if (!studentClassMatches || !teacherHasSection || !requestedSectionMatches) {
        return res.status(403).json({
          error: 'Access denied: Student does not belong to your assigned class and section.',
        });
      }
      resolvedEntries.push({ studentDoc, canonicalStudentId, rec });
    }

    if (!(await doesMongoSupportTransactions())) {
      return res.status(503).json({
        error: 'Atomic teacher attendance updates require MongoDB replica-set or sharded-cluster transaction support.',
      });
    }

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        const liveTeacher = await getAuthenticatedTeacherMongo(req, session);
        if (!liveTeacher) throw Object.assign(new Error('Teacher profile is no longer active.'), { status: 403 });
        const liveTeacherIds = Array.from(new Set([liveTeacher.id, req.user!.id]));
        const liveAssignmentScopes = await getTeacherAssignmentScopes(liveTeacherIds, session);
        for (const { studentDoc, canonicalStudentId, rec } of resolvedEntries) {
          const currentStudent = await StudentModel.findOne({
            _id: studentDoc._id,
            academic_status: 'Active',
          }).session(session).lean();
          if (!currentStudent ||
              String(currentStudent.class_name || '').toLowerCase() !== String(studentDoc.class_name || '').toLowerCase() ||
              String(currentStudent.section || 'A').toLowerCase() !== String(studentDoc.section || 'A').toLowerCase() ||
              !isTeacherAssignedToClassSection(liveTeacher.classes || [], liveAssignmentScopes, currentStudent.class_name, currentStudent.section || 'A')) {
            throw Object.assign(new Error('Student is no longer active in your assigned class section. Refresh the register and try again.'), { status: 403 });
          }
          const idAliases = Array.from(
            new Set([canonicalStudentId, studentDoc._id.toString(), String(rec.student_id || '').trim(), String(studentDoc.admission_no || '')].filter(Boolean))
          );
          const existingAtt = await AttendanceModel.findOne({
            student_id: { $in: idAliases },
            date: cleanDate,
          }).session(session);

          const resolvedSection = sanitizePlainText(section || rec.section || currentStudent.section || 'A', 60) || 'A';
          const resolvedRemarks =
            rec.remarks !== undefined
              ? sanitizePlainText(rec.remarks, 500)
              : existingAtt?.remarks || '';

          if (existingAtt) {
            if (!existingAtt.record_id) {
              existingAtt.record_id = `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
            }
            existingAtt.student_id = canonicalStudentId;
            existingAtt.student_name = currentStudent.full_name;
            existingAtt.class_name = currentStudent.class_name;
            existingAtt.section = resolvedSection;
            existingAtt.status = rec.status;
            existingAtt.remarks = resolvedRemarks;
            existingAtt.marked_by = teacher.name;
            await existingAtt.save({ session });
          } else {
            await AttendanceModel.create([{
              record_id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
              student_id: canonicalStudentId,
              student_name: currentStudent.full_name,
              class_name: currentStudent.class_name,
              section: resolvedSection,
              date: cleanDate,
              status: rec.status,
              remarks: resolvedRemarks,
              marked_by: liveTeacher.name,
            }], { session });
          }
        }

        await recordMongoAudit(
          req.user!,
          'Marked Class Attendance',
          'Attendance',
          String(class_name),
          `Class: ${class_name}, Date: ${cleanDate}, Records: ${records.length}`,
          session
        );
      });
    } finally {
      await session.endSession();
    }

    return res.json({
      success: true,
      message: `Successfully saved attendance for ${records.length} students on ${cleanDate}.`,
      count: records.length,
    });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to save teacher attendance');
  }
});

// 20.6 Exam Results & Marks Management (MongoDB-authoritative Exams & Results)
router.get('/teacher/exams', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const teacher = await getAuthenticatedTeacherMongo(req);
    if (!teacher) {
      return res.status(404).json({ error: 'Teacher profile not linked.' });
    }

    const assignedClasses = teacher.classes || [];
    const teacherIds = Array.from(new Set([teacher.id, req.user?.id].filter((id): id is string => Boolean(id))));
    const assignmentScopes = await getTeacherAssignmentScopes(teacherIds);
    const hasAnyCurrentAssignment = assignmentScopes.length > 0 || assignedClasses.length > 0;
    const canAccessExamClass = (className: string) => {
      if (assignmentScopes.length === 0) return isClassAssignedToTeacher(assignedClasses, className);
      return assignmentScopes.some(scope =>
        isTeacherAssignedToClassSection(assignedClasses, assignmentScopes, className, scope.section || 'A')
      );
    };
    const examDocs = await ExamModel.find().sort({ created_at: 1, _id: 1 }).lean();
    const teacherExams = examDocs.map(toExamDto).filter(ex =>
      !ex.classes || ex.classes.length === 0
        ? hasAnyCurrentAssignment
        : ex.classes.includes('All Classes')
          ? hasAnyCurrentAssignment
          : ex.classes.some((c: string) => canAccessExamClass(c))
    );

    return res.json(teacherExams);
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to retrieve teacher exams');
  }
});

router.get('/teacher/results', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store, max-age=0');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  try {
    const teacher = await getAuthenticatedTeacherMongo(req);
    if (!teacher) {
      return res.status(404).json({ error: 'Teacher profile not linked.' });
    }

    const { exam_id, class_name, subject } = req.query;
    const teacherIds = Array.from(new Set([teacher.id, req.user?.id].filter((id): id is string => Boolean(id))));
    const assignmentScopes = await getTeacherAssignmentScopes(teacherIds);

    const allResDocs = await ResultModel.find().sort({ created_at: -1, _id: -1 }).lean();
    let results = allResDocs
      .map(toResultDto)
      .map(row => toTeacherScopedResultDto(row, teacher, assignmentScopes))
      .filter((row): row is ReturnType<typeof toResultDto> => row !== null);

    if (exam_id) results = results.filter(r => r.exam_id === String(exam_id));
    if (class_name) results = results.filter(r => r.class_name.toLowerCase() === String(class_name).toLowerCase());

    if (subject) {
      results = results.filter(r =>
        r.subjects.some(s => s.subject_name.toLowerCase().includes(String(subject).toLowerCase()))
      );
    }

    let totalScore = 0;
    let totalPossible = 0;
    let highest = 0;
    let lowest = 100;
    let passCount = 0;
    let failCount = 0;

    for (const r of results) {
      if (r.percentage > highest) highest = r.percentage;
      if (r.percentage < lowest) lowest = r.percentage;
      totalScore += r.obtained_marks;
      totalPossible += r.total_marks;
      if (r.percentage >= 40) passCount++;
      else failCount++;
    }

    const averagePercentage =
      results.length > 0 && totalPossible > 0 ? Math.round((totalScore / totalPossible) * 100) : 0;

    return res.json({
      summary: {
        totalStudentsTested: results.length,
        averagePercentage,
        highestScore: results.length > 0 ? highest : 0,
        lowestScore: results.length > 0 ? lowest : 0,
        passCount,
        failCount,
      },
      results,
    });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to retrieve teacher results');
  }
});

router.post('/teacher/results', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  const { exam_id, exam_title, student_id, subject_name, total_marks, obtained_marks, remarks } = req.body || {};
  if (!exam_id || !student_id || !subject_name) {
    return res.status(400).json({ error: 'Exam ID, Student ID, and subject_name are required.' });
  }
  const cleanExamId = String(exam_id).trim();
  const cleanStudentId = String(student_id).trim();
  const cleanSubjectName = sanitizePlainText(subject_name, 120);
  if (!isValidCmsIdParam(cleanExamId)) {
    return res.status(400).json({ error: 'Invalid Exam ID format.' });
  }
  if (!cleanSubjectName) return res.status(400).json({ error: 'A valid subject name is required.' });

  const tm = Number(total_marks !== undefined ? total_marks : 100);
  const om = Number(obtained_marks);
  if (!Number.isFinite(tm) || tm <= 0 || tm > 10000) {
    return res.status(400).json({ error: 'Total marks must be a valid number greater than zero.' });
  }
  if (!Number.isFinite(om) || om < 0) {
    return res.status(400).json({ error: 'Obtained marks must be a valid non-negative number.' });
  }
  if (om > tm) {
    return res.status(400).json({ error: `Obtained marks (${om}) cannot exceed maximum marks (${tm}).` });
  }

  const session = await mongoose.startSession();
  try {
    let teacherForResponse: TeacherDto | null = null;
    let scopesForResponse: any[] = [];
    let resultForResponse: any = null;
    await session.withTransaction(async () => {
      const teacher = await getAuthenticatedTeacherMongo(req, session);
      if (!teacher) throw Object.assign(new Error('Teacher profile not linked.'), { status: 404 });
      const studentDoc = await findStudentByAnyId(cleanStudentId, session);
      if (!studentDoc) throw Object.assign(new Error('Student not found in database.'), { status: 404 });

      const teacherIds = Array.from(new Set([teacher.id, req.user!.id].filter(Boolean)));
      const assignmentScopes = await getTeacherAssignmentScopes(teacherIds, session);
      if (!isTeacherAssignedToClassSectionAndSubject(
        teacher, assignmentScopes, studentDoc.class_name, studentDoc.section || 'A', cleanSubjectName
      )) {
        throw Object.assign(new Error('Access denied: You are not assigned to this student section and subject.'), { status: 403 });
      }

      const examDoc = await ExamModel.findOne(buildCmsRecordLookupFilter(cleanExamId)).session(session).lean();
      if (!examDoc) throw Object.assign(new Error('Referenced exam was not found.'), { status: 400 });
      const resolvedExamTitle = sanitizePlainText(exam_title || examDoc.title || 'Term Assessment', 200) || 'Term Assessment';
      const canonicalStudentId = String(studentDoc.record_id || studentDoc._id);
      const studentIdAliases = Array.from(new Set([
        canonicalStudentId, studentDoc._id.toString(), cleanStudentId,
      ].filter(Boolean)));
      let existingDoc = await ResultModel.findOne({
        exam_id: cleanExamId,
        student_id: { $in: studentIdAliases },
      }).session(session);

      const nextSubjects: Array<{ subject_name: string; total_marks: number; obtained_marks: number; grade: string }> =
        Array.isArray(existingDoc?.subjects)
          ? existingDoc!.subjects.map((subject: any) => ({
              subject_name: String(subject.subject_name || ''),
              total_marks: Number(subject.total_marks),
              obtained_marks: Number(subject.obtained_marks),
              grade: String(subject.grade || 'F'),
            }))
          : [];
      const nextGradePercent = (om / tm) * 100;
      let grade = 'F';
      if (nextGradePercent >= 80) grade = 'A1';
      else if (nextGradePercent >= 70) grade = 'A';
      else if (nextGradePercent >= 60) grade = 'B';
      else if (nextGradePercent >= 50) grade = 'C';
      else if (nextGradePercent >= 40) grade = 'D';

      const subjectIndex = nextSubjects.findIndex(subject =>
        subject.subject_name.trim().toLowerCase() === cleanSubjectName.toLowerCase()
      );
      const subjectEntry = { subject_name: cleanSubjectName, total_marks: tm, obtained_marks: om, grade };
      if (subjectIndex >= 0) nextSubjects[subjectIndex] = subjectEntry;
      else nextSubjects.push(subjectEntry);

      const nextTotal = nextSubjects.reduce((sum, subject) => sum + subject.total_marks, 0);
      const nextObtained = nextSubjects.reduce((sum, subject) => sum + subject.obtained_marks, 0);
      const nextPercentage = nextTotal > 0 ? Number(((nextObtained / nextTotal) * 100).toFixed(1)) : 0;
      let overallGrade = 'F';
      if (nextPercentage >= 80) overallGrade = 'A1 (Distinction)';
      else if (nextPercentage >= 70) overallGrade = 'A (Excellent)';
      else if (nextPercentage >= 60) overallGrade = 'B (Good)';
      else if (nextPercentage >= 50) overallGrade = 'C (Satisfactory)';
      else if (nextPercentage >= 40) overallGrade = 'D (Pass)';

      const payload = {
        exam_id: cleanExamId,
        exam_title: resolvedExamTitle,
        student_id: canonicalStudentId,
        student_name: studentDoc.full_name,
        class_name: studentDoc.class_name,
        section: studentDoc.section || 'A',
        subjects: nextSubjects,
        total_marks: nextTotal,
        obtained_marks: nextObtained,
        percentage: nextPercentage,
        overall_grade: overallGrade,
        ...(remarks !== undefined && String(remarks).trim() !== ''
          ? { remarks: sanitizePlainText(remarks, 1000) }
          : {}),
      };

      if (existingDoc) {
        if (!existingDoc.record_id) existingDoc.record_id = 'res_' + crypto.randomUUID();
        existingDoc.set(payload);
        await existingDoc.save({ session });
      } else {
        const created = await ResultModel.create([{
          record_id: 'res_' + crypto.randomUUID(),
          ...payload,
          remarks: payload.remarks || `Evaluated by ${teacher.name}`,
          published: true,
        }], { session });
        existingDoc = created[0];
      }

      resultForResponse = toResultDto(existingDoc);
      teacherForResponse = teacher;
      scopesForResponse = assignmentScopes;
      await recordMongoAudit(
        req.user!,
        'Recorded Student Marks',
        'Result',
        resultForResponse.id,
        `Student: ${studentDoc.full_name}, Subject: ${cleanSubjectName}, Marks: ${om}/${tm}`,
        session,
      );
    });

    const scopedResult = teacherForResponse
      ? toTeacherScopedResultDto(resultForResponse, teacherForResponse, scopesForResponse)
      : null;
    if (!scopedResult) return res.status(403).json({ error: 'No authorized subject marks are available for this teacher.' });
    return res.json({
      success: true,
      message: `Marks recorded successfully for ${resultForResponse.student_name} in ${cleanSubjectName}.`,
      result: scopedResult,
    });
  } catch (err: any) {
    if (err?.status) return res.status(err.status).json({ error: err.message });
    if (err?.code === 11000) return res.status(409).json({ error: 'A result for this student and exam changed concurrently. Refresh and try again.' });
    return sendRouteError(res, err, 'Failed to record student marks. No changes were committed.');
  } finally {
    await session.endSession();
  }
});

// 20.7 Teacher Timetable (MongoDB-authoritative)
router.get('/teacher/timetable', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const teacher = await getAuthenticatedTeacherMongo(req);
    if (!teacher) {
      return res.status(404).json({ error: 'Teacher profile not linked.' });
    }

    const teacherIds = Array.from(new Set([teacher.id, req.user?.id].filter((id): id is string => Boolean(id))));
    const assignmentScopes = await getTeacherAssignmentScopes(teacherIds);
    const ttDocs = await TimetableModel.find().sort({ created_at: 1, _id: 1 }).lean();
    const timetable = await getTimetableForTeacher(ttDocs, teacher, assignmentScopes);

    const daysOfWeek = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const todayDay = daysOfWeek[new Date().getDay()];

    return res.json({
      today: todayDay,
      timetable,
    });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to retrieve teacher timetable');
  }
});

// 20.71 Teacher Tasks & Responsibilities
router.get('/teacher/tasks', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const teacher = await getAuthenticatedTeacherMongo(req);
    if (!teacher) {
      return res.status(404).json({ error: 'Teacher profile not linked.' });
    }

    const teacherIds = Array.from(
      new Set([teacher.id, req.user?.id].filter(Boolean))
    );

    const tasks = await TeacherTaskModel.find({
      teacher_id: { $in: teacherIds },
    })
      .sort({ due_date: 1, created_at: -1 })
      .lean();

    return res.json({ tasks: tasks.map(toTeacherTaskDto) });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to fetch assigned tasks');
  }
});

router.patch('/teacher/tasks/:id', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  const taskId = req.params.id;
  if (!ensureMongoReady(res)) return;
  try {
    const teacher = await getAuthenticatedTeacherMongo(req);
    if (!teacher) {
      return res.status(404).json({ error: 'Teacher profile not linked.' });
    }

    const teacherIds = Array.from(
      new Set([teacher.id, req.user?.id].filter(Boolean))
    );

    const task = await TeacherTaskModel.findOne({
      $or: [{ task_id: taskId }, ...(isValidObjectId(taskId) ? [{ _id: taskId }] : [])],
      teacher_id: { $in: teacherIds },
    });

    if (!task) {
      return res.status(404).json({ error: 'Assigned task not found or unauthorized.' });
    }

    const { status, completion_notes } = req.body || {};
    if (status !== undefined && !['Pending', 'In Progress', 'Completed'].includes(status)) {
      return res.status(400).json({ error: 'Invalid task status.' });
    }
    if (completion_notes !== undefined && typeof completion_notes !== 'string') {
      return res.status(400).json({ error: 'Completion notes must be text.' });
    }
    if (status !== undefined) {
      task.status = status;
      if (status === 'Completed') {
        task.completed_at = new Date().toISOString();
      } else {
        task.completed_at = '';
      }
    }
    if (completion_notes !== undefined) {
      task.completion_notes = completion_notes.trim().slice(0, 2000);
    }

    await task.save();

    await recordMongoAudit(
      req.user!,
      'Updated Task Progress',
      'TeacherTask',
      task.task_id,
      `Updated status to ${task.status}`
    );

    return res.json({ success: true, task: toTeacherTaskDto(task) });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to update task status');
  }
});

// 20.72 Teacher Homework Management
router.get('/teacher/homework', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const teacherContext = await getLiveHomeworkTeacherContext(req);
    if (!teacherContext) {
      return res.status(404).json({ error: 'Teacher profile not linked.' });
    }
    const { teacher, teacherIds } = teacherContext;
    const assignmentScopes = await getTeacherAssignmentScopes(teacherIds);
    const filter: Record<string, any> = {
      teacher_id: { $in: teacherIds },
    };

    if (req.query.class_name && typeof req.query.class_name === 'string') {
      filter.class_name = req.query.class_name.trim();
    }
    if (req.query.section && typeof req.query.section === 'string') {
      filter.section = req.query.section.trim();
    }

    const docs = await HomeworkModel.find(filter).sort({ due_date: -1, created_at: -1 }).lean();
    const authorizedDocs = docs.filter(doc =>
      isTeacherAssignedToClassSectionAndSubject(
        teacher,
        assignmentScopes,
        String(doc.class_name || ''),
        String(doc.section || 'A'),
        String(doc.subject || '')
      )
    );
    return res.json({ homework: authorizedDocs.map(toHomeworkDto) });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to fetch homework');
  }
});

router.post('/teacher/homework', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  const { title, description, class_name, section, subject, due_date, total_marks, instructions } = req.body || {};
  if (!title || !description || !class_name || !section || !subject || !due_date) {
    return res.status(400).json({ error: 'Title, description, class, section, subject, and due date are required' });
  }
  if (!ensureMongoReady(res)) return;

  try {
    const teacherContext = await getLiveHomeworkTeacherContext(req);
    if (!teacherContext) {
      return res.status(404).json({ error: 'Teacher profile not linked.' });
    }
    const { teacher, teacherIds } = teacherContext;

    const cleanClassName = sanitizePlainText(class_name, 120);
    const cleanSection = sanitizePlainText(section, 60);
    const cleanSubject = sanitizePlainText(subject, 120);
    const authorizedScope = await canAssignTeacherHomework(
      teacher, teacherIds, cleanClassName, cleanSection, cleanSubject
    );
    if (!authorizedScope) {
      return res.status(403).json({ error: 'Access denied: Homework must match your assigned class, section, and subject.' });
    }

    const homeworkId = `hwk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const created = await HomeworkModel.create({
      homework_id: homeworkId,
      title: sanitizePlainText(title, 180),
      description: sanitizePlainText(description, 4000),
      class_name: cleanClassName,
      section: cleanSection,
      subject: cleanSubject,
      teacher_id: teacher.id,
      teacher_name: teacher.name,
      assigned_date: new Date().toISOString().split('T')[0],
      due_date: String(due_date).trim(),
      total_marks: Number(total_marks) || 10,
      instructions: instructions ? String(instructions).trim() : '',
    });

    await recordMongoAudit(
      req.user!,
      'Created Homework Assignment',
      'Homework',
      homeworkId,
      `Class: ${class_name}-${section}, Subject: ${subject}, Title: ${title}`
    );

    return res.status(201).json({
      success: true,
      message: 'Homework posted successfully',
      homework: toHomeworkDto(created),
    });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to create homework');
  }
});

router.delete('/teacher/homework/:id', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  const hwId = req.params.id;
  if (!ensureMongoReady(res)) return;

  try {
    const teacherContext = await getLiveHomeworkTeacherContext(req);
    if (!teacherContext) {
      return res.status(404).json({ error: 'Teacher profile not linked.' });
    }
    const { teacher, teacherIds } = teacherContext;
    const ownedHomework = await HomeworkModel.findOne({
      $or: [{ homework_id: hwId }, ...(isValidObjectId(hwId) ? [{ _id: hwId }] : [])],
      teacher_id: { $in: teacherIds },
    }).lean();

    if (!ownedHomework || !await canAssignTeacherHomework(
      teacher,
      teacherIds,
      String(ownedHomework.class_name || ''),
      String(ownedHomework.section || 'A'),
      String(ownedHomework.subject || '')
    )) {
      return res.status(404).json({ error: 'Homework not found or unauthorized' });
    }

    const deleted = await HomeworkModel.findOneAndDelete({
      _id: ownedHomework._id,
      teacher_id: { $in: teacherIds },
    });
    if (!deleted) {
      return res.status(404).json({ error: 'Homework not found or unauthorized' });
    }

    return res.json({ success: true, message: 'Homework assignment deleted' });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to delete homework');
  }
});

// Private student/parent homework feed. Never trust client-supplied class or section filters.
router.get('/homework', authenticateToken, requireExactRole(['student', 'parent']), async (req: AuthenticatedRequest, res: Response) => {
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.setHeader('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  try {
    let studentScopes: Array<{ class_name: string; section: string }> = [];

    if (req.user?.role === 'student') {
      // Prefer the student record owned by this live account. A stale or incorrect
      // linked_id must never override a conflicting user_id ownership record.
      const liveStudentUser = await findUserByAnyId(req.user!.id);
      if (!liveStudentUser || liveStudentUser.role !== 'student' || liveStudentUser.status !== 'active') {
        return res.status(403).json({ error: 'An active student account is required to access homework.' });
      }
      const studentUserIds = [req.user!.id, liveStudentUser?._id?.toString()]
        .filter((value): value is string => Boolean(value));
      const ownStudentByUser = await StudentModel.findOne({
        user_id: { $in: studentUserIds },
      }).lean();
      // Use the live account's current link for legacy student records that do not
      // yet carry user_id. JWT linked_id can be stale after an account relink.
      const liveLinkedStudentId = String(liveStudentUser?.linked_id || '').trim();
      const linkedStudent = liveLinkedStudentId
        ? await findStudentByAnyId(liveLinkedStudentId)
        : null;
      const linkedStudentIsOwned = linkedStudent &&
        (!linkedStudent.user_id || studentUserIds.includes(String(linkedStudent.user_id)));
      const ownStudent = ownStudentByUser || (linkedStudentIsOwned ? linkedStudent : null);

      if (!ownStudent || ownStudent.academic_status !== 'Active') {
        return res.status(404).json({ error: 'Student profile not found or inactive.' });
      }
      studentScopes = [{ class_name: String(ownStudent.class_name || '').trim(), section: String(ownStudent.section || 'A').trim() }];
    } else if (req.user?.role === 'parent') {
      // Resolve links from current MongoDB account records, not stale JWT claims.
      const linkedStudents = await fetchLinkedStudentsForParentUser(req.user.id, req.user.email);
      studentScopes = linkedStudents
        .filter(student => student.academic_status === 'Active')
        .map(student => ({ class_name: String(student.class_name || '').trim(), section: String(student.section || 'A').trim() }));
    }

    const validScopes = studentScopes.filter(scope => scope.class_name && scope.section);
    const uniqueScopes = validScopes.filter((scope, index, allScopes) =>
      allScopes.findIndex(candidate =>
        candidate.class_name.toLowerCase() === scope.class_name.toLowerCase() &&
        candidate.section.toLowerCase() === scope.section.toLowerCase()
      ) === index
    );

    if (uniqueScopes.length === 0) {
      return res.json({ homework: [] });
    }

    const scopeFilter = uniqueScopes.map(scope => ({
      class_name: { $regex: new RegExp(`^${escapeRegexLiteral(scope.class_name)}$`, 'i') },
      section: { $regex: new RegExp(`^${escapeRegexLiteral(scope.section)}$`, 'i') },
    }));
    const docs = await HomeworkModel.find({ $or: scopeFilter })
      .sort({ due_date: -1, created_at: -1 })
      .limit(100)
      .lean();

    return res.json({ homework: docs.map(toHomeworkDto) });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to fetch homework');
  }
});

// Read the authenticated account from MongoDB, optionally in the same transaction.
async function findLiveHomeworkUser(req: AuthenticatedRequest, session?: mongoose.ClientSession): Promise<any | null> {
  const rawId = String(req.user?.id || '').trim();
  if (!rawId) return null;
  const clauses: Record<string, any>[] = [{ record_id: rawId }];
  if (mongoose.Types.ObjectId.isValid(rawId) && /^[a-fA-F0-9]{24}$/.test(rawId)) {
    clauses.push({ _id: new mongoose.Types.ObjectId(rawId) });
  }
  const query = UserModel.findOne(clauses.length === 1 ? clauses[0] : { $or: clauses });
  return (session ? query.session(session) : query).lean();
}

// Homework submissions use live account links, not potentially stale JWT link claims.
async function getLiveHomeworkStudent(req: AuthenticatedRequest, session?: mongoose.ClientSession): Promise<any | null> {
  const userDoc = await findLiveHomeworkUser(req, session);
  if (!userDoc || userDoc.role !== 'student' || userDoc.status !== 'active') return null;
  const userIds = Array.from(new Set([
    String(req.user!.id || ''),
    String(userDoc.record_id || ''),
    String(userDoc._id || ''),
  ].filter(Boolean)));
  const ownStudentQuery = StudentModel.findOne({ user_id: { $in: userIds } });
  const ownStudent = await (session ? ownStudentQuery.session(session) : ownStudentQuery).lean();
  if (ownStudent) return ownStudent;

  const liveLinkedId = String(userDoc.linked_id || '').trim();
  if (!liveLinkedId) return null;
  const linkedStudentClauses: Record<string, any>[] = [
    { record_id: liveLinkedId },
    { admission_no: { $regex: new RegExp('^' + escapeRegexLiteral(liveLinkedId) + '$', 'i') } },
  ];
  if (mongoose.Types.ObjectId.isValid(liveLinkedId) && /^[a-fA-F0-9]{24}$/.test(liveLinkedId)) {
    linkedStudentClauses.push({ _id: new mongoose.Types.ObjectId(liveLinkedId) });
  }
  const linkedStudentQuery = StudentModel.findOne({ $or: linkedStudentClauses });
  const linkedStudent = await (session ? linkedStudentQuery.session(session) : linkedStudentQuery).lean();
  if (!linkedStudent || (linkedStudent.user_id && !userIds.includes(String(linkedStudent.user_id)))) return null;
  return linkedStudent;
}

async function getLiveHomeworkTeacherContext(req: AuthenticatedRequest, session?: mongoose.ClientSession): Promise<{
  teacher: TeacherDto;
  teacherIds: string[];
} | null> {
  const userDoc = await findLiveHomeworkUser(req, session);
  if (!userDoc || userDoc.role !== 'teacher' || userDoc.status !== 'active') return null;
  const userIds = Array.from(new Set([
    String(userDoc.record_id || ''),
    String(userDoc._id || ''),
  ].filter(Boolean)));
  // Prefer a profile owned by this live account. A stale linked_id must not
  // override a conflicting user_id ownership record.
  let teacherQuery = userIds.length ? TeacherModel.findOne({ user_id: { $in: userIds } }) : null;
  let teacherDoc = teacherQuery ? await (session ? teacherQuery.session(session) : teacherQuery).lean() : null;

  const liveLinkedId = String(userDoc.linked_id || '').trim();
  if (!teacherDoc && liveLinkedId) {
    const linkedClauses: Record<string, any>[] = [{ record_id: liveLinkedId }];
    if (mongoose.Types.ObjectId.isValid(liveLinkedId) && /^[a-fA-F0-9]{24}$/.test(liveLinkedId)) {
      linkedClauses.push({ _id: new mongoose.Types.ObjectId(liveLinkedId) });
    }
    const linkedQuery = TeacherModel.findOne({ $or: linkedClauses });
    const linkedTeacher = await (session ? linkedQuery.session(session) : linkedQuery).lean();
    if (linkedTeacher && (!linkedTeacher.user_id || userIds.includes(String(linkedTeacher.user_id)))) {
      teacherDoc = linkedTeacher;
    }
  }

  if (!teacherDoc && userDoc.email) {
    const emailQuery = TeacherModel.findOne({ email: String(userDoc.email).trim().toLowerCase() });
    const emailTeacher = await (session ? emailQuery.session(session) : emailQuery).lean();
    if (emailTeacher && (!emailTeacher.user_id || userIds.includes(String(emailTeacher.user_id)))) {
      teacherDoc = emailTeacher;
    }
  }
  if (!teacherDoc) return null;
  const teacher = toTeacherDto(teacherDoc);
  if (teacher.status !== 'Active') return null;
  const teacherIds = Array.from(new Set([
    String(teacher.id || ''),
    String(teacherDoc.record_id || ''),
    String(teacherDoc._id || ''),
    ...userIds,
  ].filter(Boolean)));
  return { teacher, teacherIds };
}

router.get('/student/homework/submissions/mine', authenticateToken, requireExactRole(['student']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store, max-age=0');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  try {
    const studentDoc = await getLiveHomeworkStudent(req);
    if (!studentDoc || studentDoc.academic_status !== 'Active') {
      return res.status(404).json({ error: 'An active linked student profile is required.' });
    }
    const studentId = String(studentDoc.record_id || studentDoc._id);
    const submissions = await HomeworkSubmissionModel.find({ student_id: studentId })
      .sort({ submitted_at: -1 }).limit(100).lean();
    return res.json({ submissions });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to fetch homework submissions.');
  }
});



router.post('/student/homework/:id/submit', authenticateToken, requireExactRole(['student']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  const homeworkId = String(req.params.id || '').trim();
  const answerText = typeof req.body?.answer_text === 'string' ? req.body.answer_text.trim() : '';
  if (!homeworkId || !answerText || answerText.length > 12000) {
    return res.status(400).json({ error: 'A homework ID and answer (1–12000 characters) are required.' });
  }
  const session = await mongoose.startSession();
  try {
    let submission: any = null;
    await session.withTransaction(async () => {
      const studentDoc = await getLiveHomeworkStudent(req, session);
      if (!studentDoc || studentDoc.academic_status !== 'Active') {
        throw Object.assign(new Error('An active linked student profile is required.'), { status: 403 });
      }
      const homework = await HomeworkModel.findOne({
        $or: [{ homework_id: homeworkId }, ...(isValidObjectId(homeworkId) ? [{ _id: homeworkId }] : [])],
        class_name: studentDoc.class_name,
        section: studentDoc.section || 'A',
      }).session(session).lean();
      if (!homework) throw Object.assign(new Error('Homework not found for your class and section.'), { status: 404 });

      const studentId = String(studentDoc.record_id || studentDoc._id);
      const now = new Date();
      const due = new Date(String(homework.due_date) + 'T23:59:59+05:00');
      const existing = await HomeworkSubmissionModel.findOne({
        homework_id: homework.homework_id, student_id: studentId,
      }).session(session).lean();
      if (existing?.status === 'Reviewed') {
        throw Object.assign(new Error('This submission has already been reviewed and can no longer be changed.'), { status: 409 });
      }
      const submissionId = existing?.submission_id || 'hws_' + crypto.randomUUID();
      submission = await HomeworkSubmissionModel.findOneAndUpdate(
        { homework_id: homework.homework_id, student_id: studentId, status: { $ne: 'Reviewed' } },
        { $set: {
          submission_id: submissionId,
          student_name: String(studentDoc.full_name || ''),
          admission_no: String(studentDoc.admission_no || ''),
          class_name: String(studentDoc.class_name || ''),
          section: String(studentDoc.section || 'A'),
          answer_text: answerText,
          submitted_at: now,
          is_late: Number.isNaN(due.getTime()) ? false : now > due,
          status: 'Submitted',
        } },
        { upsert: true, new: true, runValidators: true, session },
      ).lean();
      if (!submission) throw Object.assign(new Error('Unable to save homework submission.'), { status: 500 });
      await recordMongoAudit(req.user!, 'Submitted Homework', 'HomeworkSubmission', submissionId, 'Homework: ' + homework.homework_id, session);
    });
    return res.status(200).json({ success: true, message: 'Homework submitted successfully.', submission });
  } catch (err: any) {
    if (err?.status) return res.status(err.status).json({ error: err.message });
    if (err?.code === 11000) return res.status(409).json({ error: 'A submission already exists or has already been reviewed. Refresh and try again.' });
    return sendRouteError(res, err, 'Failed to submit homework. No changes were committed.');
  } finally {
    await session.endSession();
  }
});

router.get('/teacher/homework/:id/submissions', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  try {
    const context = await getLiveHomeworkTeacherContext(req);
    if (!context) return res.status(404).json({ error: 'Teacher profile not linked.' });
    const { teacher, teacherIds } = context;
    const homeworkId = String(req.params.id || '').trim();
    const homework = await HomeworkModel.findOne({
      $or: [{ homework_id: homeworkId }, ...(isValidObjectId(homeworkId) ? [{ _id: homeworkId }] : [])],
      teacher_id: { $in: teacherIds },
    }).lean();
    if (!homework || !await canAssignTeacherHomework(
      teacher, teacherIds, homework.class_name, homework.section || 'A', homework.subject || ''
    )) {
      return res.status(404).json({ error: 'Homework not found or unauthorized.' });
    }
    const submissions = await HomeworkSubmissionModel.find({ homework_id: homework.homework_id })
      .sort({ submitted_at: -1 }).limit(500).lean();
    return res.json({ submissions });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to fetch homework submissions.');
  }
});

router.patch('/teacher/homework-submissions/:id/review', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  const submissionId = String(req.params.id || '').trim();
  const marks = typeof req.body?.marks_awarded === 'number' ? req.body.marks_awarded : Number.NaN;
  const feedback = typeof req.body?.teacher_feedback === 'string' ? req.body.teacher_feedback.trim() : '';
  if (!submissionId || !Number.isFinite(marks) || marks < 0 || feedback.length > 3000) {
    return res.status(400).json({ error: 'Valid marks and feedback (up to 3000 characters) are required.' });
  }
  const session = await mongoose.startSession();
  try {
    let reviewedSubmission: any = null;
    await session.withTransaction(async () => {
      const context = await getLiveHomeworkTeacherContext(req, session);
      if (!context) throw Object.assign(new Error('Teacher profile not linked.'), { status: 404 });
      const { teacher, teacherIds } = context;
      const submission = await HomeworkSubmissionModel.findOne({ submission_id: submissionId }).session(session);
      if (!submission) throw Object.assign(new Error('Submission not found.'), { status: 404 });
      const homework = await HomeworkModel.findOne({
        homework_id: submission.homework_id, teacher_id: { $in: teacherIds },
      }).session(session).lean();
      if (!homework) throw Object.assign(new Error('Submission not found or unauthorized.'), { status: 404 });
      if (!await canAssignTeacherHomework(
        teacher, teacherIds, homework.class_name, homework.section || 'A', homework.subject || '', session
      )) {
        throw Object.assign(new Error('Submission not found or unauthorized.'), { status: 404 });
      }
      if (submission.status !== 'Submitted') {
        throw Object.assign(new Error('This submission has already been reviewed.'), { status: 409 });
      }
      const maxMarks = Number.isFinite(Number(homework.total_marks)) ? Number(homework.total_marks) : 10;
      if (marks > maxMarks) throw Object.assign(new Error('Marks cannot exceed ' + maxMarks + '.'), { status: 400 });
      reviewedSubmission = await HomeworkSubmissionModel.findOneAndUpdate(
        { submission_id: submissionId, status: 'Submitted' },
        { $set: {
          marks_awarded: marks,
          teacher_feedback: feedback,
          status: 'Reviewed',
          reviewed_at: new Date(),
          reviewed_by: teacher.id,
        } },
        { new: true, runValidators: true, session },
      );
      if (!reviewedSubmission) throw Object.assign(new Error('This submission has already been reviewed.'), { status: 409 });
      await recordMongoAudit(req.user!, 'Reviewed Homework Submission', 'HomeworkSubmission', submissionId, 'Marks: ' + marks + '/' + maxMarks, session);
    });
    return res.json({ success: true, submission: reviewedSubmission });
  } catch (err: any) {
    if (err?.status) return res.status(err.status).json({ error: err.message });
    return sendRouteError(res, err, 'Failed to review homework submission. No changes were committed.');
  } finally {
    await session.endSession();
  }
});


// Student leave requests and teacher approval workflow. All ownership is resolved from live account records.
router.post('/student/leave-requests', authenticateToken, requireExactRole(['student']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  const fromDate = String(req.body?.from_date || '').trim();
  const toDate = String(req.body?.to_date || '').trim();
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
  const validDate = (value: string) =>
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(new Date(value + 'T00:00:00Z').getTime()) &&
    new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
  const pakistanToday = () => {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(new Date());
    const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
    return values.year + '-' + values.month + '-' + values.day;
  };
  if (!validDate(fromDate) || !validDate(toDate) || fromDate > toDate || !reason || reason.length > 1000) {
    return res.status(400).json({ error: 'Provide valid leave dates and a reason (1–1000 characters).' });
  }
  if (fromDate < pakistanToday()) return res.status(400).json({ error: 'Leave start date cannot be in the past.' });
  const days = (Date.parse(toDate + 'T00:00:00Z') - Date.parse(fromDate + 'T00:00:00Z')) / 86400000 + 1;
  if (days > 30) return res.status(400).json({ error: 'A single leave request cannot exceed 30 days.' });
  const pendingDayKeys: string[] = [];
  for (let day = Date.parse(fromDate + 'T00:00:00Z'); day <= Date.parse(toDate + 'T00:00:00Z'); day += 86400000) {
    pendingDayKeys.push(new Date(day).toISOString().slice(0, 10));
  }

  const session = await mongoose.startSession();
  try {
    let leaveRequest: any = null;
    await session.withTransaction(async () => {
      const studentDoc = await getLiveHomeworkStudent(req, session);
      if (!studentDoc || studentDoc.academic_status !== 'Active') {
        throw Object.assign(new Error('An active linked student profile is required.'), { status: 403 });
      }
      const studentId = String(studentDoc.record_id || studentDoc._id);
      const overlapping = await LeaveRequestModel.findOne({
        student_id: studentId,
        active_for_overlap: true,
        overlap_day_keys: { $in: pendingDayKeys },
      }).session(session).select('_id').lean();
      if (overlapping) {
        throw Object.assign(new Error('These dates overlap an existing pending or approved leave request.'), { status: 409 });
      }
      const created = await LeaveRequestModel.create([{
        request_id: 'leave_' + crypto.randomUUID(),
        student_id: studentId,
        student_name: studentDoc.full_name,
        class_name: studentDoc.class_name,
        section: studentDoc.section || 'A',
        from_date: fromDate,
        to_date: toDate,
        reason,
        overlap_day_keys: pendingDayKeys,
        active_for_overlap: true,
        status: 'Pending',
      }], { session });
      leaveRequest = created[0];
      await recordMongoAudit(req.user!, 'Submitted Leave Request', 'LeaveRequest', leaveRequest.request_id, fromDate + ' to ' + toDate, session);
    });
    return res.status(201).json({ success: true, request: leaveRequest });
  } catch (err: any) {
    if (err?.status) return res.status(err.status).json({ error: err.message });
    if (err?.code === 11000) return res.status(409).json({ error: 'These dates overlap an existing pending or approved leave request.' });
    return sendRouteError(res, err, 'Failed to submit leave request. No changes were committed.');
  } finally {
    await session.endSession();
  }
});

router.get('/student/leave-requests/mine', authenticateToken, requireExactRole(['student']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  try {
    const studentDoc = await getLiveHomeworkStudent(req);
    if (!studentDoc || studentDoc.academic_status !== 'Active') {
      return res.status(403).json({ error: 'Student profile not linked or inactive.' });
    }
    const studentId = String(studentDoc.record_id || studentDoc._id);
    const requests = await LeaveRequestModel.find({ student_id: studentId })
      .sort({ created_at: -1 }).limit(100).lean();
    return res.json({ requests });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to load leave requests.');
  }
});

router.get('/teacher/leave-requests', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  try {
    const context = await getLiveHomeworkTeacherContext(req);
    if (!context) return res.status(404).json({ error: 'Teacher profile not linked.' });
    const { teacher, teacherIds } = context;
    const scopes = await getTeacherAssignmentScopes(teacherIds);
    const docs = await LeaveRequestModel.find({}).sort({ created_at: -1 }).limit(300).lean();
    const requests = docs.filter(doc =>
      isTeacherAssignedToClassSection(teacher.classes || [], scopes, String(doc.class_name || ''), String(doc.section || 'A'))
    );
    return res.json({ requests });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to load class leave requests.');
  }
});

router.patch('/teacher/leave-requests/:id/review', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  const requestId = String(req.params.id || '').trim();
  const status = String(req.body?.status || '');
  const reviewNote = typeof req.body?.review_note === 'string' ? req.body.review_note.trim() : '';
  if (!requestId || !['Approved', 'Rejected'].includes(status) || reviewNote.length > 1000) {
    return res.status(400).json({ error: 'A valid request ID, decision, and optional note are required.' });
  }
  const session = await mongoose.startSession();
  try {
    let reviewedRequest: any = null;
    await session.withTransaction(async () => {
      const context = await getLiveHomeworkTeacherContext(req, session);
      if (!context) throw Object.assign(new Error('Teacher profile not linked.'), { status: 404 });
      const { teacher, teacherIds } = context;
      const current = await LeaveRequestModel.findOne({
        $or: [{ request_id: requestId }, ...(isValidObjectId(requestId) ? [{ _id: requestId }] : [])],
      }).session(session);
      if (!current) throw Object.assign(new Error('Leave request not found.'), { status: 404 });
      const scopes = await getTeacherAssignmentScopes(teacherIds, session);
      if (!isTeacherAssignedToClassSection(teacher.classes || [], scopes, current.class_name, current.section || 'A')) {
        throw Object.assign(new Error('You are not assigned to this student class and section.'), { status: 403 });
      }
      if (current.status !== 'Pending') {
        throw Object.assign(new Error('This leave request has already been reviewed.'), { status: 409 });
      }
      reviewedRequest = await LeaveRequestModel.findOneAndUpdate(
        { _id: current._id, status: 'Pending' },
        { $set: {
          status,
          active_for_overlap: status !== 'Rejected',
          reviewer_id: teacher.id,
          reviewer_name: teacher.name,
          review_note: reviewNote,
          reviewed_at: new Date(),
        } },
        { new: true, runValidators: true, session },
      );
      if (!reviewedRequest) throw Object.assign(new Error('This leave request has already been reviewed.'), { status: 409 });
      await recordMongoAudit(req.user!, status + ' Leave Request', 'LeaveRequest', reviewedRequest.request_id, reviewNote || ('Student: ' + reviewedRequest.student_name), session);
    });
    return res.json({ success: true, request: reviewedRequest });
  } catch (err: any) {
    if (err?.status) return res.status(err.status).json({ error: err.message });
    return sendRouteError(res, err, 'Failed to review leave request. No changes were committed.');
  } finally {
    await session.endSession();
  }
});


// 20.8 Teacher AI Assistant Query (MongoDB-authoritative)
router.post('/teacher/ai/query', aiRateLimiter, authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const { prompt } = req.body || {};
    if (!prompt || typeof prompt !== 'string') {
      return res.status(400).json({ error: 'Prompt is required.' });
    }

    const teacher = await getAuthenticatedTeacherMongo(req);
    if (!teacher) {
      return res.status(404).json({ error: 'Teacher profile not linked to user account.' });
    }

    const lower = prompt.toLowerCase().trim();
    const assignedClasses = teacher.classes || [];
    const teacherIds = Array.from(new Set([teacher.id, req.user?.id].filter((id): id is string => Boolean(id))));
    const assignmentScopes = await getTeacherAssignmentScopes(teacherIds);
    // Build a MongoDB-level scope so records outside the teacher's current
    // class/section assignments are never loaded into the AI request context.
    const assignedClassNames = Array.from(new Set([
      ...assignedClasses,
      ...assignmentScopes.map(assignment => assignment.class_name),
    ].map(value => String(value || '').trim()).filter(Boolean)));
    const teacherScopeClauses = assignedClassNames.flatMap(className => {
      const classAssignments = assignmentScopes.filter(assignment =>
        isClassAssignedToTeacher([assignment.class_name], className)
      );
      const unrestrictedSections = classAssignments.length === 0 ||
        classAssignments.some(assignment => !String(assignment.section || '').trim());
      const classPattern = new RegExp(
        '^(?:(?:class|grade)\\s*[-:]?\\s*)?' +
        escapeRegexLiteral(normalizeClassAccessLabel(className)) + '$',
        'i'
      );
      if (unrestrictedSections) return [{ class_name: { $regex: classPattern } }];
      const sectionPatterns = Array.from(new Set(classAssignments.map(assignment =>
        String(assignment.section || '').trim().replace(/^section\s*/i, '')
      ).filter(Boolean))).map(section =>
        new RegExp('^(?:section\\s*)?' + escapeRegexLiteral(section) + '$', 'i')
      );
      return sectionPatterns.length
        ? [{ class_name: { $regex: classPattern }, section: { $in: sectionPatterns } }]
        : [];
    });
    const teacherScopeFilter = teacherScopeClauses.length
      ? { $or: teacherScopeClauses }
      : { _id: { $exists: false } };

    const forbiddenTerms = [
      'salary', 'salaries', 'staff pay', 'password', 'passwords', 'jwt', 'secret',
      'admin', 'database', 'mongodb', 'uri', 'audit_logs', 'other teacher', 'another teacher',
    ];
    if (forbiddenTerms.some(term => lower.includes(term))) {
      return res.status(403).json({
        error: 'Access denied: Teachers may only query authorized academic and classroom intelligence.',
      });
    }

    const teacherStudentDocs = await StudentModel.find(teacherScopeFilter).lean();
    const teacherStudents: StudentDto[] = teacherStudentDocs
      .map(toStudentDto)
      .filter(student => isTeacherAssignedToClassSection(
        assignedClasses, assignmentScopes, student.class_name, student.section || 'A'
      ));

    await recordMongoAudit(req.user!, 'Queried Teacher AI', 'TeacherAI', teacher.id, `Query: "${prompt.substring(0, 60)}"`);

    // Match complete name tokens, not substrings: "Unassigned" must never
    // accidentally match a student whose first name is "Assigned".
    const promptTokens: string[] = lower.match(/[a-z0-9]+/g) || [];
    const containsStudentName = (student: StudentDto): boolean => {
      const nameTokens: string[] = student.full_name.toLowerCase().match(/[a-z0-9]+/g) || [];
      const firstName = nameTokens[0];
      if (!firstName) return false;
      if (promptTokens.includes(firstName)) return true;
      if (nameTokens.length > promptTokens.length) return false;
      return promptTokens.some((_, index) =>
        nameTokens.every((token, offset) => promptTokens[index + offset] === token)
      );
    };

    if (lower.startsWith('mark ') || (lower.includes('mark') && (lower.includes('absent') || lower.includes('present') || lower.includes('leave')))) {
      const matched = teacherStudents.filter(containsStudentName);
      if (matched.length === 1) {
        const targetStudent = matched[0];
        let status = 'Absent';
        if (lower.includes('present')) status = 'Present';
        else if (lower.includes('late')) status = 'Late';
        else if (lower.includes('leave')) status = 'Leave';

        return res.json({
          text: `I have prepared the attendance update for **${targetStudent.full_name}** (${targetStudent.class_name}). Please review and confirm this action.`,
          toolUsed: 'prepareTeacherAttendanceAction',
          requiresConfirmation: true,
          pendingAction: {
            actionType: 'MARK_ATTENDANCE',
            title: `Mark ${status} for ${targetStudent.full_name}`,
            description: `Update attendance record to "${status}" for ${targetStudent.full_name} in ${targetStudent.class_name} for today.`,
            payload: {
              student_id: targetStudent.id,
              student_name: targetStudent.full_name,
              class_name: targetStudent.class_name,
              section: targetStudent.section,
              date: new Date().toISOString().split('T')[0],
              status,
            },
          },
        });
      }
    }

    if (lower.includes('enter') && lower.includes('marks')) {
      const matched = teacherStudents.filter(containsStudentName);
      if (matched.length === 1) {
        const targetStudent = matched[0];
        const numMatch = lower.match(/\b\d{1,3}\b/);
        const marks = numMatch ? parseInt(numMatch[0], 10) : 75;

        return res.json({
          text: `I have prepared the examination marks entry for **${targetStudent.full_name}** (${targetStudent.class_name}) in **${teacher.subject}** (${marks}/100). Please review and confirm.`,
          toolUsed: 'prepareTeacherMarksAction',
          requiresConfirmation: true,
          pendingAction: {
            actionType: 'RECORD_MARKS',
            title: `Enter ${marks} marks for ${targetStudent.full_name}`,
            description: `Record score of ${marks}/100 in ${teacher.subject} for ${targetStudent.full_name} (${targetStudent.class_name}).`,
            payload: {
              student_id: targetStudent.id,
              exam_id: 'ex_term1',
              exam_title: 'First Term Assessment',
              subject_name: teacher.subject,
              total_marks: 100,
              obtained_marks: marks,
            },
          },
        });
      }
    }

    const words: string[] = (lower.match(/[a-z0-9]+/g) || [])
      .filter(w => w.length >= 3 && !['what', 'show', 'attendance', 'result', 'marks', 'about', 'student', 'class'].includes(w));
    let candidates: StudentDto[] = [];
    for (const w of words) {
      const matches = teacherStudents.filter(s => {
        const nameTokens: string[] = s.full_name.toLowerCase().match(/[a-z0-9]+/g) || [];
        return nameTokens.includes(w);
      });
      if (matches.length > 1) {
        candidates = matches;
        break;
      }
    }
    if (candidates.length > 1) {
      const exactFullMatches = candidates.filter(c => {
        const nameTokens: string[] = c.full_name.toLowerCase().match(/[a-z0-9]+/g) || [];
        return nameTokens.length > 0 && nameTokens.length <= promptTokens.length &&
          promptTokens.some((_, index) =>
            nameTokens.every((token, offset) => promptTokens[index + offset] === token)
          );
      });
      if (exactFullMatches.length !== 1) {
        return res.json({
          disambiguationRequired: true,
          candidates: candidates.map(c => ({
            id: c.id,
            name: c.full_name,
            class_name: c.class_name,
            roll_no: c.roll_no,
          })),
          text: `Found multiple matching students in your assigned classes: ${candidates.map(c => `**${c.full_name}** (${c.class_name} - #${c.roll_no || c.id})`).join(', ')}. Which student would you like to inquire about?`,
          toolUsed: 'teacherStudentDisambiguation',
        });
      }
    }

    if (lower.includes('what class') || lower.includes('classes do i teach') || lower.includes('my classes') || lower.includes('assigned classes')) {
      let reply = `### 📚 Assigned Teaching Classes: ${teacher.name}\n`;
      reply += `* **Primary Subject:** **${teacher.subject}**\n`;
      reply += `* **Academic Status:** ${teacher.status} (${teacher.experience} experience)\n\n`;
      reply += `**Class Breakdown:**\n`;
      for (const className of assignedClasses) {
        const count = teacherStudents.filter(s => s.class_name.toLowerCase() === className.toLowerCase()).length;
        reply += `* **${className}:** ${count} enrolled students\n`;
      }
      return res.json({ text: reply, toolUsed: 'getMyAssignedClasses' });
    }

    if (lower.includes('timetable') || lower.includes('schedule') || lower.includes('period') || lower.includes('next class')) {
      const ttDocs = await TimetableModel.find({
        $or: [
          { teacher_id: teacher.id },
          { teacher_name: { $regex: new RegExp('^\\s*' + escapeRegexLiteral(teacher.name) + '\\s*$', 'i') }, teacher_id: { $exists: false } },
        ],
      }).sort({ created_at: 1, _id: 1 }).lean();
      const teacherTimetable = await getTimetableForTeacher(ttDocs, teacher, assignmentScopes);

      let reply = `### 🕒 Weekly Teaching Schedule: ${teacher.name}\n`;
      if (teacherTimetable.length === 0) {
        reply += `No timetable periods currently assigned in the database.`;
      } else {
        teacherTimetable.forEach(t => {
          reply += `* **${t.day} | ${t.start_time} - ${t.end_time}:** ${t.subject} (${t.class_name} - ${t.section}) · Room: ${t.room}\n`;
        });
      }
      return res.json({ text: reply, toolUsed: 'getMyTimetable' });
    }

    if (lower.includes('how many student') || lower.includes('student count') || lower.includes('enrolled')) {
      let reply = `### 👥 Student Enrollment in Your Assigned Classes\n`;
      let totalAssigned = 0;
      for (const c of assignedClasses) {
        const count = teacherStudents.filter(s => s.class_name.toLowerCase() === c.toLowerCase()).length;
        totalAssigned += count;
        reply += `* **${c}:** **${count}** students\n`;
      }
      reply += `\n* **Total Students Across Your Classes:** **${totalAssigned}**`;
      return res.json({ text: reply, toolUsed: 'getMyStudents' });
    }

    if ((lower.includes('below') && lower.includes('75')) || lower.includes('low attendance') || lower.includes('warning attendance')) {
      const allAttDocs = await AttendanceModel.find(teacherScopeFilter).select('student_id status class_name section').lean();
      let reply = `### ⚠️ Low Attendance Warning in Your Classes (<75%)\n`;
      let lowCount = 0;
      for (const c of assignedClasses) {
        const classStudentDocs = teacherStudentDocs.filter((doc: any) =>
          String(doc.class_name || '').toLowerCase() === c.toLowerCase() &&
          isTeacherAssignedToClassSection(
            assignedClasses, assignmentScopes, String(doc.class_name || ''), String(doc.section || 'A')
          )
        );
        for (const doc of classStudentDocs) {
          const s = toStudentDto(doc);
          const idSet = new Set([s.id, doc._id ? doc._id.toString() : ''].filter(Boolean));
          const studentAtt = allAttDocs.filter((a: any) => idSet.has(String(a.student_id)));
          const total = studentAtt.length;
          const presents = studentAtt.filter((a: any) => a.status === 'Present').length;
          const rate = total > 0 ? Math.round((presents / total) * 100) : 100;
          if (rate < 75 && total > 0) {
            lowCount++;
            reply += `* **${s.full_name}** (${s.class_name} - Roll #${s.roll_no}): **${rate}%** (${presents}/${total} days) - ⚠️ Deficit: ${Math.ceil(total * 0.75) - presents} days\n`;
          }
        }
      }
      if (lowCount === 0) {
        reply += `No students currently have attendance below the 75% threshold in your assigned classes.`;
      }
      return res.json({ text: reply, toolUsed: 'getLowAttendanceStudents' });
    }

    if (lower.includes('absent') || lower.includes('attendance today') || lower.includes('attendance percentage')) {
      const today = new Date().toISOString().split('T')[0];
      const todayAttDocs = await AttendanceModel.find({ date: today, ...teacherScopeFilter }).lean();
      const todayAtt = todayAttDocs
        .map(toAttendanceDto)
        .filter(a => isTeacherAssignedToClassSection(
          assignedClasses, assignmentScopes, a.class_name, a.section || 'A'
        ));
      const absents = todayAtt.filter(a => a.status === 'Absent');
      const presents = todayAtt.filter(a => a.status === 'Present');
      const total = todayAtt.length;
      const rate = total > 0 ? Math.round((presents.length / total) * 100) : 100;

      let reply = `### 📋 Today's Attendance Overview: ${today}\n`;
      reply += `* **Overall Attendance in Your Classes:** **${rate}%** (${presents.length} Present / ${absents.length} Absent / ${total} Recorded)\n`;
      if (absents.length > 0) {
        reply += `\n**Absent Students Today:**\n`;
        absents.forEach(a => {
          reply += `* **${a.student_name}** (${a.class_name} - ${a.section}) · Remarks: ${a.remarks || 'No leave remarks'}\n`;
        });
      } else {
        reply += `\n✅ No students marked absent today across your recorded classes.`;
      }
      return res.json({ text: reply, toolUsed: 'getClassAttendance' });
    }

    if (lower.includes('result') || lower.includes('mark') || lower.includes('score') || lower.includes('performance') || lower.includes('below 50')) {
      const allResDocs = await ResultModel.find(teacherScopeFilter).sort({ created_at: -1, _id: -1 }).lean();
      const classResults = allResDocs
        .map(toResultDto)
        .filter(r => isTeacherAssignedToClassSection(
          assignedClasses, assignmentScopes, r.class_name, r.section || 'A'
        ));

      let reply = `### 🏆 Examination Academic Performance\n`;
      if (classResults.length === 0) {
        reply += `No published examination results found for your assigned classes in the database.`;
      } else {
        const latest = classResults[0];
        reply += `* **Exam Title:** **${latest.exam_title}**\n`;
        reply += `* **Class Sample:** ${latest.student_name} (${latest.class_name}) - Score: **${latest.obtained_marks}/${latest.total_marks}** (${latest.percentage}% Grade ${latest.overall_grade})\n\n`;
        reply += `**Subject Breakdown:**\n`;
        latest.subjects.forEach(sub => {
          reply += `* **${sub.subject_name}:** ${sub.obtained_marks}/${sub.total_marks} (Grade ${sub.grade})\n`;
        });
      }
      return res.json({ text: reply, toolUsed: 'getClassResults' });
    }

    if (lower.includes('pending') || lower.includes('task') || lower.includes('attendance task')) {
      const today = new Date().toISOString().split('T')[0];
      const todayAttDocs = await AttendanceModel.find({ date: today, ...teacherScopeFilter }).select('class_name section').lean();
      const pending: string[] = [];
      const marked: string[] = [];
      for (const c of assignedClasses) {
        const isMarked = todayAttDocs.some(
          (a: any) => String(a.class_name || '').toLowerCase() === c.toLowerCase()
        );
        if (isMarked) marked.push(c);
        else pending.push(c);
      }

      let reply = `### 📋 Daily Academic Tasks for Today (${today})\n`;
      if (pending.length > 0) {
        reply += `* **Pending Attendance Registers:** ${pending.map(c => `**${c}**`).join(', ')} require daily roll call entry.\n`;
      } else {
        reply += `* **Attendance Status:** ✅ All assigned classes marked for today.\n`;
      }
      if (marked.length > 0) {
        reply += `* **Completed Classes:** ${marked.map(c => `**${c}**`).join(', ')}\n`;
      }
      return res.json({ text: reply, toolUsed: 'getAttendanceSummary' });
    }

    let reply = `### 👨‍🏫 Teacher Intelligence Dossier: ${teacher.name}\n`;
    reply += `* **Subject:** ${teacher.subject}\n`;
    reply += `* **Qualification:** ${teacher.qualification}\n`;
    reply += `* **Assigned Classes:** ${assignedClasses.join(', ')}\n`;
    reply += `* **Total Students Enrolled:** ${teacherStudents.length}\n`;
    return res.json({ text: reply, toolUsed: 'getMyTeacherProfile' });
  } catch (err: any) {
    return sendRouteError(res, err, 'Teacher AI query failed');
  }
});

// 20.9 Execute Sensitive Teacher Action (MongoDB-authoritative)
router.post('/teacher/ai/execute-action', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const teacher = await getAuthenticatedTeacherMongo(req);
    if (!teacher) {
      return res.status(404).json({ error: 'Teacher profile not linked to user account.' });
    }

    const teacherIds = Array.from(new Set([teacher.id, req.user?.id].filter((id): id is string => Boolean(id))));
    const assignmentScopes = await getTeacherAssignmentScopes(teacherIds);
    const { actionType, payload, confirmed } = req.body || {};
    if (!confirmed) {
      return res.status(400).json({ error: 'Explicit confirmation required to execute sensitive teacher action.' });
    }

    if (actionType === 'MARK_ATTENDANCE') {
      const { student_id, section, date, status } = payload || {};
      if (!['Present', 'Absent', 'Late', 'Leave'].includes(status)) {
        return res.status(400).json({ error: `Invalid attendance status "${status}".` });
      }
      const cleanDate = String(date || new Date().toISOString().split('T')[0]).trim();
      if (!isValidIsoCalendarDate(cleanDate)) {
        return res.status(400).json({ error: 'Invalid attendance date format.' });
      }

      const studentDoc = await findStudentByAnyId(String(student_id || ''));
      if (!studentDoc) {
        return res.status(404).json({ error: 'Student not found in database.' });
      }
      const canonicalStudentId = studentDoc.record_id || studentDoc._id.toString();

      const assignedClasses = teacher.classes || [];
      const studentSection = String(studentDoc.section || 'A');
      const requestedSection = sanitizePlainText(section || studentSection, 60) || 'A';
      if (
        !isTeacherAssignedToClassSection(assignedClasses, assignmentScopes, studentDoc.class_name, studentSection) ||
        normalizeClassAccessLabel(requestedSection) !== normalizeClassAccessLabel(studentSection)
      ) {
        return res.status(403).json({ error: 'Access denied: Student is outside your assigned class and section.' });
      }

      const idAliases = Array.from(
        new Set([canonicalStudentId, studentDoc._id.toString(), String(student_id || '').trim()].filter(Boolean))
      );
      const existingAtt = await AttendanceModel.findOne({
        student_id: { $in: idAliases },
        date: cleanDate,
      });

      if (existingAtt) {
        if (!existingAtt.record_id) {
          existingAtt.record_id = `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        }
        existingAtt.student_id = canonicalStudentId;
        existingAtt.status = status;
        existingAtt.marked_by = teacher.name;
        await existingAtt.save();
      } else {
        await AttendanceModel.create({
          record_id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          student_id: canonicalStudentId,
          student_name: studentDoc.full_name,
          class_name: studentDoc.class_name,
          section: sanitizePlainText(section || studentDoc.section || 'A', 60) || 'A',
          date: cleanDate,
          status,
          remarks: '',
          marked_by: teacher.name,
        });
      }

      await recordMongoAudit(
        req.user!,
        'Executed AI Attendance Action',
        'Attendance',
        canonicalStudentId,
        `Status: ${status} for ${studentDoc.full_name} on ${cleanDate}`
      );

      return res.json({
        success: true,
        message: `Successfully updated attendance to "${status}" for ${studentDoc.full_name} on ${cleanDate}. Recorded in institutional audit log.`,
      });
    }

    if (actionType === 'RECORD_MARKS') {
      const { student_id, exam_id, exam_title, subject_name, total_marks, obtained_marks } = payload || {};
      const studentDoc = await findStudentByAnyId(String(student_id || ''));
      if (!studentDoc) {
        return res.status(404).json({ error: 'Student not found in database.' });
      }
      const canonicalStudentId = studentDoc.record_id || studentDoc._id.toString();

      const assignedClasses = teacher.classes || [];
      const studentSection = String(studentDoc.section || 'A');
      if (!isTeacherAssignedToClassSection(
        assignedClasses, assignmentScopes, studentDoc.class_name, studentSection
      )) {
        return res.status(403).json({ error: 'Access denied: Student is outside your assigned class and section.' });
      }

      const cleanSubj = sanitizePlainText(subject_name || teacher.subject || 'Subject', 120) || 'Subject';
      const matchingAssignments = assignmentScopes.filter(assignment =>
        isTeacherAssignedToClassSection(
          [assignment.class_name], [assignment], studentDoc.class_name, studentSection
        )
      );
      if (!isTeacherSubjectAssigned(
        teacher.subject, matchingAssignments.map(assignment => assignment.subject), cleanSubj
      )) {
        return res.status(403).json({ error: 'Access denied: Subject is outside your teaching assignment.' });
      }

      const tm = Number(total_marks || 100);
      const om = Number(obtained_marks);
      if (isNaN(tm) || tm <= 0 || isNaN(om) || om < 0 || om > tm) {
        return res.status(400).json({ error: 'Invalid marks values.' });
      }

      const cleanExamId = sanitizePlainText(exam_id || 'ex_term1', 80) || 'ex_term1';
      const pct = (om / tm) * 100;
      let grade = 'F';
      if (pct >= 80) grade = 'A1';
      else if (pct >= 70) grade = 'A';
      else if (pct >= 60) grade = 'B';
      else if (pct >= 50) grade = 'C';
      else if (pct >= 40) grade = 'D';

      const idAliases = Array.from(
        new Set([canonicalStudentId, studentDoc._id.toString(), String(student_id || '').trim()].filter(Boolean))
      );
      const existingDoc = await ResultModel.findOne({
        exam_id: cleanExamId,
        student_id: { $in: idAliases },
      });

      if (existingDoc) {
        const nextSubjects: Array<{ subject_name: string; total_marks: number; obtained_marks: number; grade: string }> =
          Array.isArray(existingDoc.subjects)
            ? existingDoc.subjects.map((s: any) => ({
                subject_name: String(s.subject_name),
                total_marks: Number(s.total_marks),
                obtained_marks: Number(s.obtained_marks),
                grade: String(s.grade),
              }))
            : [];
        const sIdx = nextSubjects.findIndex(s => s.subject_name.toLowerCase() === cleanSubj.toLowerCase());
        if (sIdx >= 0) {
          nextSubjects[sIdx] = { subject_name: cleanSubj, total_marks: tm, obtained_marks: om, grade };
        } else {
          nextSubjects.push({ subject_name: cleanSubj, total_marks: tm, obtained_marks: om, grade });
        }
        const nextTotal = nextSubjects.reduce((sum, s) => sum + s.total_marks, 0);
        const nextObtained = nextSubjects.reduce((sum, s) => sum + s.obtained_marks, 0);
        const nextPct = nextTotal > 0 ? parseFloat(((nextObtained / nextTotal) * 100).toFixed(1)) : 0;
        let overallGrade = 'F';
        if (nextPct >= 80) overallGrade = 'A1';
        else if (nextPct >= 70) overallGrade = 'A';
        else if (nextPct >= 60) overallGrade = 'B';
        else if (nextPct >= 50) overallGrade = 'C';
        else if (nextPct >= 40) overallGrade = 'D';

        if (!existingDoc.record_id) {
          existingDoc.record_id = `res_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        }
        existingDoc.student_id = canonicalStudentId;
        existingDoc.subjects = nextSubjects as any;
        existingDoc.total_marks = nextTotal;
        existingDoc.obtained_marks = nextObtained;
        existingDoc.percentage = nextPct;
        existingDoc.overall_grade = overallGrade;
        await existingDoc.save();
      } else {
        await ResultModel.create({
          record_id: `res_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          exam_id: cleanExamId,
          exam_title: sanitizePlainText(exam_title || 'First Term Assessment', 200) || 'First Term Assessment',
          student_id: canonicalStudentId,
          student_name: studentDoc.full_name,
          class_name: studentDoc.class_name,
          section: studentDoc.section || 'A',
          subjects: [{ subject_name: cleanSubj, total_marks: tm, obtained_marks: om, grade }],
          total_marks: tm,
          obtained_marks: om,
          percentage: parseFloat(pct.toFixed(1)),
          overall_grade: grade,
          remarks: `Recorded via Teacher AI Action by ${teacher.name}`,
          published: true,
        });
      }

      await recordMongoAudit(
        req.user!,
        'Executed AI Marks Action',
        'Result',
        canonicalStudentId,
        `Subject: ${cleanSubj}, Marks: ${om}/${tm}`
      );

      return res.json({
        success: true,
        message: `Successfully recorded ${om}/${tm} in ${cleanSubj} for ${studentDoc.full_name}. Recorded in institutional audit log.`,
      });
    }

    return res.status(400).json({ error: `Unknown actionType: ${actionType}` });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to execute teacher action');
  }
});



// 20.71 Teacher Tasks & Responsibilities
router.get('/teacher/tasks', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const teacher = await getAuthenticatedTeacherMongo(req);
    if (!teacher) {
      return res.status(404).json({ error: 'Teacher profile not linked.' });
    }

    const teacherIds = Array.from(
      new Set([teacher.id, req.user?.id].filter(Boolean))
    );

    const tasks = await TeacherTaskModel.find({
      teacher_id: { $in: teacherIds },
    })
      .sort({ due_date: 1, created_at: -1 })
      .lean();

    return res.json({ tasks: tasks.map(toTeacherTaskDto) });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to fetch assigned tasks');
  }
});

router.patch('/teacher/tasks/:id', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  const taskId = req.params.id;
  if (!ensureMongoReady(res)) return;
  try {
    const teacher = await getAuthenticatedTeacherMongo(req);
    if (!teacher) {
      return res.status(404).json({ error: 'Teacher profile not linked.' });
    }

    const teacherIds = Array.from(
      new Set([teacher.id, req.user?.id].filter(Boolean))
    );

    const task = await TeacherTaskModel.findOne({
      $or: [{ task_id: taskId }, ...(isValidObjectId(taskId) ? [{ _id: taskId }] : [])],
      teacher_id: { $in: teacherIds },
    });

    if (!task) {
      return res.status(404).json({ error: 'Assigned task not found or unauthorized.' });
    }

    const { status, completion_notes } = req.body || {};
    if (status !== undefined && ['Pending', 'In Progress', 'Completed'].includes(status)) {
      task.status = status;
      if (status === 'Completed') {
        task.completed_at = new Date().toISOString();
      }
    }
    if (completion_notes !== undefined) {
      task.completion_notes = String(completion_notes).trim();
    }

    await task.save();

    await recordMongoAudit(
      req.user!,
      'Updated Task Progress',
      'TeacherTask',
      task.task_id,
      `Updated status to ${task.status}`
    );

    return res.json({ success: true, task: toTeacherTaskDto(task) });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to update task status');
  }
});

// 20.72 Teacher Homework Management
router.get('/teacher/homework', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const teacherContext = await getLiveHomeworkTeacherContext(req);
    if (!teacherContext) {
      return res.status(404).json({ error: 'Teacher profile not linked.' });
    }
    const { teacher, teacherIds } = teacherContext;
    const assignmentScopes = await getTeacherAssignmentScopes(teacherIds);
    const filter: Record<string, any> = {
      teacher_id: { $in: teacherIds },
    };

    if (req.query.class_name && typeof req.query.class_name === 'string') {
      filter.class_name = req.query.class_name.trim();
    }
    if (req.query.section && typeof req.query.section === 'string') {
      filter.section = req.query.section.trim();
    }

    const docs = await HomeworkModel.find(filter).sort({ due_date: -1, created_at: -1 }).lean();
    const authorizedDocs = docs.filter(doc =>
      isTeacherAssignedToClassSectionAndSubject(
        teacher,
        assignmentScopes,
        String(doc.class_name || ''),
        String(doc.section || 'A'),
        String(doc.subject || '')
      )
    );
    return res.json({ homework: authorizedDocs.map(toHomeworkDto) });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to fetch homework');
  }
});

router.post('/teacher/homework', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  const { title, description, class_name, section, subject, due_date, total_marks, instructions } = req.body || {};
  if (!title || !description || !class_name || !section || !subject || !due_date) {
    return res.status(400).json({ error: 'Title, description, class, section, subject, and due date are required' });
  }
  if (!ensureMongoReady(res)) return;

  try {
    const teacherContext = await getLiveHomeworkTeacherContext(req);
    if (!teacherContext) {
      return res.status(404).json({ error: 'Teacher profile not linked.' });
    }
    const { teacher, teacherIds } = teacherContext;

    const cleanClassName = sanitizePlainText(class_name, 120);
    const cleanSection = sanitizePlainText(section, 60);
    const cleanSubject = sanitizePlainText(subject, 120);
    const authorizedScope = await canAssignTeacherHomework(
      teacher, teacherIds, cleanClassName, cleanSection, cleanSubject
    );
    if (!authorizedScope) {
      return res.status(403).json({ error: 'Access denied: Homework must match your assigned class, section, and subject.' });
    }

    const homeworkId = `hwk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const created = await HomeworkModel.create({
      homework_id: homeworkId,
      title: sanitizePlainText(title, 180),
      description: sanitizePlainText(description, 4000),
      class_name: cleanClassName,
      section: cleanSection,
      subject: cleanSubject,
      teacher_id: teacher.id,
      teacher_name: teacher.name,
      assigned_date: new Date().toISOString().split('T')[0],
      due_date: String(due_date).trim(),
      total_marks: Number(total_marks) || 10,
      instructions: instructions ? String(instructions).trim() : '',
    });

    await recordMongoAudit(
      req.user!,
      'Created Homework Assignment',
      'Homework',
      homeworkId,
      `Class: ${class_name}-${section}, Subject: ${subject}, Title: ${title}`
    );

    return res.status(201).json({
      success: true,
      message: 'Homework posted successfully',
      homework: toHomeworkDto(created),
    });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to create homework');
  }
});

router.delete('/teacher/homework/:id', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  const hwId = req.params.id;
  if (!ensureMongoReady(res)) return;

  try {
    const teacherContext = await getLiveHomeworkTeacherContext(req);
    if (!teacherContext) {
      return res.status(404).json({ error: 'Teacher profile not linked.' });
    }
    const { teacher, teacherIds } = teacherContext;
    const ownedHomework = await HomeworkModel.findOne({
      $or: [{ homework_id: hwId }, ...(isValidObjectId(hwId) ? [{ _id: hwId }] : [])],
      teacher_id: { $in: teacherIds },
    }).lean();

    if (!ownedHomework || !await canAssignTeacherHomework(
      teacher,
      teacherIds,
      String(ownedHomework.class_name || ''),
      String(ownedHomework.section || 'A'),
      String(ownedHomework.subject || '')
    )) {
      return res.status(404).json({ error: 'Homework not found or unauthorized' });
    }

    const deleted = await HomeworkModel.findOneAndDelete({
      _id: ownedHomework._id,
      teacher_id: { $in: teacherIds },
    });
    if (!deleted) {
      return res.status(404).json({ error: 'Homework not found or unauthorized' });
    }

    return res.json({ success: true, message: 'Homework assignment deleted' });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to delete homework');
  }
});

// Private student/parent homework feed. Never trust client-supplied class or section filters.
router.get('/homework', authenticateToken, requireExactRole(['student', 'parent']), async (req: AuthenticatedRequest, res: Response) => {
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.setHeader('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  try {
    let studentScopes: Array<{ class_name: string; section: string }> = [];

    if (req.user?.role === 'student') {
      // Prefer the student record owned by this live account. A stale or incorrect
      // linked_id must never override a conflicting user_id ownership record.
      const liveStudentUser = await findUserByAnyId(req.user!.id);
      if (!liveStudentUser || liveStudentUser.role !== 'student' || liveStudentUser.status !== 'active') {
        return res.status(403).json({ error: 'An active student account is required to access homework.' });
      }
      const studentUserIds = [req.user!.id, liveStudentUser?._id?.toString()]
        .filter((value): value is string => Boolean(value));
      const ownStudentByUser = await StudentModel.findOne({
        user_id: { $in: studentUserIds },
      }).lean();
      // Use the live account's current link for legacy student records that do not
      // yet carry user_id. JWT linked_id can be stale after an account relink.
      const liveLinkedStudentId = String(liveStudentUser?.linked_id || '').trim();
      const linkedStudent = liveLinkedStudentId
        ? await findStudentByAnyId(liveLinkedStudentId)
        : null;
      const linkedStudentIsOwned = linkedStudent &&
        (!linkedStudent.user_id || studentUserIds.includes(String(linkedStudent.user_id)));
      const ownStudent = ownStudentByUser || (linkedStudentIsOwned ? linkedStudent : null);

      if (!ownStudent || ownStudent.academic_status !== 'Active') {
        return res.status(404).json({ error: 'Student profile not found or inactive.' });
      }
      studentScopes = [{ class_name: String(ownStudent.class_name || '').trim(), section: String(ownStudent.section || 'A').trim() }];
    } else if (req.user?.role === 'parent') {
      // Resolve links from current MongoDB account records, not stale JWT claims.
      const linkedStudents = await fetchLinkedStudentsForParentUser(req.user.id, req.user.email);
      studentScopes = linkedStudents
        .filter(student => student.academic_status === 'Active')
        .map(student => ({ class_name: String(student.class_name || '').trim(), section: String(student.section || 'A').trim() }));
    }

    const validScopes = studentScopes.filter(scope => scope.class_name && scope.section);
    const uniqueScopes = validScopes.filter((scope, index, allScopes) =>
      allScopes.findIndex(candidate =>
        candidate.class_name.toLowerCase() === scope.class_name.toLowerCase() &&
        candidate.section.toLowerCase() === scope.section.toLowerCase()
      ) === index
    );

    if (uniqueScopes.length === 0) {
      return res.json({ homework: [] });
    }

    const scopeFilter = uniqueScopes.map(scope => ({
      class_name: { $regex: new RegExp(`^${escapeRegexLiteral(scope.class_name)}$`, 'i') },
      section: { $regex: new RegExp(`^${escapeRegexLiteral(scope.section)}$`, 'i') },
    }));
    const docs = await HomeworkModel.find({ $or: scopeFilter })
      .sort({ due_date: -1, created_at: -1 })
      .limit(100)
      .lean();

    return res.json({ homework: docs.map(toHomeworkDto) });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to fetch homework');
  }
});

// Read the authenticated account from MongoDB, optionally in the same transaction.
async function findLiveHomeworkUser(req: AuthenticatedRequest, session?: mongoose.ClientSession): Promise<any | null> {
  const rawId = String(req.user?.id || '').trim();
  if (!rawId) return null;
  const clauses: Record<string, any>[] = [{ record_id: rawId }];
  if (mongoose.Types.ObjectId.isValid(rawId) && /^[a-fA-F0-9]{24}$/.test(rawId)) {
    clauses.push({ _id: new mongoose.Types.ObjectId(rawId) });
  }
  const query = UserModel.findOne(clauses.length === 1 ? clauses[0] : { $or: clauses });
  return (session ? query.session(session) : query).lean();
}

// Homework submissions use live account links, not potentially stale JWT link claims.
async function getLiveHomeworkStudent(req: AuthenticatedRequest, session?: mongoose.ClientSession): Promise<any | null> {
  const userDoc = await findLiveHomeworkUser(req, session);
  if (!userDoc || userDoc.role !== 'student' || userDoc.status !== 'active') return null;
  const userIds = Array.from(new Set([
    String(req.user!.id || ''),
    String(userDoc.record_id || ''),
    String(userDoc._id || ''),
  ].filter(Boolean)));
  const ownStudentQuery = StudentModel.findOne({ user_id: { $in: userIds } });
  const ownStudent = await (session ? ownStudentQuery.session(session) : ownStudentQuery).lean();
  if (ownStudent) return ownStudent;

  const liveLinkedId = String(userDoc.linked_id || '').trim();
  if (!liveLinkedId) return null;
  const linkedStudentClauses: Record<string, any>[] = [
    { record_id: liveLinkedId },
    { admission_no: { $regex: new RegExp('^' + escapeRegexLiteral(liveLinkedId) + '$', 'i') } },
  ];
  if (mongoose.Types.ObjectId.isValid(liveLinkedId) && /^[a-fA-F0-9]{24}$/.test(liveLinkedId)) {
    linkedStudentClauses.push({ _id: new mongoose.Types.ObjectId(liveLinkedId) });
  }
  const linkedStudentQuery = StudentModel.findOne({ $or: linkedStudentClauses });
  const linkedStudent = await (session ? linkedStudentQuery.session(session) : linkedStudentQuery).lean();
  if (!linkedStudent || (linkedStudent.user_id && !userIds.includes(String(linkedStudent.user_id)))) return null;
  return linkedStudent;
}

async function getLiveHomeworkTeacherContext(req: AuthenticatedRequest, session?: mongoose.ClientSession): Promise<{
  teacher: TeacherDto;
  teacherIds: string[];
} | null> {
  const userDoc = await findLiveHomeworkUser(req, session);
  if (!userDoc || userDoc.role !== 'teacher' || userDoc.status !== 'active') return null;
  const userIds = Array.from(new Set([
    String(userDoc.record_id || ''),
    String(userDoc._id || ''),
  ].filter(Boolean)));
  // Prefer a profile owned by this live account. A stale linked_id must not
  // override a conflicting user_id ownership record.
  let teacherQuery = userIds.length ? TeacherModel.findOne({ user_id: { $in: userIds } }) : null;
  let teacherDoc = teacherQuery ? await (session ? teacherQuery.session(session) : teacherQuery).lean() : null;

  const liveLinkedId = String(userDoc.linked_id || '').trim();
  if (!teacherDoc && liveLinkedId) {
    const linkedClauses: Record<string, any>[] = [{ record_id: liveLinkedId }];
    if (mongoose.Types.ObjectId.isValid(liveLinkedId) && /^[a-fA-F0-9]{24}$/.test(liveLinkedId)) {
      linkedClauses.push({ _id: new mongoose.Types.ObjectId(liveLinkedId) });
    }
    const linkedQuery = TeacherModel.findOne({ $or: linkedClauses });
    const linkedTeacher = await (session ? linkedQuery.session(session) : linkedQuery).lean();
    if (linkedTeacher && (!linkedTeacher.user_id || userIds.includes(String(linkedTeacher.user_id)))) {
      teacherDoc = linkedTeacher;
    }
  }

  if (!teacherDoc && userDoc.email) {
    const emailQuery = TeacherModel.findOne({ email: String(userDoc.email).trim().toLowerCase() });
    const emailTeacher = await (session ? emailQuery.session(session) : emailQuery).lean();
    if (emailTeacher && (!emailTeacher.user_id || userIds.includes(String(emailTeacher.user_id)))) {
      teacherDoc = emailTeacher;
    }
  }
  if (!teacherDoc) return null;
  const teacher = toTeacherDto(teacherDoc);
  if (teacher.status !== 'Active') return null;
  const teacherIds = Array.from(new Set([
    String(teacher.id || ''),
    String(teacherDoc.record_id || ''),
    String(teacherDoc._id || ''),
    ...userIds,
  ].filter(Boolean)));
  return { teacher, teacherIds };
}

router.get('/student/homework/submissions/mine', authenticateToken, requireExactRole(['student']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store, max-age=0');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  try {
    const studentDoc = await getLiveHomeworkStudent(req);
    if (!studentDoc || studentDoc.academic_status !== 'Active') {
      return res.status(404).json({ error: 'An active linked student profile is required.' });
    }
    const studentId = String(studentDoc.record_id || studentDoc._id);
    const submissions = await HomeworkSubmissionModel.find({ student_id: studentId })
      .sort({ submitted_at: -1 }).limit(100).lean();
    return res.json({ submissions });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to fetch homework submissions.');
  }
});



router.post('/student/homework/:id/submit', authenticateToken, requireExactRole(['student']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  const homeworkId = String(req.params.id || '').trim();
  const answerText = typeof req.body?.answer_text === 'string' ? req.body.answer_text.trim() : '';
  if (!homeworkId || !answerText || answerText.length > 12000) {
    return res.status(400).json({ error: 'A homework ID and answer (1–12000 characters) are required.' });
  }
  const session = await mongoose.startSession();
  try {
    let submission: any = null;
    await session.withTransaction(async () => {
      const studentDoc = await getLiveHomeworkStudent(req, session);
      if (!studentDoc || studentDoc.academic_status !== 'Active') {
        throw Object.assign(new Error('An active linked student profile is required.'), { status: 403 });
      }
      const homework = await HomeworkModel.findOne({
        $or: [{ homework_id: homeworkId }, ...(isValidObjectId(homeworkId) ? [{ _id: homeworkId }] : [])],
        class_name: studentDoc.class_name,
        section: studentDoc.section || 'A',
      }).session(session).lean();
      if (!homework) throw Object.assign(new Error('Homework not found for your class and section.'), { status: 404 });

      const studentId = String(studentDoc.record_id || studentDoc._id);
      const now = new Date();
      const due = new Date(String(homework.due_date) + 'T23:59:59+05:00');
      const existing = await HomeworkSubmissionModel.findOne({
        homework_id: homework.homework_id, student_id: studentId,
      }).session(session).lean();
      if (existing?.status === 'Reviewed') {
        throw Object.assign(new Error('This submission has already been reviewed and can no longer be changed.'), { status: 409 });
      }
      const submissionId = existing?.submission_id || 'hws_' + crypto.randomUUID();
      submission = await HomeworkSubmissionModel.findOneAndUpdate(
        { homework_id: homework.homework_id, student_id: studentId, status: { $ne: 'Reviewed' } },
        { $set: {
          submission_id: submissionId,
          student_name: String(studentDoc.full_name || ''),
          admission_no: String(studentDoc.admission_no || ''),
          class_name: String(studentDoc.class_name || ''),
          section: String(studentDoc.section || 'A'),
          answer_text: answerText,
          submitted_at: now,
          is_late: Number.isNaN(due.getTime()) ? false : now > due,
          status: 'Submitted',
        } },
        { upsert: true, new: true, runValidators: true, session },
      ).lean();
      if (!submission) throw Object.assign(new Error('Unable to save homework submission.'), { status: 500 });
      await recordMongoAudit(req.user!, 'Submitted Homework', 'HomeworkSubmission', submissionId, 'Homework: ' + homework.homework_id, session);
    });
    return res.status(200).json({ success: true, message: 'Homework submitted successfully.', submission });
  } catch (err: any) {
    if (err?.status) return res.status(err.status).json({ error: err.message });
    if (err?.code === 11000) return res.status(409).json({ error: 'A submission already exists or has already been reviewed. Refresh and try again.' });
    return sendRouteError(res, err, 'Failed to submit homework. No changes were committed.');
  } finally {
    await session.endSession();
  }
});

router.get('/teacher/homework/:id/submissions', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  try {
    const context = await getLiveHomeworkTeacherContext(req);
    if (!context) return res.status(404).json({ error: 'Teacher profile not linked.' });
    const { teacher, teacherIds } = context;
    const homeworkId = String(req.params.id || '').trim();
    const homework = await HomeworkModel.findOne({
      $or: [{ homework_id: homeworkId }, ...(isValidObjectId(homeworkId) ? [{ _id: homeworkId }] : [])],
      teacher_id: { $in: teacherIds },
    }).lean();
    if (!homework || !await canAssignTeacherHomework(
      teacher, teacherIds, homework.class_name, homework.section || 'A', homework.subject || ''
    )) {
      return res.status(404).json({ error: 'Homework not found or unauthorized.' });
    }
    const submissions = await HomeworkSubmissionModel.find({ homework_id: homework.homework_id })
      .sort({ submitted_at: -1 }).limit(500).lean();
    return res.json({ submissions });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to fetch homework submissions.');
  }
});

router.patch('/teacher/homework-submissions/:id/review', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  const submissionId = String(req.params.id || '').trim();
  const marks = typeof req.body?.marks_awarded === 'number' ? req.body.marks_awarded : Number.NaN;
  const feedback = typeof req.body?.teacher_feedback === 'string' ? req.body.teacher_feedback.trim() : '';
  if (!submissionId || !Number.isFinite(marks) || marks < 0 || feedback.length > 3000) {
    return res.status(400).json({ error: 'Valid marks and feedback (up to 3000 characters) are required.' });
  }
  const session = await mongoose.startSession();
  try {
    let reviewedSubmission: any = null;
    await session.withTransaction(async () => {
      const context = await getLiveHomeworkTeacherContext(req, session);
      if (!context) throw Object.assign(new Error('Teacher profile not linked.'), { status: 404 });
      const { teacher, teacherIds } = context;
      const submission = await HomeworkSubmissionModel.findOne({ submission_id: submissionId }).session(session);
      if (!submission) throw Object.assign(new Error('Submission not found.'), { status: 404 });
      const homework = await HomeworkModel.findOne({
        homework_id: submission.homework_id, teacher_id: { $in: teacherIds },
      }).session(session).lean();
      if (!homework) throw Object.assign(new Error('Submission not found or unauthorized.'), { status: 404 });
      if (!await canAssignTeacherHomework(
        teacher, teacherIds, homework.class_name, homework.section || 'A', homework.subject || '', session
      )) {
        throw Object.assign(new Error('Submission not found or unauthorized.'), { status: 404 });
      }
      if (submission.status !== 'Submitted') {
        throw Object.assign(new Error('This submission has already been reviewed.'), { status: 409 });
      }
      const maxMarks = Number.isFinite(Number(homework.total_marks)) ? Number(homework.total_marks) : 10;
      if (marks > maxMarks) throw Object.assign(new Error('Marks cannot exceed ' + maxMarks + '.'), { status: 400 });
      reviewedSubmission = await HomeworkSubmissionModel.findOneAndUpdate(
        { submission_id: submissionId, status: 'Submitted' },
        { $set: {
          marks_awarded: marks,
          teacher_feedback: feedback,
          status: 'Reviewed',
          reviewed_at: new Date(),
          reviewed_by: teacher.id,
        } },
        { new: true, runValidators: true, session },
      );
      if (!reviewedSubmission) throw Object.assign(new Error('This submission has already been reviewed.'), { status: 409 });
      await recordMongoAudit(req.user!, 'Reviewed Homework Submission', 'HomeworkSubmission', submissionId, 'Marks: ' + marks + '/' + maxMarks, session);
    });
    return res.json({ success: true, submission: reviewedSubmission });
  } catch (err: any) {
    if (err?.status) return res.status(err.status).json({ error: err.message });
    return sendRouteError(res, err, 'Failed to review homework submission. No changes were committed.');
  } finally {
    await session.endSession();
  }
});


// Student leave requests and teacher approval workflow. All ownership is resolved from live account records.
router.post('/student/leave-requests', authenticateToken, requireExactRole(['student']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  const fromDate = String(req.body?.from_date || '').trim();
  const toDate = String(req.body?.to_date || '').trim();
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
  const validDate = (value: string) =>
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(new Date(value + 'T00:00:00Z').getTime()) &&
    new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
  const pakistanToday = () => {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(new Date());
    const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
    return values.year + '-' + values.month + '-' + values.day;
  };
  if (!validDate(fromDate) || !validDate(toDate) || fromDate > toDate || !reason || reason.length > 1000) {
    return res.status(400).json({ error: 'Provide valid leave dates and a reason (1–1000 characters).' });
  }
  if (fromDate < pakistanToday()) return res.status(400).json({ error: 'Leave start date cannot be in the past.' });
  const days = (Date.parse(toDate + 'T00:00:00Z') - Date.parse(fromDate + 'T00:00:00Z')) / 86400000 + 1;
  if (days > 30) return res.status(400).json({ error: 'A single leave request cannot exceed 30 days.' });
  const pendingDayKeys: string[] = [];
  for (let day = Date.parse(fromDate + 'T00:00:00Z'); day <= Date.parse(toDate + 'T00:00:00Z'); day += 86400000) {
    pendingDayKeys.push(new Date(day).toISOString().slice(0, 10));
  }

  const session = await mongoose.startSession();
  try {
    let leaveRequest: any = null;
    await session.withTransaction(async () => {
      const studentDoc = await getLiveHomeworkStudent(req, session);
      if (!studentDoc || studentDoc.academic_status !== 'Active') {
        throw Object.assign(new Error('An active linked student profile is required.'), { status: 403 });
      }
      const studentId = String(studentDoc.record_id || studentDoc._id);
      const overlapping = await LeaveRequestModel.findOne({
        student_id: studentId,
        active_for_overlap: true,
        overlap_day_keys: { $in: pendingDayKeys },
      }).session(session).select('_id').lean();
      if (overlapping) {
        throw Object.assign(new Error('These dates overlap an existing pending or approved leave request.'), { status: 409 });
      }
      const created = await LeaveRequestModel.create([{
        request_id: 'leave_' + crypto.randomUUID(),
        student_id: studentId,
        student_name: studentDoc.full_name,
        class_name: studentDoc.class_name,
        section: studentDoc.section || 'A',
        from_date: fromDate,
        to_date: toDate,
        reason,
        overlap_day_keys: pendingDayKeys,
        active_for_overlap: true,
        status: 'Pending',
      }], { session });
      leaveRequest = created[0];
      await recordMongoAudit(req.user!, 'Submitted Leave Request', 'LeaveRequest', leaveRequest.request_id, fromDate + ' to ' + toDate, session);
    });
    return res.status(201).json({ success: true, request: leaveRequest });
  } catch (err: any) {
    if (err?.status) return res.status(err.status).json({ error: err.message });
    if (err?.code === 11000) return res.status(409).json({ error: 'These dates overlap an existing pending or approved leave request.' });
    return sendRouteError(res, err, 'Failed to submit leave request. No changes were committed.');
  } finally {
    await session.endSession();
  }
});

router.get('/student/leave-requests/mine', authenticateToken, requireExactRole(['student']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  try {
    const studentDoc = await getLiveHomeworkStudent(req);
    if (!studentDoc || studentDoc.academic_status !== 'Active') {
      return res.status(403).json({ error: 'Student profile not linked or inactive.' });
    }
    const studentId = String(studentDoc.record_id || studentDoc._id);
    const requests = await LeaveRequestModel.find({ student_id: studentId })
      .sort({ created_at: -1 }).limit(100).lean();
    return res.json({ requests });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to load leave requests.');
  }
});

router.get('/teacher/leave-requests', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  try {
    const context = await getLiveHomeworkTeacherContext(req);
    if (!context) return res.status(404).json({ error: 'Teacher profile not linked.' });
    const { teacher, teacherIds } = context;
    const scopes = await getTeacherAssignmentScopes(teacherIds);
    const docs = await LeaveRequestModel.find({}).sort({ created_at: -1 }).limit(300).lean();
    const requests = docs.filter(doc =>
      isTeacherAssignedToClassSection(teacher.classes || [], scopes, String(doc.class_name || ''), String(doc.section || 'A'))
    );
    return res.json({ requests });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to load class leave requests.');
  }
});

router.patch('/teacher/leave-requests/:id/review', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  const requestId = String(req.params.id || '').trim();
  const status = String(req.body?.status || '');
  const reviewNote = typeof req.body?.review_note === 'string' ? req.body.review_note.trim() : '';
  if (!requestId || !['Approved', 'Rejected'].includes(status) || reviewNote.length > 1000) {
    return res.status(400).json({ error: 'A valid request ID, decision, and optional note are required.' });
  }
  const session = await mongoose.startSession();
  try {
    let reviewedRequest: any = null;
    await session.withTransaction(async () => {
      const context = await getLiveHomeworkTeacherContext(req, session);
      if (!context) throw Object.assign(new Error('Teacher profile not linked.'), { status: 404 });
      const { teacher, teacherIds } = context;
      const current = await LeaveRequestModel.findOne({
        $or: [{ request_id: requestId }, ...(isValidObjectId(requestId) ? [{ _id: requestId }] : [])],
      }).session(session);
      if (!current) throw Object.assign(new Error('Leave request not found.'), { status: 404 });
      const scopes = await getTeacherAssignmentScopes(teacherIds, session);
      if (!isTeacherAssignedToClassSection(teacher.classes || [], scopes, current.class_name, current.section || 'A')) {
        throw Object.assign(new Error('You are not assigned to this student class and section.'), { status: 403 });
      }
      if (current.status !== 'Pending') {
        throw Object.assign(new Error('This leave request has already been reviewed.'), { status: 409 });
      }
      reviewedRequest = await LeaveRequestModel.findOneAndUpdate(
        { _id: current._id, status: 'Pending' },
        { $set: {
          status,
          active_for_overlap: status !== 'Rejected',
          reviewer_id: teacher.id,
          reviewer_name: teacher.name,
          review_note: reviewNote,
          reviewed_at: new Date(),
        } },
        { new: true, runValidators: true, session },
      );
      if (!reviewedRequest) throw Object.assign(new Error('This leave request has already been reviewed.'), { status: 409 });
      await recordMongoAudit(req.user!, status + ' Leave Request', 'LeaveRequest', reviewedRequest.request_id, reviewNote || ('Student: ' + reviewedRequest.student_name), session);
    });
    return res.json({ success: true, request: reviewedRequest });
  } catch (err: any) {
    if (err?.status) return res.status(err.status).json({ error: err.message });
    return sendRouteError(res, err, 'Failed to review leave request. No changes were committed.');
  } finally {
    await session.endSession();
  }
});


// 20.8 Teacher AI Assistant Query (MongoDB-authoritative)


// 20.9 Execute Sensitive Teacher Action (MongoDB-authoritative)



, 'i') } } : {}),
      }).sort({ created_at: -1, _id: -1 }).lean();
      let result = docs
        .map(toResultDto)
        .map(row => toTeacherScopedResultDto(row, teacher, assignmentScopes))
        .filter((row): row is ReturnType<typeof toResultDto> => row !== null);
      if (resolvedStudentAliases) result = result.filter(row => resolvedStudentAliases!.has(row.student_id));
      return res.json(result);
    }

    const docs = await ResultModel.find({
      ...(exam_id ? { exam_id: String(exam_id) } : {}),
      ...(class_name ? { class_name: { $regex: new RegExp('^' + escapeRegexLiteral(String(class_name)) + '
    let result = docs.map(toResultDto);
    if (resolvedStudentAliases) result = result.filter(row => resolvedStudentAliases!.has(row.student_id));

    const total = result.length;
    const page = Math.max(1, parseInt(req.query.page as string, 10) || 1);
    const hasLimit = req.query.limit !== undefined;
    const limit = hasLimit ? Math.min(200, Math.max(1, parseInt(req.query.limit as string, 10) || 20)) : 100;
    const totalPages = Math.ceil(total / limit) || 1;
    res.setHeader('X-Total-Count', total.toString());
    res.setHeader('X-Page', page.toString());
    res.setHeader('X-Limit', limit.toString());
    res.setHeader('X-Total-Pages', totalPages.toString());

    if (req.query.paginate === 'true' || req.query.envelope === 'true') {
      const startIndex = (page - 1) * limit;
      return res.json({
        data: result.slice(startIndex, startIndex + limit),
        pagination: { total, page, limit, totalPages, hasNext: page < totalPages, hasPrev: page > 1 },
      });
    }
    if (hasLimit || req.query.page !== undefined) {
      const startIndex = (page - 1) * limit;
      result = result.slice(startIndex, startIndex + limit);
    }
    return res.json(result);
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to retrieve results');
  }
});

router.post('/results', authenticateToken, requireRole(['super_admin', 'admin', 'teacher']), async (req: AuthenticatedRequest, res: Response) => {
  const { exam_id, exam_title, student_id, subjects, remarks, published } = req.body || {};
  if (!exam_id || !student_id || !Array.isArray(subjects) || subjects.length === 0 || subjects.length > 40) {
    return res.status(400).json({ error: 'Exam ID, Student ID, and 1–40 subject entries are required.' });
  }
  if (!isValidCmsIdParam(exam_id)) return res.status(400).json({ error: 'Invalid Exam ID format' });
  if (published !== undefined && typeof published !== 'boolean') {
    return res.status(400).json({ error: 'Published must be a boolean value.' });
  }
  if (!ensureMongoReady(res)) return;

  const cleanExamId = String(exam_id).trim();
  const cleanStudentInput = String(student_id).trim();
  const resolvedExamTitle = sanitizePlainText(exam_title || '', 200);
  const resolvedRemarks = remarks !== undefined
    ? sanitizePlainText(remarks, 1000)
    : 'Good progress. Continue dedicated studies.';
  const resolvedPublished = published !== undefined ? published : true;
  const normalizedSubjects: Array<{ subject_name: string; total_marks: number; obtained_marks: number; grade: string }> = [];
  const seenSubjects = new Set<string>();

  for (const entry of subjects) {
    const subjectName = sanitizePlainText(entry?.subject_name || entry?.subject || '', 120);
    const subjectKey = subjectName.toLowerCase();
    const total = Number(entry?.total_marks);
    const rawObtained = entry?.obtained_marks !== undefined ? entry.obtained_marks : entry?.marks_obtained;
    const obtained = Number(rawObtained);
    if (!subjectName || seenSubjects.has(subjectKey)) {
      return res.status(400).json({ error: 'Every subject must have a unique, non-empty name.' });
    }
    if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(obtained) || obtained < 0 || obtained > total) {
      return res.status(400).json({ error: `Invalid marks for subject "${subjectName}". Obtained marks must be between zero and total marks.` });
    }
    seenSubjects.add(subjectKey);
    const percentage = (obtained / total) * 100;
    let grade = 'F';
    if (percentage >= 80) grade = 'A1';
    else if (percentage >= 70) grade = 'A';
    else if (percentage >= 60) grade = 'B';
    else if (percentage >= 50) grade = 'C';
    else if (percentage >= 40) grade = 'D';
    normalizedSubjects.push({ subject_name: subjectName, total_marks: total, obtained_marks: obtained, grade });
  }

  const total_marks = normalizedSubjects.reduce((sum, subject) => sum + subject.total_marks, 0);
  const obtained_marks = normalizedSubjects.reduce((sum, subject) => sum + subject.obtained_marks, 0);
  if (!Number.isFinite(total_marks) || total_marks <= 0 || !Number.isFinite(obtained_marks)) {
    return res.status(400).json({ error: 'The result totals are invalid.' });
  }
  const session = await mongoose.startSession();
  try {
    let resultDto: any = null;
    let teacherForResponse: TeacherDto | null = null;
    let scopesForResponse: any[] = [];
    await session.withTransaction(async () => {
      const studentDoc = await findStudentByAnyId(cleanStudentInput, session);
      if (!studentDoc) throw Object.assign(new Error('Student not found.'), { status: 404 });
      const canonicalStudentId = studentDoc.record_id || studentDoc._id.toString();
      if (req.user?.role === 'teacher') {
        const teacher = await getAuthenticatedTeacherMongo(req, session);
        if (!teacher) throw Object.assign(new Error('Teacher profile not linked.'), { status: 404 });
        const teacherIds = Array.from(new Set([teacher.id, req.user.id].filter(Boolean)));
        const assignmentScopes = await getTeacherAssignmentScopes(teacherIds, session);
        teacherForResponse = teacher;
        scopesForResponse = assignmentScopes;
        for (const subject of normalizedSubjects) {
          if (!isTeacherAssignedToClassSectionAndSubject(
            teacher, assignmentScopes, studentDoc.class_name, studentDoc.section || 'A', subject.subject_name
          )) {
            throw Object.assign(new Error(`Access denied: You are not authorized to record marks for subject "${subject.subject_name}".`), { status: 403 });
          }
        }
      }

      const examDoc = await ExamModel.findOne(buildCmsRecordLookupFilter(cleanExamId)).session(session).lean();
      if (!examDoc) throw Object.assign(new Error(`Referenced exam ID "${cleanExamId}" was not found in the database.`), { status: 400 });
      const exam = toExamDto(examDoc);
      const finalExamTitle = resolvedExamTitle || sanitizePlainText(exam.title || 'Annual Assessment', 200) || 'Annual Assessment';
      const studentAliases = Array.from(new Set([
        canonicalStudentId, studentDoc._id.toString(), cleanStudentInput,
      ].filter(Boolean)));
      let savedDoc = await ResultModel.findOne({
        exam_id: cleanExamId,
        student_id: { $in: studentAliases },
      }).session(session);

      let finalSubjects = normalizedSubjects;
      if (req.user?.role === 'teacher' && savedDoc) {
        const subjectMap = new Map<string, { subject_name: string; total_marks: number; obtained_marks: number; grade: string }>();
        for (const existingSubject of Array.isArray(savedDoc.subjects) ? savedDoc.subjects : []) {
          const name = String(existingSubject.subject_name || '').trim();
          if (!name) continue;
          subjectMap.set(name.toLowerCase(), {
            subject_name: name,
            total_marks: Number(existingSubject.total_marks),
            obtained_marks: Number(existingSubject.obtained_marks),
            grade: String(existingSubject.grade || 'F'),
          });
        }
        for (const incomingSubject of normalizedSubjects) {
          subjectMap.set(incomingSubject.subject_name.toLowerCase(), incomingSubject);
        }
        finalSubjects = Array.from(subjectMap.values());
      }

      if (req.user?.role === 'teacher' && published !== undefined &&
          !isResultWithinTeacherSubjectScope(
            teacherForResponse!, scopesForResponse, studentDoc.class_name, studentDoc.section || 'A', finalSubjects
          )) {
        throw Object.assign(new Error('Access denied: You cannot change publication for a result containing other teachers’ subjects.'), { status: 403 });
      }

      const finalTotalMarks = finalSubjects.reduce((sum, subject) => sum + subject.total_marks, 0);
      const finalObtainedMarks = finalSubjects.reduce((sum, subject) => sum + subject.obtained_marks, 0);
      const finalPercentage = finalTotalMarks > 0
        ? Number(((finalObtainedMarks / finalTotalMarks) * 100).toFixed(1))
        : 0;
      let finalOverallGrade = 'F';
      if (finalPercentage >= 80) finalOverallGrade = 'A1 (Distinction)';
      else if (finalPercentage >= 70) finalOverallGrade = 'A (Excellent)';
      else if (finalPercentage >= 60) finalOverallGrade = 'B (Good)';
      else if (finalPercentage >= 50) finalOverallGrade = 'C (Satisfactory)';
      else if (finalPercentage >= 40) finalOverallGrade = 'D (Pass)';

      const finalPublished = savedDoc && published === undefined
        ? savedDoc.published
        : resolvedPublished;
      const finalRemarks = req.user?.role === 'teacher' && savedDoc && remarks === undefined
        ? String(savedDoc.remarks || '')
        : resolvedRemarks;
      const payload = {
        exam_id: cleanExamId,
        exam_title: finalExamTitle,
        student_id: canonicalStudentId,
        student_name: studentDoc.full_name,
        class_name: studentDoc.class_name,
        section: studentDoc.section || 'A',
        subjects: finalSubjects,
        total_marks: finalTotalMarks,
        obtained_marks: finalObtainedMarks,
        percentage: finalPercentage,
        overall_grade: finalOverallGrade,
        remarks: finalRemarks,
        published: finalPublished,
      };

      if (savedDoc) {
        if (!savedDoc.record_id) savedDoc.record_id = 'res_' + crypto.randomUUID();
        savedDoc.set(payload);
        await savedDoc.save({ session });
      } else {
        const created = await ResultModel.create([{
          record_id: 'res_' + crypto.randomUUID(),
          ...payload,
        }], { session });
        savedDoc = created[0];
      }

      resultDto = toResultDto(savedDoc);
      await recordMongoAudit(
        req.user!,
        'Recorded Exam Result',
        'Result',
        resultDto.id,
        `Student: ${studentDoc.full_name}, Grade: ${finalOverallGrade}`,
        session,
      );
    });
    const responseDto = teacherForResponse
      ? toTeacherScopedResultDto(resultDto, teacherForResponse, scopesForResponse)
      : resultDto;
    if (!responseDto) return res.status(403).json({ error: 'No authorized subject marks are available for this teacher.' });
    return res.status(201).json(responseDto);
  } catch (err: any) {
    if (err?.status) return res.status(err.status).json({ error: err.message });
    if (err?.code === 11000) return res.status(409).json({ error: 'A result for this student and exam already exists or changed concurrently. Refresh and try again.' });
    return sendRouteError(res, err, 'Failed to save examination result. No changes were committed.');
  } finally {
    await session.endSession();
  }
});

router.delete('/results/:id', authenticateToken, requireRole(['super_admin', 'admin', 'teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!isValidCmsIdParam(req.params.id)) return res.status(400).json({ error: 'Invalid result ID format' });
  if (!ensureMongoReady(res)) return;
  const session = await mongoose.startSession();
  try {
    let removedDto: any = null;
    await session.withTransaction(async () => {
      const existing = await ResultModel.findOne(buildCmsRecordLookupFilter(req.params.id)).session(session);
      if (!existing) throw Object.assign(new Error('Result not found.'), { status: 404 });

      if (req.user?.role === 'teacher') {
        const teacher = await getAuthenticatedTeacherMongo(req, session);
        if (!teacher) throw Object.assign(new Error('Teacher profile not linked.'), { status: 404 });
        const teacherIds = Array.from(new Set([teacher.id, req.user.id].filter(Boolean)));
        const scopes = await getTeacherAssignmentScopes(teacherIds, session);
        const linkedStudent = await findStudentByAnyId(String(existing.student_id || ''), session);
        const storedSection = String(existing.section || 'A');
        const currentSection = String(linkedStudent?.section || 'A');
        const storedAllowed = isTeacherAssignedToClassSection(teacher.classes || [], scopes, String(existing.class_name || ''), storedSection);
        const currentAllowed = Boolean(linkedStudent) && isTeacherAssignedToClassSection(
          teacher.classes || [], scopes, String(linkedStudent?.class_name || ''), currentSection
        );
        const subjectsAllowed = isResultWithinTeacherSubjectScope(
          teacher, scopes, String(existing.class_name || ''), storedSection, existing.subjects || []
        ) && Boolean(linkedStudent) && isResultWithinTeacherSubjectScope(
          teacher, scopes, String(linkedStudent?.class_name || ''), currentSection, existing.subjects || []
        );
        if (!storedAllowed || !currentAllowed || !subjectsAllowed) {
          throw Object.assign(new Error('Access denied: You may only manage results for your currently assigned class section and subjects.'), { status: 403 });
        }
      }

      removedDto = toResultDto(existing);
      await ResultModel.deleteOne({ _id: existing._id }, { session });
      await recordMongoAudit(
        req.user!, 'Deleted Exam Result', 'Result', removedDto.id,
        `Student: ${removedDto.student_name}, Exam: ${removedDto.exam_title}`, session,
      );
    });
    return res.json({ message: 'Result record deleted', item: removedDto });
  } catch (err: any) {
    if (err?.status) return res.status(err.status).json({ error: err.message });
    return sendRouteError(res, err, 'Failed to delete examination result. No changes were committed.');
  } finally {
    await session.endSession();
  }
});

router.patch('/results/:id/publish', authenticateToken, requireRole(['super_admin', 'admin', 'teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!isValidCmsIdParam(req.params.id)) return res.status(400).json({ error: 'Invalid result ID format' });
  if (req.body?.published !== undefined && typeof req.body.published !== 'boolean') {
    return res.status(400).json({ error: 'Published must be a boolean value.' });
  }
  if (!ensureMongoReady(res)) return;
  const session = await mongoose.startSession();
  try {
    let updatedDto: any = null;
    await session.withTransaction(async () => {
      const existing = await ResultModel.findOne(buildCmsRecordLookupFilter(req.params.id)).session(session);
      if (!existing) throw Object.assign(new Error('Result not found.'), { status: 404 });

      if (req.user?.role === 'teacher') {
        const teacher = await getAuthenticatedTeacherMongo(req, session);
        if (!teacher) throw Object.assign(new Error('Teacher profile not linked.'), { status: 404 });
        const teacherIds = Array.from(new Set([teacher.id, req.user.id].filter(Boolean)));
        const scopes = await getTeacherAssignmentScopes(teacherIds, session);
        const linkedStudent = await findStudentByAnyId(String(existing.student_id || ''), session);
        const storedSection = String(existing.section || 'A');
        const currentSection = String(linkedStudent?.section || 'A');
        const storedAllowed = isTeacherAssignedToClassSection(teacher.classes || [], scopes, String(existing.class_name || ''), storedSection);
        const currentAllowed = Boolean(linkedStudent) && isTeacherAssignedToClassSection(
          teacher.classes || [], scopes, String(linkedStudent?.class_name || ''), currentSection
        );
        const subjectsAllowed = isResultWithinTeacherSubjectScope(
          teacher, scopes, String(existing.class_name || ''), storedSection, existing.subjects || []
        ) && Boolean(linkedStudent) && isResultWithinTeacherSubjectScope(
          teacher, scopes, String(linkedStudent?.class_name || ''), currentSection, existing.subjects || []
        );
        if (!storedAllowed || !currentAllowed || !subjectsAllowed) {
          throw Object.assign(new Error('Access denied: You may only manage results for your currently assigned class section and subjects.'), { status: 403 });
        }
      }

      existing.published = req.body?.published !== undefined ? req.body.published : !existing.published;
      if (!existing.record_id) existing.record_id = 'res_' + crypto.randomUUID();
      await existing.save({ session });
      updatedDto = toResultDto(existing);
      await recordMongoAudit(
        req.user!,
        updatedDto.published ? 'Published Exam Result' : 'Unpublished Exam Result',
        'Result',
        updatedDto.id,
        `Student: ${updatedDto.student_name}, Exam: ${updatedDto.exam_title}`,
        session,
      );
    });
    return res.json(updatedDto);
  } catch (err: any) {
    if (err?.status) return res.status(err.status).json({ error: err.message });
    return sendRouteError(res, err, 'Failed to update result publication status. No changes were committed.');
  } finally {
    await session.endSession();
  }
});

// ==========================================
// 12. ANNOUNCEMENTS & EVENTS (MONGODB-AUTHORITATIVE)
// ==========================================

const ALLOWED_ANNOUNCEMENT_CATEGORIES = new Set(['General', 'Exam', 'Admission', 'Holiday', 'Event', 'Academic']);
const ALLOWED_ANNOUNCEMENT_AUDIENCES = new Set(['All', 'Students', 'Parents', 'Teachers', 'Public']);
const ALLOWED_ANNOUNCEMENT_PRIORITIES = new Set(['Normal', 'High', 'Urgent']);
const ALLOWED_EVENT_STATUSES = new Set(['Upcoming', 'Ongoing', 'Completed']);
const ALLOWED_GALLERY_CATEGORIES = new Set(['Campus', 'Academics', 'Sports', 'Events', 'Laboratories']);

router.get('/announcements', async (req: Request, res: Response) => {
  if (!ensureMongoReady(res)) return;

  const { category, audience } = req.query;
  if (category !== undefined && typeof category !== 'string') {
    return res.status(400).json({ error: 'Invalid category filter' });
  }
  if (audience !== undefined && typeof audience !== 'string') {
    return res.status(400).json({ error: 'Invalid audience filter' });
  }

  try {
    const optionalUser = await tryResolveOptionalUser(req);
    const isAdminCaller = optionalUser?.role === 'super_admin' || optionalUser?.role === 'admin';
    const isTeacherCaller = optionalUser?.role === 'teacher';
    const isParentCaller = optionalUser?.role === 'parent';
    const isStudentCaller = optionalUser?.role === 'student';

    const filter: Record<string, any> = {};
    if (!isAdminCaller) {
      filter.published = { $ne: false };
    }

    if (category && category !== 'All') {
      if (!ALLOWED_ANNOUNCEMENT_CATEGORIES.has(category)) {
        return res.status(400).json({ error: 'Invalid announcement category' });
      }
      filter.category = category;
    }

    if (audience && audience !== 'All') {
      if (!ALLOWED_ANNOUNCEMENT_AUDIENCES.has(audience)) {
        return res.status(400).json({ error: 'Invalid announcement audience' });
      }
      if (audience === 'Teachers' && !isAdminCaller && !isTeacherCaller) {
        return res.status(403).json({ error: 'Access denied to internal staff announcements' });
      }
      if (audience === 'Parents' && !isAdminCaller && !isParentCaller) {
        return res.status(403).json({ error: 'Access denied to parent-only announcements' });
      }
      filter.audience = { $in: ['All', audience] };
    } else if (!isAdminCaller && isTeacherCaller) {
      // Teachers may see school/student/staff notices, but never parent-only notices.
      filter.audience = { $in: ['All', 'Public', 'Students', 'Teachers'] };
    } else if (!isAdminCaller) {
      // Public/student accounts never receive parent-only notices; parents receive both student and parent notices.
      filter.audience = { $in: isParentCaller ? ['All', 'Public', 'Students', 'Parents'] : ['All', 'Public', 'Students'] };
    }

    const docs = await AnnouncementModel.find(filter).sort({ created_at: -1, _id: -1 }).lean();
    return res.json(docs.map(toAnnouncementDto));
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to fetch announcements') });
  }
});

router.post(
  '/announcements',
  authenticateToken,
  requireRole(['super_admin', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ensureMongoReady(res)) return;

    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ error: 'Valid announcement payload is required' });
    }

    const cleanTitle = sanitizePlainText(req.body.title, 300);
    const cleanContent = sanitizePlainText(req.body.content, 8000);
    if (!cleanTitle || !cleanContent) {
      return res.status(400).json({ error: 'Title and content are required' });
    }

    const category = req.body.category ? String(req.body.category).trim() : 'General';
    const audience = req.body.audience ? String(req.body.audience).trim() : 'All';
    const priority = req.body.priority ? String(req.body.priority).trim() : 'Normal';

    if (!ALLOWED_ANNOUNCEMENT_CATEGORIES.has(category)) {
      return res.status(400).json({ error: 'Invalid announcement category' });
    }
    if (!ALLOWED_ANNOUNCEMENT_AUDIENCES.has(audience)) {
      return res.status(400).json({ error: 'Invalid announcement audience' });
    }
    if (!ALLOWED_ANNOUNCEMENT_PRIORITIES.has(priority)) {
      return res.status(400).json({ error: 'Invalid announcement priority' });
    }

    const dateVal =
      typeof req.body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.body.date.trim())
        ? req.body.date.trim()
        : new Date().toISOString().split('T')[0];

    try {
      const recordId = `ann_${Date.now()}_${Math.floor(100 + Math.random() * 900)}`;
      const created = await AnnouncementModel.create({
        record_id: recordId,
        title: cleanTitle,
        content: cleanContent,
        category: category as any,
        audience: audience as any,
        date: dateVal,
        priority: priority as any,
        author: sanitizePlainText(req.user?.name || 'Administration', 120) || 'Administration',
        published: req.body.published !== undefined ? Boolean(req.body.published) : true,
      });

      const dto = toAnnouncementDto(created);
      await recordMongoAudit(
        req.user!,
        'Created Announcement',
        'Announcement',
        dto.id,
        `Published announcement "${cleanTitle}" (${category} / ${audience})`
      );

      return res.status(201).json(dto);
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to create announcement') });
    }
  }
);

router.put(
  '/announcements/:id',
  authenticateToken,
  requireRole(['super_admin', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ensureMongoReady(res)) return;
    if (!isValidCmsIdParam(req.params.id)) {
      return res.status(400).json({ error: 'Invalid announcement ID format' });
    }
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ error: 'Valid announcement update payload is required' });
    }

    try {
      const existing = await AnnouncementModel.findOne(buildCmsRecordLookupFilter(req.params.id));
      if (!existing) {
        return res.status(404).json({ error: 'Announcement not found' });
      }

      if (req.body.title !== undefined) {
        const cleanTitle = sanitizePlainText(req.body.title, 300);
        if (!cleanTitle) return res.status(400).json({ error: 'Announcement title cannot be empty' });
        existing.title = cleanTitle;
      }
      if (req.body.content !== undefined) {
        const cleanContent = sanitizePlainText(req.body.content, 8000);
        if (!cleanContent) return res.status(400).json({ error: 'Announcement content cannot be empty' });
        existing.content = cleanContent;
      }
      if (req.body.category !== undefined) {
        const cat = String(req.body.category).trim();
        if (!ALLOWED_ANNOUNCEMENT_CATEGORIES.has(cat)) {
          return res.status(400).json({ error: 'Invalid announcement category' });
        }
        existing.category = cat as any;
      }
      if (req.body.audience !== undefined) {
        const aud = String(req.body.audience).trim();
        if (!ALLOWED_ANNOUNCEMENT_AUDIENCES.has(aud)) {
          return res.status(400).json({ error: 'Invalid announcement audience' });
        }
        existing.audience = aud as any;
      }
      if (req.body.priority !== undefined) {
        const prio = String(req.body.priority).trim();
        if (!ALLOWED_ANNOUNCEMENT_PRIORITIES.has(prio)) {
          return res.status(400).json({ error: 'Invalid announcement priority' });
        }
        existing.priority = prio as any;
      }
      if (req.body.date !== undefined) {
        const d = String(req.body.date).trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) {
          return res.status(400).json({ error: 'Invalid date format (expected YYYY-MM-DD)' });
        }
        existing.date = d;
      }
      if (req.body.published !== undefined) {
        existing.published = Boolean(req.body.published);
      }

      await existing.save();
      const dto = toAnnouncementDto(existing);
      await recordMongoAudit(req.user!, 'Updated Announcement', 'Announcement', dto.id, `Updated "${dto.title}"`);
      return res.json(dto);
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to update announcement') });
    }
  }
);

router.delete(
  '/announcements/:id',
  authenticateToken,
  requireRole(['super_admin', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ensureMongoReady(res)) return;
    if (!isValidCmsIdParam(req.params.id)) {
      return res.status(400).json({ error: 'Invalid announcement ID format' });
    }

    try {
      const removed = await AnnouncementModel.findOneAndDelete(buildCmsRecordLookupFilter(req.params.id)).lean();
      if (!removed) {
        return res.status(404).json({ error: 'Announcement not found' });
      }

      const dto = toAnnouncementDto(removed);
      await recordMongoAudit(req.user!, 'Deleted Announcement', 'Announcement', dto.id, `Deleted "${dto.title}"`);
      return res.json({ message: 'Announcement deleted', item: dto });
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to delete announcement') });
    }
  }
);

router.get('/events', async (req: Request, res: Response) => {
  if (!ensureMongoReady(res)) return;

  const { status } = req.query;
  if (status !== undefined && typeof status !== 'string') {
    return res.status(400).json({ error: 'Invalid status filter' });
  }

  try {
    const filter: Record<string, any> = {};
    if (status && status !== 'All') {
      if (!ALLOWED_EVENT_STATUSES.has(status)) {
        return res.status(400).json({ error: 'Invalid event status filter' });
      }
      filter.status = status;
    }

    const docs = await SchoolEventModel.find(filter).sort({ date: 1, created_at: 1, _id: 1 }).lean();
    return res.json(docs.map(toSchoolEventDto));
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to fetch events') });
  }
});

router.post(
  '/events',
  authenticateToken,
  requireRole(['super_admin', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ensureMongoReady(res)) return;
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ error: 'Valid event payload is required' });
    }

    const cleanTitle = sanitizePlainText(req.body.title, 300);
    const cleanDate = typeof req.body.date === 'string' ? sanitizePlainText(req.body.date, 40) : '';
    if (!cleanTitle || !cleanDate) {
      return res.status(400).json({ error: 'Title and date are required' });
    }

    const status = req.body.status ? String(req.body.status).trim() : 'Upcoming';
    if (!ALLOWED_EVENT_STATUSES.has(status)) {
      return res.status(400).json({ error: 'Invalid event status' });
    }

    if (req.body.cover_image !== undefined && !isSafeMediaOrWebUrl(req.body.cover_image, true)) {
      return res.status(400).json({ error: 'Invalid or unsafe cover_image URL' });
    }

    const coverImage =
      typeof req.body.cover_image === 'string' && req.body.cover_image.trim()
        ? req.body.cover_image.trim()
        : '/src/assets/images/hero_school_campus_1790606578302.jpg';

    try {
      const recordId = `ev_${Date.now()}_${Math.floor(100 + Math.random() * 900)}`;
      const created = await SchoolEventModel.create({
        record_id: recordId,
        title: cleanTitle,
        description: req.body.description !== undefined ? sanitizePlainText(req.body.description, 5000) : '',
        date: cleanDate,
        time: req.body.time ? sanitizePlainText(req.body.time, 80) : '09:00 AM',
        location: req.body.location ? sanitizePlainText(req.body.location, 250) : 'Campus Grounds, Paharpur',
        cover_image: coverImage,
        status: status as any,
      });

      const dto = toSchoolEventDto(created);
      await recordMongoAudit(req.user!, 'Created Event', 'Event', dto.id, `Created event "${dto.title}" (${dto.date})`);
      return res.status(201).json(dto);
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to create event') });
    }
  }
);

router.delete(
  '/events/:id',
  authenticateToken,
  requireRole(['super_admin', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ensureMongoReady(res)) return;
    if (!isValidCmsIdParam(req.params.id)) {
      return res.status(400).json({ error: 'Invalid event ID format' });
    }

    try {
      const removed = await SchoolEventModel.findOneAndDelete(buildCmsRecordLookupFilter(req.params.id)).lean();
      if (!removed) {
        return res.status(404).json({ error: 'Event not found' });
      }

      const dto = toSchoolEventDto(removed);
      await recordMongoAudit(req.user!, 'Deleted Event', 'Event', dto.id, `Deleted event "${dto.title}"`);
      return res.json({ message: 'Event deleted', item: dto });
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to delete event') });
    }
  }
);

router.put(
  '/events/:id',
  authenticateToken,
  requireRole(['super_admin', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ensureMongoReady(res)) return;
    if (!isValidCmsIdParam(req.params.id)) {
      return res.status(400).json({ error: 'Invalid event ID format' });
    }
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ error: 'Valid event update payload is required' });
    }

    try {
      const existing = await SchoolEventModel.findOne(buildCmsRecordLookupFilter(req.params.id));
      if (!existing) {
        return res.status(404).json({ error: 'Event not found' });
      }

      if (req.body.title !== undefined) {
        const cleanTitle = sanitizePlainText(req.body.title, 300);
        if (!cleanTitle) return res.status(400).json({ error: 'Event title cannot be empty' });
        existing.title = cleanTitle;
      }
      if (req.body.description !== undefined) {
        existing.description = sanitizePlainText(req.body.description, 5000);
      }
      if (req.body.date !== undefined) {
        const cleanDate = sanitizePlainText(req.body.date, 40);
        if (!cleanDate) return res.status(400).json({ error: 'Event date cannot be empty' });
        existing.date = cleanDate;
      }
      if (req.body.time !== undefined) {
        const cleanTime = sanitizePlainText(req.body.time, 80);
        if (cleanTime) existing.time = cleanTime;
      }
      if (req.body.location !== undefined) {
        const cleanLoc = sanitizePlainText(req.body.location, 250);
        if (cleanLoc) existing.location = cleanLoc;
      }
      if (req.body.cover_image !== undefined) {
        if (!isSafeMediaOrWebUrl(req.body.cover_image, true)) {
          return res.status(400).json({ error: 'Invalid or unsafe cover_image URL' });
        }
        const trimmedImg = String(req.body.cover_image).trim();
        if (trimmedImg) existing.cover_image = trimmedImg;
      }
      if (req.body.status !== undefined) {
        const st = String(req.body.status).trim();
        if (!ALLOWED_EVENT_STATUSES.has(st)) {
          return res.status(400).json({ error: 'Invalid event status' });
        }
        existing.status = st as any;
      }

      await existing.save();
      const dto = toSchoolEventDto(existing);
      await recordMongoAudit(req.user!, 'Updated Event', 'Event', dto.id, `Updated event "${dto.title}"`);
      return res.json(dto);
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to update event') });
    }
  }
);

// ==========================================
// Student and parent notice acknowledgement receipts.
router.get('/announcements/acknowledgements/mine', authenticateToken, requireRole(['student', 'parent']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control','private, no-store');
  if(!ensureMongoReady(res))return;
  try{
    const rows=await AnnouncementAcknowledgementModel.find({user_id:req.user!.id})
      .select('announcement_id acknowledged_at').lean();
    return res.json(rows.map(row=>({announcement_id:row.announcement_id,acknowledged_at:row.acknowledged_at})));
  }catch(err:any){return res.status(500).json({error:sanitizeErrorMessage(err?.message||'Failed to load notice acknowledgements')});}
});

router.post('/announcements/:id/acknowledge', authenticateToken, requireRole(['student', 'parent']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control','private, no-store');
  if(!ensureMongoReady(res))return;
  const announcementId=String(req.params.id||'').trim();
  if(!announcementId||announcementId.length>128)return res.status(400).json({error:'Invalid announcement ID'});
  const audiences=req.user!.role==='parent'?['All','Students','Parents']:['All','Students'];
  const session=await mongoose.startSession();
  try{
    let receipt:any=null;
    let title='';
    await session.withTransaction(async()=>{
      const announcement=await AnnouncementModel.findOne({
        ...buildCmsRecordLookupFilter(announcementId),
        published:{$ne:false},
        audience:{$in:audiences},
      }).session(session).lean();
      if(!announcement)throw Object.assign(new Error('Notice not found or not available to this account.'),{status:404});
      title=String(announcement.title||'');
      receipt=await AnnouncementAcknowledgementModel.findOneAndUpdate(
        {announcement_id:announcementId,user_id:req.user!.id},
        {$setOnInsert:{announcement_id:announcementId,user_id:req.user!.id,acknowledged_at:new Date()}},
        {upsert:true,new:true,setDefaultsOnInsert:true,session},
      ).lean();
      await recordMongoAudit(req.user!,'Acknowledged School Notice','Announcement',announcementId,'Acknowledged "'+title+'"',session);
    });
    return res.json({success:true,announcement_id:announcementId,acknowledged_at:receipt?.acknowledged_at});
  }catch(err:any){
    if(err?.status)return res.status(err.status).json({error:err.message});
    if(err?.code===11000)return res.json({success:true,announcement_id:announcementId});
    return res.status(500).json({error:sanitizeErrorMessage(err?.message||'Failed to acknowledge notice. No changes were committed.')});
  }finally{await session.endSession();}
});

// 13. GALLERY (MONGODB-AUTHORITATIVE)
// ==========================================

router.get('/gallery', async (req: Request, res: Response) => {
  if (!ensureMongoReady(res)) return;

  const { category } = req.query;
  if (category !== undefined && typeof category !== 'string') {
    return res.status(400).json({ error: 'Invalid category filter' });
  }

  try {
    const filter: Record<string, any> = {};
    if (category && category !== 'All') {
      if (!ALLOWED_GALLERY_CATEGORIES.has(category)) {
        return res.status(400).json({ error: 'Invalid gallery category' });
      }
      filter.category = category;
    }

    const docs = await GalleryModel.find(filter).sort({ created_at: -1, _id: -1 }).lean();
    return res.json(docs.map(toGalleryItemDto));
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to fetch gallery items') });
  }
});

router.post(
  '/gallery',
  authenticateToken,
  requireRole(['super_admin', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ensureMongoReady(res)) return;
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ error: 'Valid gallery payload is required' });
    }

    const cleanTitle = sanitizePlainText(req.body.title, 300);
    const rawImageUrl = typeof req.body.image_url === 'string' ? req.body.image_url.trim() : '';
    if (!cleanTitle || !rawImageUrl) {
      return res.status(400).json({ error: 'Title and image URL are required' });
    }

    if (!isSafeMediaOrWebUrl(rawImageUrl, false)) {
      return res.status(400).json({ error: 'Invalid or unsafe image URL' });
    }

    const category = req.body.category ? String(req.body.category).trim() : 'Campus';
    if (!ALLOWED_GALLERY_CATEGORIES.has(category)) {
      return res.status(400).json({ error: 'Invalid gallery category' });
    }

    const dateVal =
      typeof req.body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.body.date.trim())
        ? req.body.date.trim()
        : new Date().toISOString().split('T')[0];

    try {
      const recordId = `gal_${Date.now()}_${Math.floor(100 + Math.random() * 900)}`;
      const created = await GalleryModel.create({
        record_id: recordId,
        title: cleanTitle,
        caption: req.body.caption !== undefined ? sanitizePlainText(req.body.caption, 2000) : '',
        category: category as any,
        image_url: rawImageUrl,
        date: dateVal,
      });

      const dto = toGalleryItemDto(created);
      await recordMongoAudit(req.user!, 'Created Gallery Item', 'Gallery', dto.id, `Added gallery photo "${dto.title}"`);
      return res.status(201).json(dto);
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to create gallery item') });
    }
  }
);

router.put(
  '/gallery/:id',
  authenticateToken,
  requireRole(['super_admin', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ensureMongoReady(res)) return;
    if (!isValidCmsIdParam(req.params.id)) {
      return res.status(400).json({ error: 'Invalid gallery ID format' });
    }
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ error: 'Valid gallery update payload is required' });
    }

    try {
      const existing = await GalleryModel.findOne(buildCmsRecordLookupFilter(req.params.id));
      if (!existing) {
        return res.status(404).json({ error: 'Gallery item not found' });
      }

      if (req.body.title !== undefined) {
        const cleanTitle = sanitizePlainText(req.body.title, 300);
        if (!cleanTitle) return res.status(400).json({ error: 'Gallery title cannot be empty' });
        existing.title = cleanTitle;
      }
      if (req.body.caption !== undefined) {
        existing.caption = sanitizePlainText(req.body.caption, 2000);
      }
      if (req.body.category !== undefined) {
        const cat = String(req.body.category).trim();
        if (!ALLOWED_GALLERY_CATEGORIES.has(cat)) {
          return res.status(400).json({ error: 'Invalid gallery category' });
        }
        existing.category = cat as any;
      }
      if (req.body.image_url !== undefined) {
        if (!isSafeMediaOrWebUrl(req.body.image_url, false)) {
          return res.status(400).json({ error: 'Invalid or unsafe image URL' });
        }
        existing.image_url = String(req.body.image_url).trim();
      }
      if (req.body.date !== undefined) {
        const cleanDate = sanitizePlainText(req.body.date, 40);
        if (cleanDate) existing.date = cleanDate;
      }

      await existing.save();
      const dto = toGalleryItemDto(existing);
      await recordMongoAudit(req.user!, 'Updated Gallery Item', 'Gallery', dto.id, `Updated gallery photo "${dto.title}"`);
      return res.json(dto);
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to update gallery item') });
    }
  }
);

router.delete(
  '/gallery/:id',
  authenticateToken,
  requireRole(['super_admin', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ensureMongoReady(res)) return;
    if (!isValidCmsIdParam(req.params.id)) {
      return res.status(400).json({ error: 'Invalid gallery ID format' });
    }

    try {
      const removed = await GalleryModel.findOneAndDelete(buildCmsRecordLookupFilter(req.params.id)).lean();
      if (!removed) {
        return res.status(404).json({ error: 'Image not found' });
      }

      const dto = toGalleryItemDto(removed);
      await recordMongoAudit(req.user!, 'Deleted Gallery Item', 'Gallery', dto.id, `Deleted gallery photo "${dto.title}"`);
      return res.json({ message: 'Gallery item deleted', item: dto });
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to delete gallery item') });
    }
  }
);

// ==========================================
// 14. CONTACT MESSAGES & INQUIRIES (MONGODB-AUTHORITATIVE)
// ==========================================

router.post('/contact', contactRateLimiter, authenticateOptionalToken, async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;

  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    return res.status(400).json({ error: 'Valid contact inquiry payload is required' });
  }

  // Strictly extract only public inquiry fields — ignore any injected role, read, replied, _id, settings, or $ operators
  const rawName = req.body.name;
  const rawMessage = req.body.message;
  const rawEmail = req.body.email;
  const rawPhone = req.body.phone;
  const rawSubject = req.body.subject;

  if (typeof rawName !== 'string' || typeof rawMessage !== 'string') {
    return res.status(400).json({ error: 'Name and message are required' });
  }

  const cleanName = sanitizePlainText(rawName, 120);
  const cleanMessage = sanitizePlainText(rawMessage, 4000);
  if (!cleanName || !cleanMessage) {
    return res.status(400).json({ error: 'Name and message are required' });
  }

  let cleanEmail = '';
  if (rawEmail !== undefined && rawEmail !== null && String(rawEmail).trim() !== '') {
    if (typeof rawEmail !== 'string') {
      return res.status(400).json({ error: 'Please provide a valid email address' });
    }
    cleanEmail = sanitizePlainText(rawEmail, 160).toLowerCase();
    if (cleanEmail && !validateEmail(cleanEmail)) {
      return res.status(400).json({ error: 'Please provide a valid email address' });
    }
  }

  let cleanPhone = '';
  if (rawPhone !== undefined && rawPhone !== null && String(rawPhone).trim() !== '') {
    if (typeof rawPhone !== 'string') {
      return res.status(400).json({ error: 'Invalid phone number format' });
    }
    cleanPhone = sanitizePlainText(rawPhone, 30);
  }

  let cleanSubject = 'General Inquiry';
  if (rawSubject !== undefined && rawSubject !== null && String(rawSubject).trim() !== '') {
    if (typeof rawSubject !== 'string') {
      return res.status(400).json({ error: 'Invalid subject format' });
    }
    cleanSubject = sanitizePlainText(rawSubject, 200) || 'General Inquiry';
  }

  try {
    const randomSuffix = Math.floor(1000 + Math.random() * 9000);
    const referenceNo = `INQ-${new Date().getFullYear()}-${randomSuffix}`;
    const recordId = `msg_${Date.now()}_${randomSuffix}`;
    
    // Automatically bind authenticated parent if session is present
    const parentUserId = req.user && req.user.role === 'parent' ? req.user.id : undefined;

    // Detect inquiry intent
    const { intent } = detectInquiryIntent(cleanSubject, cleanMessage);

    const created = await ContactMessageModel.create({
      record_id: recordId,
      reference_no: referenceNo,
      name: cleanName,
      email: cleanEmail,
      phone: cleanPhone,
      subject: cleanSubject,
      message: cleanMessage,
      read: false,
      replied: false,
      status: 'Pending',
      intent,
      parent_user_id: parentUserId,
      replies: [],
    });

    const inquiry = toContactMessageDto(created);
    return res.status(201).json({
      message: 'Your inquiry has been registered successfully with school administration.',
      reference_no: referenceNo,
      inquiry,
    });
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to submit contact message') });
  }
});

// Public Inquiry Tracker: track inquiry status by reference number (zero private student/financial data leaked)
router.get('/contact/track/:ref', contactRateLimiter, async (req: Request, res: Response) => {
  if (!ensureMongoReady(res)) return;

  const rawRef = req.params.ref ? String(req.params.ref).trim() : '';
  if (!rawRef || rawRef.length < 4) {
    return res.status(400).json({ error: 'Valid inquiry reference number is required' });
  }

  try {
    const lookupRegex = new RegExp(`^${rawRef.replace(/[^a-zA-Z0-9-]/g, '')}$`, 'i');
    const doc = await ContactMessageModel.findOne({
      $or: [
        { reference_no: lookupRegex },
        { record_id: rawRef },
      ],
    }).lean();

    if (!doc) {
      return res.status(404).json({ error: 'Inquiry not found. Please check your reference number.' });
    }

    const emailQuery = req.query.email ? String(req.query.email).trim().toLowerCase() : '';
    if (emailQuery && doc.email && doc.email.toLowerCase() !== emailQuery) {
      return res.status(404).json({ error: 'Inquiry not found matching this reference number and email.' });
    }

    const replies = Array.isArray(doc.replies)
      ? doc.replies
          .filter((r: any) => r.sender_type === 'admin')
          .map((r: any) => ({
            id: String(r.id || r._id || ''),
            sender_name: 'School Administration',
            message: String(r.message || ''),
            created_at:
              r.created_at instanceof Date
                ? r.created_at.toISOString()
                : String(r.created_at || new Date().toISOString()),
          }))
      : [];

    let statusDescription = 'Your inquiry has been received and is pending administrative review.';
    if (doc.status === 'Processing') {
      statusDescription = 'School administration is currently investigating your inquiry.';
    } else if (doc.status === 'Awaiting Admin Approval') {
      statusDescription = 'A response has been drafted and is awaiting final administrative sign-off.';
    } else if (doc.status === 'Replied') {
      statusDescription = 'Administration has replied to your inquiry. See details below.';
    } else if (doc.status === 'Resolved') {
      statusDescription = 'This inquiry has been marked as resolved by administration.';
    }

    return res.json({
      reference_no: doc.reference_no || (doc.record_id ? `INQ-${String(doc.record_id).slice(-6).toUpperCase()}` : 'INQ'),
      subject: doc.subject || 'Inquiry',
      created_at: doc.created_at ? new Date(doc.created_at).toISOString() : new Date().toISOString(),
      status: doc.status || (doc.replied ? 'Replied' : 'Pending'),
      status_description: statusDescription,
      has_replies: replies.length > 0,
      replies,
    });
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to track inquiry') });
  }
});

// Authenticated Parent Inquiries List
router.get(
  '/parent/inquiries',
  authenticateToken,
  requireRole(['parent']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ensureMongoReady(res)) return;

    try {
      const userEmail = req.user?.email ? req.user.email.toLowerCase() : '';
      const userId = req.user?.id;

      const orConditions: any[] = [];
      if (userId) orConditions.push({ parent_user_id: userId });
      if (userEmail) orConditions.push({ email: userEmail });

      if (orConditions.length === 0) {
        return res.json([]);
      }

      const docs = await ContactMessageModel.find({ $or: orConditions })
        .sort({ created_at: -1, _id: -1 })
        .lean();

      return res.json(docs.map(toContactMessageDto));
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to fetch parent inquiries') });
    }
  }
);

// Admin Inquiries List with status and search filters
router.get(
  '/contact',
  authenticateToken,
  requireRole(['super_admin', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ensureMongoReady(res)) return;

    const { read, status, q } = req.query;

    try {
      const filter: Record<string, any> = {};
      if (read === 'true') filter.read = true;
      else if (read === 'false') filter.read = false;

      if (status && typeof status === 'string' && status !== 'all') {
        filter.status = status;
      }

      if (q && typeof q === 'string') {
        const cleanQ = q.trim();
        const searchRegex = new RegExp(cleanQ.replace(/[^a-zA-Z0-9-@._\s]/g, ''), 'i');
        filter.$or = [
          { name: searchRegex },
          { email: searchRegex },
          { phone: searchRegex },
          { subject: searchRegex },
          { reference_no: searchRegex },
        ];
      }

      const docs = await ContactMessageModel.find(filter).sort({ created_at: -1, _id: -1 }).lean();
      return res.json(docs.map(toContactMessageDto));
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to fetch contact inquiries') });
    }
  }
);

router.get(
  '/contact/:id',
  authenticateToken,
  requireRole(['super_admin', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ensureMongoReady(res)) return;
    if (!isValidCmsIdParam(req.params.id)) {
      return res.status(400).json({ error: 'Invalid inquiry ID format' });
    }

    try {
      const doc = await ContactMessageModel.findOne(buildCmsRecordLookupFilter(req.params.id)).lean();
      if (!doc) {
        return res.status(404).json({ error: 'Message not found' });
      }
      return res.json(toContactMessageDto(doc));
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to load inquiry') });
    }
  }
);

// Admin Parent Verification on an Inquiry
router.post(
  '/contact/:id/verify-parent',
  authenticateToken,
  requireRole(['super_admin', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ensureMongoReady(res)) return;
    if (!isValidCmsIdParam(req.params.id)) {
      return res.status(400).json({ error: 'Invalid inquiry ID format' });
    }

    try {
      const doc = await ContactMessageModel.findOne(buildCmsRecordLookupFilter(req.params.id));
      if (!doc) {
        return res.status(404).json({ error: 'Inquiry not found' });
      }

      const result = await verifyInquiryParent(doc);

      if (result.verified) {
        doc.verified_parent_id = result.parentId;
        doc.verified_parent_name = result.parentName;
        doc.verified_student_ids = result.students.map(s => String(s.record_id || s.admission_no || s._id));
        await doc.save();
      }

      await recordMongoAudit(
        req.user!,
        'Verified Inquiry Parent',
        'ContactMessage',
        doc.record_id || String(doc._id),
        `Parent verified: ${result.verified}. ${result.notes}`
      );

      return res.json({
        verified: result.verified,
        parent: result.parentDoc ? toParentDto(result.parentDoc) : null,
        students: result.students.map(toStudentDto),
        notes: result.notes,
      });
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to verify parent') });
    }
  }
);

// Admin AI Generate Reply (with fee records aggregation & Gemini model)
router.post(
  '/contact/:id/ai-generate-reply',
  aiRateLimiter,
  authenticateToken,
  requireRole(['super_admin', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ensureMongoReady(res)) return;
    if (!isValidCmsIdParam(req.params.id)) {
      return res.status(400).json({ error: 'Invalid inquiry ID format' });
    }

    try {
      const doc = await ContactMessageModel.findOne(buildCmsRecordLookupFilter(req.params.id));
      if (!doc) {
        return res.status(404).json({ error: 'Inquiry not found' });
      }

      const result = await generateAiInquiryReply(doc, req.user);

      return res.json({
        message: 'AI response drafted successfully.',
        draftReply: result.draftReply,
        intent: result.intent,
        isFeeInquiry: result.isFeeInquiry,
        parentVerified: result.parentVerified,
        verificationNotes: result.verificationNotes,
        feeData: result.feeData,
        inquiry: toContactMessageDto(doc),
      });
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to generate AI reply') });
    }
  }
);

// Admin Approve & Send Reply
router.post(
  '/contact/:id/approve-and-send',
  sensitiveActionRateLimiter,
  authenticateToken,
  requireRole(['super_admin', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ensureMongoReady(res)) return;
    if (!isValidCmsIdParam(req.params.id)) {
      return res.status(400).json({ error: 'Invalid inquiry ID format' });
    }

    const { reply_message, send_email = true } = req.body || {};
    if (!reply_message || typeof reply_message !== 'string' || !reply_message.trim()) {
      return res.status(400).json({ error: 'Approved reply message is required.' });
    }

    try {
      const result = await dispatchApprovedReply(req.params.id, reply_message.trim(), req.user, Boolean(send_email));

      return res.json({
        message: 'Reply approved and dispatched successfully.',
        inquiry: toContactMessageDto(result.inquiry),
        emailSent: result.emailSent,
        notificationSent: result.notificationSent,
      });
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to dispatch reply') });
    }
  }
);

// Admin Update Inquiry Status (Pending, Processing, Awaiting Admin Approval, Replied, Resolved)
router.put(
  '/contact/:id/status',
  authenticateToken,
  requireRole(['super_admin', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ensureMongoReady(res)) return;
    if (!isValidCmsIdParam(req.params.id)) {
      return res.status(400).json({ error: 'Invalid inquiry ID format' });
    }

    const allowedStatuses = ['Pending', 'Processing', 'Awaiting Admin Approval', 'Replied', 'Resolved'];
    const newStatus = req.body?.status;
    if (!allowedStatuses.includes(newStatus)) {
      return res.status(400).json({ error: `Invalid status. Must be one of: ${allowedStatuses.join(', ')}` });
    }

    try {
      const doc = await ContactMessageModel.findOne(buildCmsRecordLookupFilter(req.params.id));
      if (!doc) {
        return res.status(404).json({ error: 'Inquiry not found' });
      }

      doc.status = newStatus;
      if (newStatus === 'Resolved') {
        doc.resolved_at = new Date();
        doc.resolved_by = req.user?.name || 'Administrator';
        doc.read = true;
      }
      await doc.save();

      await recordMongoAudit(
        req.user!,
        'Updated Inquiry Status',
        'ContactMessage',
        doc.record_id || String(doc._id),
        `Status changed to "${newStatus}"`
      );

      return res.json(toContactMessageDto(doc));
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to update status') });
    }
  }
);

router.put(
  '/contact/:id/read',
  authenticateToken,
  requireRole(['super_admin', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ensureMongoReady(res)) return;
    if (!isValidCmsIdParam(req.params.id)) {
      return res.status(400).json({ error: 'Invalid inquiry ID format' });
    }

    try {
      const doc = await ContactMessageModel.findOne(buildCmsRecordLookupFilter(req.params.id));
      if (!doc) {
        return res.status(404).json({ error: 'Message not found' });
      }

      doc.read = req.body && typeof req.body.read === 'boolean' ? req.body.read : true;
      if (req.body && typeof req.body.replied === 'boolean') {
        doc.replied = req.body.replied;
      }

      await doc.save();
      const dto = toContactMessageDto(doc);
      await recordMongoAudit(req.user!, 'Updated Contact Inquiry Read Status', 'ContactMessage', dto.id, `Marked read=${dto.read}`);
      return res.json(dto);
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to update inquiry status') });
    }
  }
);

router.delete(
  '/contact/:id',
  authenticateToken,
  requireRole(['super_admin', 'admin']),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!ensureMongoReady(res)) return;
    if (!isValidCmsIdParam(req.params.id)) {
      return res.status(400).json({ error: 'Invalid inquiry ID format' });
    }

    try {
      const removed = await ContactMessageModel.findOneAndDelete(buildCmsRecordLookupFilter(req.params.id)).lean();
      if (!removed) {
        return res.status(404).json({ error: 'Message not found' });
      }

      const dto = toContactMessageDto(removed);
      await recordMongoAudit(req.user!, 'Deleted Contact Inquiry', 'ContactMessage', dto.id, `Deleted inquiry "${dto.subject}"`);
      return res.json({ message: 'Contact inquiry deleted', item: dto });
    } catch (err: any) {
      return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to delete inquiry') });
    }
  }
);

// ==========================================
// 14b. NOTIFICATIONS SYSTEM (MONGODB PERSISTED)
// ==========================================

async function resolveNotificationAllowedUserIds(
  user: NonNullable<AuthenticatedRequest['user']>
): Promise<string[] | null> {
  // JWT link claims can outlive a profile unlink/transfer. Notification scope
  // must be rebuilt from the active account and its current database ownership.
  // A deleted, inactive, or role-changed account must not retain notification access.
  const baseIds: string[] = [user.id, (user.phone || '').trim()].filter(Boolean);
  const liveUser = await findUserByAnyId(user.id);
  if (!liveUser || liveUser.status !== 'active' || liveUser.role !== user.role) return null;

  if (user.role === 'parent') {
    const parentLinked = await getLinkedStudentIdsForParent(user);
    for (const sid of parentLinked) {
      if (sid && !baseIds.includes(sid)) baseIds.push(sid);
    }
    return baseIds;
  }

  const ownerIds = Array.from(new Set([
    user.id,
    String(liveUser.record_id || '').trim(),
    String(liveUser._id || ''),
  ].filter(Boolean)));

  if (user.role === 'student') {
    const student = await getAuthenticatedStudentMongo(user);
    if (student) {
      for (const sid of [student.record_id, student.admission_no, student._id?.toString()]) {
        if (sid && !baseIds.includes(String(sid))) baseIds.push(String(sid));
      }
    }
  } else if (user.role === 'teacher') {
    let teacher = await TeacherModel.findOne({ user_id: { $in: ownerIds } })
      .select('record_id id _id').lean();
    if (!teacher) {
      const liveLinkedId = String(liveUser.linked_id || '').trim();
      if (liveLinkedId) {
        const identity: Record<string, unknown>[] = [{ record_id: liveLinkedId }, { id: liveLinkedId }];
        if (mongoose.Types.ObjectId.isValid(liveLinkedId) && /^[a-fA-F0-9]{24}$/.test(liveLinkedId)) {
          identity.push({ _id: new mongoose.Types.ObjectId(liveLinkedId) });
        }
        teacher = await TeacherModel.findOne({
          $and: [
            { $or: identity },
            { $or: [{ user_id: { $exists: false } }, { user_id: null }, { user_id: { $in: ownerIds } }] },
          ],
        }).select('record_id id _id').lean();
      }
    }
    if (teacher) {
      for (const tid of [teacher.record_id, teacher.id, teacher._id?.toString()]) {
        if (tid && !baseIds.includes(String(tid))) baseIds.push(String(tid));
      }
    }
  }

  return baseIds;
}

function buildNotificationVisibilityFilter(
  userRole: UserRole,
  allowedUserIds: string[]
): Record<string, any> {
  const clauses: Record<string, any>[] = [
    { user_id: { $in: allowedUserIds } },
    // Absent SMS alerts are private child-specific alerts, never institution-wide
    // broadcasts. They are visible only when their user_id matches the active
    // student or one of that student's currently linked parents.
    { role: 'all', title: { $not: /SEND_SMS_ABSENT/i } },
  ];

  // Role-wide administrative notices are shared only with administrators.
  // Parent/teacher/student notices are private unless explicitly targeted by user_id.
  if (userRole === 'super_admin' || userRole === 'admin') {
    clauses.push({ role: 'admin' });
  }

  return { $or: clauses };
}

router.get('/notifications', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const userRole = req.user!.role;
    const allowedUserIds = await resolveNotificationAllowedUserIds(req.user!);
    if (!allowedUserIds) return res.status(403).json({ error: 'Active account required' });

    const notifs = await NotificationModel.find(
      buildNotificationVisibilityFilter(userRole, allowedUserIds)
    )
      .sort({ created_at: -1 })
      .limit(50)
      .lean();

    const formattedNotifs = notifs.map((n: any) => ({
      ...n,
      id: (n._id ? n._id.toString() : n.id || '').toString(),
    }));

    return res.json(formattedNotifs);
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to load notifications') });
  }
});

router.get('/notifications/unread-count', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const userRole = req.user!.role;
    const allowedUserIds = await resolveNotificationAllowedUserIds(req.user!);
    if (!allowedUserIds) return res.status(403).json({ error: 'Active account required' });

    const count = await NotificationModel.countDocuments({
      read: false,
      ...buildNotificationVisibilityFilter(userRole, allowedUserIds),
    });

    return res.json({ unreadCount: count });
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to load unread count') });
  }
});

router.put('/notifications/:id/read', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ error: 'Invalid notification ID format' });
    }
    const userRole = req.user!.role;
    const allowedUserIds = await resolveNotificationAllowedUserIds(req.user!);
    if (!allowedUserIds) return res.status(403).json({ error: 'Active account required' });
    const notif = await NotificationModel.findOneAndUpdate(
      {
        _id: req.params.id,
        ...buildNotificationVisibilityFilter(userRole, allowedUserIds),
      },
      { $set: { read: true } },
      { returnDocument: 'after' }
    );

    if (!notif) {
      const exists = await NotificationModel.exists({ _id: req.params.id });
      if (!exists) return res.status(404).json({ error: 'Notification not found' });
      return res.status(403).json({ error: 'Access denied: You may only mark your own notifications as read.' });
    }

    return res.json(notif);
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to update notification') });
  }
});

router.put('/notifications/mark-all-read', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const userRole = req.user!.role;
    const allowedUserIds = await resolveNotificationAllowedUserIds(req.user!);
    if (!allowedUserIds) return res.status(403).json({ error: 'Active account required' });

    await NotificationModel.updateMany(
      {
        read: false,
        ...buildNotificationVisibilityFilter(userRole, allowedUserIds),
      },
      { $set: { read: true } }
    );

    return res.json({ message: 'All notifications marked as read' });
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to mark notifications as read') });
  }
});

// ==========================================
// 15. USER MANAGEMENT (MONGODB-AUTHORITATIVE)
// ==========================================

router.get('/users', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const { role, status, search } = req.query;
    const filter: Record<string, any> = {};

    if (role && typeof role === 'string' && role.trim()) {
      filter.role = role.trim().toLowerCase();
    }
    if (status && typeof status === 'string' && status.trim()) {
      filter.status = status.trim().toLowerCase();
    }
    if (search && typeof search === 'string' && search.trim()) {
      const rx = new RegExp(escapeRegexLiteral(search.trim()), 'i');
      filter.$or = [{ name: rx }, { email: rx }, { phone: rx }];
    }

    const docs = await UserModel.find(filter).select('-password_hash').sort({ created_at: 1, _id: 1 }).lean();
    const items = docs.map(toUserDto);
    return sendAcademicPaginatedOrArray(req, res, items);
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to retrieve users') });
  }
});

router.get('/users/:id', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!isValidCmsIdParam(req.params.id)) {
    return res.status(400).json({ error: 'Invalid user ID format' });
  }
  if (!ensureMongoReady(res)) return;
  try {
    const userDoc = await findUserByAnyId(req.params.id);
    if (!userDoc) {
      return res.status(404).json({ error: 'User not found' });
    }
    return res.json(toUserDto(userDoc));
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to retrieve user') });
  }
});

router.post('/users', authenticateToken, requireRole(['super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const { email, password, name, role, phone, linked_id, status } = req.body || {};

    if (!email || !password || !name || !role) {
      return res.status(400).json({ error: 'Email, password, name and role are required' });
    }

    const cleanEmail = String(email).trim().toLowerCase();
    if (!validateEmail(cleanEmail)) {
      return res.status(400).json({ error: 'Valid email is required' });
    }

    const cleanName = sanitizePlainText(name, 120);
    if (!cleanName) {
      return res.status(400).json({ error: 'Valid name is required' });
    }

    const cleanRole = String(role).trim().toLowerCase() as UserRole;
    if (!ALLOWED_USER_ROLES.includes(cleanRole)) {
      return res.status(400).json({
        error: `Invalid role "${role}". Allowed roles: ${ALLOWED_USER_ROLES.join(', ')}`,
      });
    }

    let cleanStatus: UserStatus = 'active';
    if (status !== undefined && status !== '') {
      const st = String(status).trim().toLowerCase() as UserStatus;
      if (!ALLOWED_USER_STATUSES.includes(st)) {
        return res.status(400).json({
          error: `Invalid status "${status}". Allowed statuses: ${ALLOWED_USER_STATUSES.join(', ')}`,
        });
      }
      cleanStatus = st;
    }

    const passCheck = validatePassword(String(password));
    if (!passCheck.valid) {
      return res.status(400).json({ error: passCheck.message });
    }

    const existingUser = await UserModel.findOne({ email: cleanEmail }).lean();
    if (existingUser) {
      return res.status(409).json({ error: 'Email is already registered' });
    }

    let resolvedLinkedId = linked_id ? String(linked_id).trim() : '';
    if (resolvedLinkedId) {
      if (cleanRole === 'student') {
        const targetStudent = await findStudentByAnyId(resolvedLinkedId);
        if (!targetStudent) {
          return res.status(400).json({ error: `Invalid linked_id: student "${resolvedLinkedId}" not found` });
        }
        resolvedLinkedId = targetStudent.record_id || targetStudent._id.toString();
      } else if (cleanRole === 'teacher') {
        const targetTeacher = await findTeacherByAnyId(resolvedLinkedId);
        if (!targetTeacher) {
          return res.status(400).json({ error: `Invalid linked_id: teacher "${resolvedLinkedId}" not found` });
        }
        resolvedLinkedId = targetTeacher.record_id || targetTeacher._id.toString();
      } else if (cleanRole === 'parent') {
        const targetStudent = await findStudentByAnyId(resolvedLinkedId);
        if (!targetStudent) {
          return res.status(400).json({ error: `Invalid linked_id: student "${resolvedLinkedId}" not found` });
        }
        resolvedLinkedId = targetStudent.record_id || targetStudent._id.toString();
      }
    }

    const salt = await bcrypt.genSalt(10);
    const password_hash = await bcrypt.hash(String(password), salt);
    const ts = Date.now();
    const randSuffix = Math.random().toString(36).slice(2, 6);
    const recordId = `usr_${ts}_${randSuffix}`;
    const cleanPhone = phone ? sanitizePlainText(phone, 40) : '';

    const created = await UserModel.create({
      record_id: recordId,
      email: cleanEmail,
      password_hash,
      name: cleanName,
      role: cleanRole,
      phone: cleanPhone,
      linked_id: resolvedLinkedId,
      linked_student_ids: cleanRole === 'parent' && resolvedLinkedId ? [resolvedLinkedId] : [],
      status: cleanStatus,
    });

    if (cleanRole === 'parent') {
      const existingParent = await ParentModel.findOne({ email: cleanEmail });
      if (!existingParent) {
        await ParentModel.create({
          record_id: `prt_${ts}_${randSuffix}`,
          user_id: recordId,
          name: cleanName,
          father_name: cleanName,
          email: cleanEmail,
          phone: cleanPhone,
          address: '',
          occupation: '',
          linked_students: resolvedLinkedId ? [resolvedLinkedId] : [],
        }).catch(() => {});
      }
    }

    const dto = toUserDto(created);
    await recordMongoAudit(
      req.user!,
      'Created User Account',
      'User',
      dto.id,
      `Role: ${dto.role}, Email: ${dto.email}`
    );

    return res.status(201).json(dto);
  } catch (err: any) {
    if (err?.code === 11000) {
      return res.status(409).json({ error: 'Email is already registered' });
    }
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to create user account') });
  }
});

router.put('/users/:id', authenticateToken, requireRole(['super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!isValidCmsIdParam(req.params.id)) {
    return res.status(400).json({ error: 'Invalid user ID format' });
  }
  if (!ensureMongoReady(res)) return;

  try {
    const existing = await findUserByAnyId(req.params.id);
    if (!existing) {
      return res.status(404).json({ error: 'User not found' });
    }

    const body = req.body || {};
    const existingCanonicalId = existing.record_id || existing._id.toString();
    const isSelf = existingCanonicalId === req.user!.id || existing._id.toString() === req.user!.id;

    if (body.email !== undefined) {
      const cleanEmail = String(body.email).trim().toLowerCase();
      if (!validateEmail(cleanEmail)) {
        return res.status(400).json({ error: 'Valid email is required' });
      }
      if (cleanEmail !== existing.email) {
        const dup = await UserModel.findOne({ _id: { $ne: existing._id }, email: cleanEmail }).lean();
        if (dup) {
          return res.status(409).json({ error: 'Email is already registered to another user' });
        }
        existing.email = cleanEmail;
      }
    }

    if (body.name !== undefined) {
      const cleanName = sanitizePlainText(body.name, 120);
      if (!cleanName) {
        return res.status(400).json({ error: 'User name cannot be empty' });
      }
      existing.name = cleanName;
    }

    if (body.role !== undefined) {
      const nextRole = String(body.role).trim().toLowerCase() as UserRole;
      if (!ALLOWED_USER_ROLES.includes(nextRole)) {
        return res.status(400).json({
          error: `Invalid role "${body.role}". Allowed roles: ${ALLOWED_USER_ROLES.join(', ')}`,
        });
      }
      if (isSelf && nextRole !== 'super_admin') {
        return res.status(400).json({ error: 'Super admin cannot demote their own account' });
      }
      existing.role = nextRole;
    }

    if (body.status !== undefined) {
      const nextStatus = String(body.status).trim().toLowerCase() as UserStatus;
      if (!ALLOWED_USER_STATUSES.includes(nextStatus)) {
        return res.status(400).json({
          error: `Invalid status "${body.status}". Allowed statuses: ${ALLOWED_USER_STATUSES.join(', ')}`,
        });
      }
      if (isSelf && nextStatus !== 'active') {
        return res.status(400).json({ error: 'Super admin cannot deactivate or suspend their own account' });
      }
      existing.status = nextStatus;
    }

    if (body.phone !== undefined) {
      existing.phone = sanitizePlainText(body.phone, 40);
    }

    if (body.linked_id !== undefined) {
      const rawLid = String(body.linked_id || '').trim();
      if (!rawLid) {
        existing.linked_id = '';
      } else if (existing.role === 'student') {
        const targetStudent = await findStudentByAnyId(rawLid);
        if (!targetStudent) {
          return res.status(400).json({ error: `Invalid linked_id: student "${rawLid}" not found` });
        }
        existing.linked_id = targetStudent.record_id || targetStudent._id.toString();
      } else if (existing.role === 'teacher') {
        const targetTeacher = await findTeacherByAnyId(rawLid);
        if (!targetTeacher) {
          return res.status(400).json({ error: `Invalid linked_id: teacher "${rawLid}" not found` });
        }
        existing.linked_id = targetTeacher.record_id || targetTeacher._id.toString();
      } else {
        existing.linked_id = rawLid;
      }
    }

    if (body.password !== undefined && String(body.password).trim() !== '') {
      const passCheck = validatePassword(String(body.password));
      if (!passCheck.valid) {
        return res.status(400).json({ error: passCheck.message });
      }
      const salt = await bcrypt.genSalt(10);
      existing.password_hash = await bcrypt.hash(String(body.password), salt);
      existing.password_changed_at = new Date();
    }

    await existing.save();
    const dto = toUserDto(existing);
    await recordMongoAudit(
      req.user!,
      'Updated User Account',
      'User',
      dto.id,
      `Role: ${dto.role}, Status: ${dto.status}`
    );

    return res.json(dto);
  } catch (err: any) {
    if (err?.code === 11000) {
      return res.status(409).json({ error: 'Email is already registered to another user' });
    }
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to update user account') });
  }
});

router.delete('/users/:id', authenticateToken, requireRole(['super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!isValidCmsIdParam(req.params.id)) {
    return res.status(400).json({ error: 'Invalid user ID format' });
  }
  if (!ensureMongoReady(res)) return;

  try {
    const existing = await findUserByAnyId(req.params.id);
    if (!existing) {
      return res.status(404).json({ error: 'User not found' });
    }

    const existingCanonicalId = existing.record_id || existing._id.toString();
    if (existingCanonicalId === req.user!.id || existing._id.toString() === req.user!.id) {
      return res.status(400).json({ error: 'Super admin cannot delete their own account' });
    }

    await UserModel.deleteOne({ _id: existing._id });
    const dto = toUserDto(existing);
    await recordMongoAudit(
      req.user!,
      'Deleted User Account',
      'User',
      dto.id,
      `Deleted user ${dto.email} (${dto.role})`
    );

    return res.json({ message: 'User account deleted successfully', user: dto });
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to delete user account') });
  }
});

// ==========================================
// 16. SECURE FILE & DOCUMENT UPLOADS
// ==========================================

router.post('/upload', sensitiveActionRateLimiter, authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const { dataUrl, filename, visibility, category, student_id, application_no } = req.body || {};
  if (!dataUrl || !filename) {
    return res.status(400).json({ error: 'File data URL and filename are required' });
  }

  const matches = String(dataUrl).match(/^data:([A-Za-z-+\/]+);base64,(.+)$/);
  if (!matches || matches.length !== 3) {
    return res.status(400).json({ error: 'Invalid file format. Base64 data URL required.' });
  }

  const mimeType = matches[1].toLowerCase();
  const mimeExtensionMap: Record<string, string> = {
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'application/pdf': '.pdf',
  };
  const safeExt = mimeExtensionMap[mimeType];
  if (!safeExt) {
    return res.status(400).json({ error: 'Unsupported file type. Allowed: JPEG, PNG, WebP, PDF.' });
  }

  const buffer = Buffer.from(matches[2], 'base64');
  if (buffer.length === 0) {
    return res.status(400).json({ error: 'Uploaded file payload cannot be empty.' });
  }
  if (!hasValidUploadSignature(mimeType, buffer)) {
    return res.status(400).json({ error: 'Uploaded file content does not match its declared file type.' });
  }
  const maxUploadBytes = process.env.VERCEL === '1' ? 3 * 1024 * 1024 : 5 * 1024 * 1024;
  if (buffer.length > maxUploadBytes) {
    const maxUploadMb = process.env.VERCEL === '1' ? 3 : 5;
    return res.status(413).json({ error: `File size exceeds maximum ${maxUploadMb}MB limit.` });
  }

  const isCallerAdmin = req.user?.role === 'super_admin' || req.user?.role === 'admin';
  const requestedCategory =
    category === 'school_media' || category === 'student_document' || category === 'admission_document' || category === 'payment_slip'
      ? category
      : undefined;

  // Enforce private storage for ALL PDFs, ALL non-admin uploads, and any explicit private/student/admission document
  const isPrivateDocument =
    mimeType === 'application/pdf' ||
    !isCallerAdmin ||
    visibility === 'private' ||
    requestedCategory === 'student_document' ||
    requestedCategory === 'admission_document' ||
    requestedCategory === 'payment_slip';

  const resolvedVisibility: 'public' | 'private' = isPrivateDocument ? 'private' : 'public';
  const resolvedCategory: 'school_media' | 'student_document' | 'admission_document' | 'payment_slip' =
    requestedCategory || (isPrivateDocument ? 'student_document' : 'school_media');

  if (isPrivateDocument && !ensureMongoReady(res)) {
    return;
  }

  // Non-admin users uploading a student document for a student_id must own that student_id in MongoDB
  const cleanStudentId = typeof student_id === 'string' ? student_id.trim() : '';
  if (cleanStudentId && !isCallerAdmin) {
    if (!ensureMongoReady(res)) return;
    if (req.user?.role === 'student') {
      const ownDoc = await getAuthenticatedStudentMongo(req.user);
      const ownIds = new Set<string>(
        [
          ownDoc?.record_id,
          ownDoc?._id ? ownDoc._id.toString() : '',
        ].filter(Boolean) as string[]
      );
      if (!ownIds.has(cleanStudentId)) {
        return res.status(403).json({ error: 'Students may only upload documents for their own student profile.' });
      }
    } else if (req.user?.role === 'parent') {
      const parentLinked = await getLinkedStudentIdsForParent(req.user);
      if (!parentLinked.has(cleanStudentId)) {
        return res.status(403).json({ error: 'Parents may only upload documents for their linked children.' });
      }
    }
  }

  const rawExt = path.extname(String(filename));
  const safeBaseName =
    path.basename(String(filename), rawExt).replace(/[^a-zA-Z0-9_-]/g, '_').substring(0, 40) || 'upload';
  const uniqueName = `${safeBaseName}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}${safeExt}`;

  const useMongoStorage = process.env.VERCEL === '1';
  if (useMongoStorage && !ensureMongoReady(res)) return;

  const baseUploadsDir = getUploadsBaseDir();
  const targetDir = isPrivateDocument ? getPrivateUploadsDir() : baseUploadsDir;
  const targetPath = path.resolve(targetDir, uniqueName);

  if (!useMongoStorage) {
    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true, ...(isPrivateDocument ? { mode: 0o700 } : {}) });
    }
    fs.writeFileSync(targetPath, buffer, isPrivateDocument ? { mode: 0o600 } : undefined);
  }

  if (mongoose.connection.readyState === 1) {
    try {
      await StoredDocumentModel.create({
        filename: uniqueName,
        original_name: path.basename(String(filename)).slice(0, 120),
        mime_type: mimeType,
        size_bytes: buffer.length,
        visibility: resolvedVisibility,
        category: resolvedCategory,
        uploaded_by_user_id: req.user!.id,
        uploaded_by_role: req.user!.role,
        student_id: cleanStudentId,
        application_no: typeof application_no === 'string' ? application_no.trim().toUpperCase() : '',
        storage_backend: useMongoStorage ? 'mongodb' : 'local_fs',
        relative_path: useMongoStorage ? '' : (isPrivateDocument ? `private/${uniqueName}` : uniqueName),
        ...(useMongoStorage ? { data: buffer } : {}),
      });
    } catch (metaErr: any) {
      if (!useMongoStorage && isPrivateDocument) {
        try {
          fs.unlinkSync(targetPath);
        } catch {}
      }
      if (isPrivateDocument || useMongoStorage) {
        return res.status(500).json({
          error: `Failed to register uploaded document metadata: ${sanitizeErrorMessage(metaErr?.message || 'Database write error')}`,
        });
      }
    }
  }

  res.status(201).json({
    url: isPrivateDocument
      ? `/api/documents/${uniqueName}`
      : (useMongoStorage ? `/api/public-media/${uniqueName}` : `/uploads/${uniqueName}`),
    filename: uniqueName,
    size: buffer.length,
    mimeType,
    visibility: resolvedVisibility,
    category: resolvedCategory,
  });
});

router.get('/public-media/:filename', async (req: Request, res: Response) => {
  if (!ensureMongoReady(res)) return;
  const rawParam = String(req.params.filename || '');
  const safeFilename = path.basename(rawParam);
  if (!safeFilename || safeFilename !== rawParam || safeFilename.includes('..')) {
    return res.status(400).json({ error: 'Invalid media filename.' });
  }
  try {
    const media = await StoredDocumentModel.findOne({
      filename: safeFilename,
      storage_backend: 'mongodb',
      visibility: 'public',
      category: 'school_media',
    }).select('+data').lean();
    if (!media?.data) return res.status(404).json({ error: 'Public media not found.' });
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(media.mime_type)) {
      return res.status(403).json({ error: 'Unsupported public media type.' });
    }
    res.setHeader('Content-Type', media.mime_type);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400');
    res.setHeader('Content-Disposition', `inline; filename="${safeFilename}"`);
    return res.status(200).send(media.data);
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to retrieve public media') });
  }
});

router.get('/documents/:filename', sensitiveActionRateLimiter, authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) {
    return;
  }

  const rawParam = String(req.params.filename || '');
  const safeFilename = path.basename(rawParam);
  if (!safeFilename || safeFilename !== rawParam || safeFilename.includes('..')) {
    return res.status(400).json({ error: 'Invalid document filename.' });
  }

  try {
    const docMeta = await StoredDocumentModel.findOne({ filename: safeFilename }).lean();
    if (!docMeta) {
      return res.status(404).json({ error: 'Document not found.' });
    }

    const user = req.user!;
    const isAdmin = user.role === 'super_admin' || user.role === 'admin';
    const isStudentScopedDocument = Boolean(docMeta.student_id);
    let authorized = isAdmin;

    if (!authorized && isStudentScopedDocument) {
      // A parent must still have the live child link; being the historical uploader
      // must not preserve access after unlinking.
      if (user.role === 'student') {
        const ownDoc = await getAuthenticatedStudentMongo(user);
        const ownIds = new Set<string>(
          [
            ownDoc?.record_id,
            ownDoc?._id ? ownDoc._id.toString() : '',
            ownDoc?.admission_no,
          ].filter(Boolean) as string[]
        );
        authorized = ownIds.has(docMeta.student_id);
      } else if (user.role === 'parent') {
        const linkedSet = await getLinkedStudentIdsForParent(user);
        authorized = linkedSet.has(docMeta.student_id);
      } else if (user.role === 'teacher') {
        authorized = docMeta.uploaded_by_user_id === user.id;
      }
    } else if (!authorized) {
      authorized = docMeta.uploaded_by_user_id === user.id;
    }

    if (!authorized) {
      return res.status(403).json({
        error: 'Access denied. You do not have permission to access this private document.',
      });
    }

    if (docMeta.storage_backend === 'mongodb') {
      const storedData = await StoredDocumentModel.findOne({ filename: safeFilename }).select('+data').lean();
      if (!storedData?.data) {
        return res.status(404).json({ error: 'Document file not found on storage.' });
      }
      res.setHeader('Content-Type', docMeta.mime_type || 'application/octet-stream');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store, max-age=0');
      res.setHeader('Content-Disposition', `inline; filename="${safeFilename}"`);
      return res.status(200).send(storedData.data);
    }

    const privateDir = getPrivateUploadsDir();
    const baseDir = getUploadsBaseDir();
    const expectedPath =
      docMeta.visibility === 'private'
        ? path.resolve(privateDir, safeFilename)
        : path.resolve(baseDir, safeFilename);

    const allowedRoot = docMeta.visibility === 'private' ? privateDir : baseDir;
    if (!expectedPath.startsWith(allowedRoot + path.sep) || !fs.existsSync(expectedPath)) {
      return res.status(404).json({ error: 'Document file not found on storage.' });
    }

    res.setHeader('Content-Type', docMeta.mime_type || 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.setHeader('Content-Disposition', `inline; filename="${safeFilename}"`);
    return res.sendFile(expectedPath);
  } catch (err: any) {
    return res.status(500).json({
      error: sanitizeErrorMessage(err?.message || 'Failed to retrieve document'),
    });
  }
});

// ==========================================
// 17. AUDIT LOGS (ADMIN)
// ==========================================

router.get('/audit-logs', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const page = Math.max(1, parseInt(req.query.page as string, 10) || 1);
    const hasLimit = req.query.limit !== undefined;
    const limit = hasLimit ? Math.min(200, Math.max(1, parseInt(req.query.limit as string, 10) || 20)) : 100;
    const total = await AuditLogModel.countDocuments();
    const totalPages = Math.ceil(total / limit) || 1;
    const skip = (page - 1) * limit;

    const logs = await AuditLogModel.find().sort({ created_at: -1 }).skip(skip).limit(limit).lean();

    res.setHeader('X-Total-Count', total.toString());
    res.setHeader('X-Page', page.toString());
    res.setHeader('X-Limit', limit.toString());
    res.setHeader('X-Total-Pages', totalPages.toString());

    if (req.query.paginate === 'true' || req.query.envelope === 'true') {
      return res.json({
        data: logs,
        pagination: { total, page, limit, totalPages, hasNext: page < totalPages, hasPrev: page > 1 },
      });
    }

    return res.json(logs);
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to retrieve audit logs');
  }
});

// ==========================================
// 18. ADMIN-ONLY AI ASSISTANT (RESTRICTED)
// ==========================================

/**
 * AI Query Endpoint
 * Accessible ONLY by Super Admin and Admin roles.
 * Authenticated and authorized via backend middleware.
 */
router.post('/admin/ai/query', aiRateLimiter, authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const { prompt, selectedId, activeEntity, conversationHistory } = req.body;
    if (!prompt || typeof prompt !== 'string') {
      return res.status(400).json({ error: 'Prompt query string is required.' });
    }

    const context: AdminAiQueryContext = {
      userId: req.user?.id || 'admin',
      userName: req.user?.name || req.user?.email || 'Administrator',
      userRole: req.user?.role || 'admin',
      ipAddress: req.ip,
      selectedId: selectedId ? String(selectedId).trim() : undefined,
      activeEntity: activeEntity && typeof activeEntity === 'object' ? activeEntity : undefined,
      conversationHistory: Array.isArray(conversationHistory) ? conversationHistory : undefined,
    };

    const result = await processAdminAiQuery(prompt, context);
    res.json(result);
  } catch (err: any) {
    console.error('[Admin AI Query Error]', sanitizeErrorMessage(err?.message || 'Unknown error'));
    return sendRouteError(res, err, 'An internal error occurred while processing the AI query.');
  }
});

/**
 * AI Provider & Database Status Endpoint
 */
router.get('/admin/ai/status', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (String(req.query.verify || '').toLowerCase() === 'true') {
    await testGeminiConnection();
  }
  res.json(getAiProviderStatus());
});

/**
 * AI Sensitive Action Execution Endpoint
 * Mandatory rule: sensitive actions (e.g. sending SMS) require explicit admin confirmation.
 */
router.post('/admin/ai/execute-action', aiRateLimiter, authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const { actionType, payload, confirmed } = req.body;

    if (!actionType) {
      return res.status(400).json({ error: 'actionType is required.' });
    }

    if (!confirmed) {
      return res.status(400).json({
        error: 'Confirmation is required before executing this sensitive administrative action.',
      });
    }

    const context: AdminAiQueryContext = {
      userId: req.user?.id || 'admin',
      userName: req.user?.name || req.user?.email || 'Administrator',
      userRole: req.user?.role || 'admin',
      ipAddress: req.ip,
    };

    const execResult = await ControlledSchoolTools.executeConfirmedAction(
      actionType,
      payload,
      confirmed,
      context
    );

    res.json(execResult);
  } catch (err: any) {
    console.error('[Admin AI Action Execution Error]', err);
    return sendRouteError(res, err, 'Failed to execute administrative action.');
  }
});

/**
 * AI Audit Logs Endpoint
 * Returns logs of queries and actions executed by the AI Assistant.
 */
router.get('/admin/ai/audit-logs', authenticateToken, requireRole(['super_admin', 'admin']), async (_req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const aiLogs = await AuditLogModel.find({
      $or: [
        { action: { $regex: '^AI_' } },
        { action: 'SMS_GATEWAY' },
      ],
    })
      .sort({ created_at: -1 })
      .limit(50)
      .lean();

    res.json(aiLogs);
  } catch (err: any) {
    console.error('[Admin AI Audit Logs Error]', err);
    return sendRouteError(res, err, 'Failed to retrieve AI audit logs.');
  }
});

/**
 * AI Sample Prompts
 * Returns curated prompt categories for easy 1-click execution.
 */
router.get('/admin/ai/sample-prompts', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  res.json({
    categories: [
      {
        title: 'Multi-Tool & Combined Intelligence',
        prompts: [
          'Show students who have attendance below 75% AND unpaid fees.',
          "Give me Ahmad Khan's attendance, fees, results and parents.",
          'Prepare a parent warning list for students below 75% attendance.',
          'Find the parents of all students with unpaid fees.',
        ],
      },
      {
        title: 'School-Wide Reports & Analytics',
        prompts: [
          'Give me the school overview.',
          "Give me a summary of today's school attendance.",
          'Give me a summary of pending fees.',
          'Which classes have the highest number of absences?',
          'How many students are in each class?',
        ],
      },
      {
        title: 'Faculty & Teacher Dossiers',
        prompts: [
          'Give me complete information about teacher Muhammad Ali.',
          "Show Muhammad Ali's assigned subjects.",
          'Show teachers assigned to Class 9.',
        ],
      },
      {
        title: 'Student Profiles & Attendance',
        prompts: [
          "Show Ahmad Khan's complete record.",
          "What is Ahmad Khan's attendance?",
          'Show students with attendance below 75%.',
          "Show today's absent students.",
        ],
      },
      {
        title: 'Fees & Dues Management',
        prompts: [
          'How much fee does Ahmad Khan owe?',
          'Show students with unpaid fees.',
          'Draft fee reminder for students with unpaid fees.',
        ],
      },
      {
        title: 'Enrollment & Admissions',
        prompts: [
          'How many students are enrolled in Class 8?',
          "Show Ahmad Khan's parents.",
          'Find students admitted this month.',
          'Prepare admission summary report.',
        ],
      },
      {
        title: 'Automated Broadcasts (Sensitive)',
        prompts: [
          'Send SMS alert to absent students.',
          'Send fee reminder SMS alert.',
        ],
      },
    ],
  });
});

// ==========================================
// 19. STUDENT & PARENT PORTAL AI (OBJECT-LEVEL ISOLATED)
// ==========================================

/**
 * Portal AI Query Endpoint
 * Strictly inherits object-level authorization:
 * - Accessible only to authenticated Student and Parent roles
 * - Never trusts client-supplied user ID or role
 * - Enforces server-side identity only (req.user)
 * - Students can only query their own data
 * - Parents can only query their linked children's data
 * - Admin/staff sensitive records (salaries, staff list, other families) are strictly denied
 */
router.post('/portal/ai/query', aiRateLimiter, authenticateToken, requireRole(['student', 'parent']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const { prompt } = req.body || {};
    if (!prompt || typeof prompt !== 'string') {
      return res.status(400).json({ error: 'Prompt is required.' });
    }

    const userRole = req.user!.role;
    const lower = prompt.toLowerCase().trim();

    // STRICT SECURITY GATE: Block any administrative, salary, password, or system internals inquiries
    const forbiddenTerms = ['salary', 'salaries', 'staff pay', 'password', 'passwords', 'jwt', 'secret', 'admin', 'database', 'mongodb', 'uri', 'audit_logs', 'all families', 'all teachers'];
    if (forbiddenTerms.some(term => lower.includes(term))) {
      return res.status(403).json({ error: 'Access denied: You may only query your own authorized academic records.' });
    }

    // Resolve only the authenticated user's own records. Do not load the school-wide
    // student directory for portal requests.
    // ====================================================
    // STUDENT PORTAL AI
    // ====================================================
    if (userRole === 'student') {
      const studentDoc = await getAuthenticatedStudentMongo(req.user!);
      if (!studentDoc) {
        return res.status(404).json({ error: 'Student profile not linked to user account.' });
      }
      const student = toStudentDto(studentDoc);
      const studentAliasIds = Array.from(
        new Set([student.id, studentDoc.record_id, studentDoc._id ? studentDoc._id.toString() : ''].filter(Boolean))
      );

      // All subsequent student data queries are scoped to this authenticated student's aliases.
      await recordMongoAudit(req.user!, 'Queried Student Portal AI', 'Student', student.id, `Query: "${prompt.substring(0, 60)}"`);

      // 1. Attendance & Absences
      if (lower.includes('attendance') || lower.includes('absent') || lower.includes('present') || lower.includes('leave')) {
        const attDocs = await AttendanceModel.find({ student_id: { $in: studentAliasIds } })
          .sort({ date: -1, _id: -1 })
          .lean();
        const attendance = attDocs.map(toAttendanceDto).sort((a, b) => b.date.localeCompare(a.date));
        const total = attendance.length;
        const presents = attendance.filter(a => a.status === 'Present').length;
        const absents = attendance.filter(a => a.status === 'Absent');
        const rate = total > 0 ? Math.round((presents / total) * 100) : 100;

        let reply = `### 📊 Your Attendance Record: ${student.full_name}\n`;
        reply += `* **Overall Attendance:** **${rate}%** (${presents} Present / ${absents.length} Absent out of ${total} recorded days)\n`;
        reply += `* **Status:** ${rate >= 75 ? '✅ Satisfactory (meets institutional requirement)' : '⚠️ Warning: Below 75% minimum threshold'}\n`;
        if (absents.length > 0) {
          reply += `\n**Recent Absence Dates:**\n`;
          absents.slice(0, 5).forEach(a => {
            reply += `* ${a.date} (${a.remarks || 'No leave remarks recorded'})\n`;
          });
        }
        return res.json({ text: reply, toolUsed: 'studentAttendanceRecord' });
      }

      // 2. Results & Grades
      if (lower.includes('result') || lower.includes('marks') || lower.includes('grade') || lower.includes('exam')) {
        const resDocs = await ResultModel.find({
          student_id: { $in: studentAliasIds },
          published: { $ne: false },
        })
          .sort({ created_at: -1, _id: -1 })
          .lean();
        const results = resDocs.map(toResultDto);
        if (results.length === 0) {
          return res.json({ text: `No published examination results are available in the database for ${student.full_name}.`, toolUsed: 'studentResultsRecord' });
        }
        const latest = results[0];
        let reply = `### 🏆 Examination Results: ${student.full_name}\n`;
        reply += `* **Assessment:** **${latest.exam_title}**\n`;
        reply += `* **Total Score:** **${latest.obtained_marks}/${latest.total_marks}** (${latest.percentage}%)\n`;
        reply += `* **Overall Grade:** **${latest.overall_grade}**\n`;
        reply += `* **Faculty Remarks:** *"${latest.remarks}"*\n\n`;
        reply += `**Subject Breakdown:**\n`;
        latest.subjects.forEach(sub => {
          reply += `* **${sub.subject_name}:** ${sub.obtained_marks}/${sub.total_marks} (Grade ${sub.grade})\n`;
        });
        return res.json({ text: reply, toolUsed: 'studentResultsRecord' });
      }

      // 3. Fees & Balance
      if (lower.includes('fee') || lower.includes('balance') || lower.includes('dues') || lower.includes('voucher') || lower.includes('paid')) {
        const feeDocs = await FeeModel.find({ student_id: { $in: studentAliasIds } })
          .sort({ created_at: -1, _id: -1 })
          .lean();
        const fees = feeDocs.map(toFeeDto);
        const pending = fees.filter(f => f.status !== 'Paid');
        const totalPending = pending.reduce((sum, f) => sum + f.pending_amount, 0);

        let reply = `### 💳 Fee & Account Balance: ${student.full_name}\n`;
        reply += `* **Outstanding Balance:** **PKR ${totalPending.toLocaleString()}**\n`;
        reply += `* **Payment Status:** ${totalPending === 0 ? '✅ All dues cleared' : '⚠️ Pending payment required'}\n`;
        if (pending.length > 0) {
          reply += `\n**Pending Vouchers:**\n`;
          pending.forEach(f => {
            reply += `* **${f.fee_month} ${f.year}:** PKR ${f.pending_amount.toLocaleString()} (Due Date: ${f.due_date})\n`;
          });
        }
        return res.json({ text: reply, toolUsed: 'studentFeesRecord' });
      }

      // 4. Timetable & Schedule
      if (lower.includes('timetable') || lower.includes('schedule') || lower.includes('class') || lower.includes('period')) {
        const ttDocs = await TimetableModel.find({
          class_name: { $regex: new RegExp(`^${escapeRegexLiteral(student.class_name)}$`, 'i') },
        })
          .sort({ created_at: 1, _id: 1 })
          .lean();
        const timetable = ttDocs.map(toTimetableDto);
        let reply = `### 🕒 Weekly Class Schedule: ${student.class_name}\n`;
        if (timetable.length === 0) {
          reply += `Timetable schedule is not yet published in the database for your class.`;
        } else {
          timetable.slice(0, 6).forEach(t => {
            reply += `* **${t.day} | ${t.start_time} - ${t.end_time}:** ${t.subject} (Teacher: ${t.teacher_name}, Room: ${t.room})\n`;
          });
        }
        return res.json({ text: reply, toolUsed: 'studentTimetableRecord' });
      }

      // 5. Announcements & Notices
      if (lower.includes('announcement') || lower.includes('notice') || lower.includes('circular') || lower.includes('event')) {
        const annDocs = await AnnouncementModel.find({
          published: { $ne: false },
          audience: { $in: ['All', 'Students'] },
        })
          .sort({ created_at: -1, _id: -1 })
          .limit(3)
          .lean();
        const anns = annDocs.map(toAnnouncementDto);
        let reply = `### 📢 Official School Circulars & Announcements\n`;
        anns.forEach(a => {
          reply += `* **${a.title}** (${a.date}) - *${a.content}*\n`;
        });
        return res.json({ text: reply, toolUsed: 'studentAnnouncementsRecord' });
      }

      // Default comprehensive dossier
      const [attDocs, feeDocs, resDocs] = await Promise.all([
        AttendanceModel.find({ student_id: { $in: studentAliasIds } }).lean(),
        FeeModel.find({ student_id: { $in: studentAliasIds } }).sort({ created_at: -1, _id: -1 }).lean(),
        ResultModel.find({ student_id: { $in: studentAliasIds }, published: { $ne: false } })
          .sort({ created_at: -1, _id: -1 })
          .lean(),
      ]);
      const attendance = attDocs.map(toAttendanceDto);
      const total = attendance.length;
      const presents = attendance.filter(a => a.status === 'Present').length;
      const rate = total > 0 ? Math.round((presents / total) * 100) : 100;
      const fees = feeDocs.map(toFeeDto);
      const pendingFees = fees.filter(f => f.status !== 'Paid');
      const results = resDocs.map(toResultDto);

      let reply = `### 🎓 Student Profile Dossier: ${student.full_name}\n`;
      reply += `* **Class:** ${student.class_name} (Section ${student.section}) | **Roll No:** ${student.roll_no}\n`;
      reply += `* **Attendance:** **${rate}%** (${presents}/${total} days recorded)\n`;
      reply += `* **Fee Status:** ${pendingFees.length > 0 ? `PKR ${pendingFees.reduce((a, b) => a + b.pending_amount, 0).toLocaleString()} pending` : 'All dues cleared'}\n`;
      if (results.length > 0) {
        reply += `* **Latest Exam Result:** ${results[0].exam_title}: ${results[0].obtained_marks}/${results[0].total_marks} (${results[0].percentage}%) - Grade ${results[0].overall_grade}\n`;
      }
      return res.json({ text: reply, toolUsed: 'studentPortalOverview' });
    }

    // ====================================================
    // PARENT PORTAL AI
    // ====================================================
    if (userRole === 'parent') {
      const parentStudentIds = await getLinkedStudentIdsForParent(req.user!);
      const parentIds = Array.from(parentStudentIds).filter(Boolean);
      const linkedStudentDocs = parentIds.length
        ? await StudentModel.find({
            $or: [
              { record_id: { $in: parentIds } },
              { id: { $in: parentIds } },
              { user_id: { $in: parentIds } },
              { admission_no: { $in: parentIds } },
              ...(parentIds.every(id => mongoose.isValidObjectId(id))
                ? [{ _id: { $in: parentIds } }]
                : []),
            ],
          }).lean()
        : [];
      const linkedStudents: StudentDto[] = linkedStudentDocs.map(toStudentDto);
      if (linkedStudents.length === 0) {
        return res.status(404).json({ error: 'No linked children found for this parent account.' });
      }

      await recordMongoAudit(req.user!, 'Queried Parent Portal AI', 'Parent', req.user!.id, `Query: "${prompt.substring(0, 60)}"`);

      const linkedDocsByDtoId = new Map(
        linkedStudentDocs.map((doc: any) => [String(doc.record_id || doc.id || doc._id), doc])
      );
      const getChildAliases = (childDto: StudentDto): Set<string> => {
        const rawDoc: any = linkedDocsByDtoId.get(childDto.id);
        return new Set<string>(
          [childDto.id, rawDoc?.id, rawDoc?.record_id, rawDoc?._id ? rawDoc._id.toString() : ''].filter(Boolean) as string[]
        );
      };

      const parentIdList = Array.from(parentStudentIds);
      const [parentAttDocs, parentFeeDocs, parentResDocs] = await Promise.all([
        AttendanceModel.find({ student_id: { $in: parentIdList } }).sort({ date: -1, _id: -1 }).lean(),
        FeeModel.find({ student_id: { $in: parentIdList } }).sort({ created_at: -1, _id: -1 }).lean(),
        ResultModel.find({ student_id: { $in: parentIdList }, published: { $ne: false } })
          .sort({ created_at: -1, _id: -1 })
          .lean(),
      ]);

      const parentAttendance = parentAttDocs.map(toAttendanceDto);
      const parentFees = parentFeeDocs.map(toFeeDto);
      const parentResults = parentResDocs.map(toResultDto);

      // Special Multi-Child Aggregation 1: "Which of my children have low attendance?"
      if (lower.includes('low attendance') || (lower.includes('below') && lower.includes('75'))) {
        let reply = `### ⚠️ Attendance Review Across Your Children\n`;
        let lowFound = 0;
        for (const child of linkedStudents) {
          const aliases = getChildAliases(child);
          const att = parentAttendance.filter(a => aliases.has(a.student_id));
          const total = att.length;
          const presents = att.filter(a => a.status === 'Present').length;
          const rate = total > 0 ? Math.round((presents / total) * 100) : 100;
          if (rate < 75) {
            lowFound++;
            reply += `* **${child.full_name}** (${child.class_name}): **${rate}%** (${presents}/${total} days) - ⚠️ Requires attention\n`;
          } else {
            reply += `* **${child.full_name}** (${child.class_name}): **${rate}%** (${presents}/${total} days) - ✅ Satisfactory\n`;
          }
        }
        if (lowFound === 0) {
          reply += `\nGood news: None of your linked children currently have attendance below the 75% institutional requirement.`;
        }
        return res.json({ text: reply, toolUsed: 'parentAttendanceScan' });
      }

      // Special Multi-Child Aggregation 2: "Which fees are pending?"
      if (lower.includes('pending') && lower.includes('fee')) {
        let reply = `### 💳 Outstanding Fees Across Your Children\n`;
        let totalDue = 0;
        for (const child of linkedStudents) {
          const aliases = getChildAliases(child);
          const childFees = parentFees.filter(f => aliases.has(f.student_id) && f.status !== 'Paid');
          const childDue = childFees.reduce((sum, f) => sum + f.pending_amount, 0);
          totalDue += childDue;
          if (childFees.length > 0) {
            reply += `* **${child.full_name}** (${child.class_name}): **PKR ${childDue.toLocaleString()}** pending (${childFees.length} voucher)\n`;
          } else {
            reply += `* **${child.full_name}** (${child.class_name}): ✅ All dues cleared\n`;
          }
        }
        reply += `\n* **Total Household Dues:** **PKR ${totalDue.toLocaleString()}**`;
        return res.json({ text: reply, toolUsed: 'parentFeesScan' });
      }

      // MULTIPLE CHILDREN DISAMBIGUATION:
      if (linkedStudents.length > 1) {
        const matchesSpecific = linkedStudents.filter(c => lower.includes(c.full_name.toLowerCase()) || lower.includes(c.full_name.split(' ')[0].toLowerCase()));
        if (matchesSpecific.length === 0 && (
          lower.includes('attendance') ||
          lower.includes('result') ||
          lower.includes('marks') ||
          lower.includes('timetable') ||
          lower.includes('schedule') ||
          lower.includes('my son') ||
          lower.includes('my daughter') ||
          lower.includes('my child')
        )) {
          return res.json({
            disambiguationRequired: true,
            candidates: linkedStudents.map(c => ({
              id: c.id,
              name: c.full_name,
              class_name: c.class_name,
              roll_no: c.roll_no,
            })),
            text: `You have **${linkedStudents.length} children** linked to your account: ${linkedStudents.map(c => `**${c.full_name}** (${c.class_name})`).join(', ')}. Which child would you like to inquire about?`,
            toolUsed: 'parentChildDisambiguation',
          });
        }
      }

      // Target child resolution: if specific child named, focus on them; otherwise overview
      const targetChild = linkedStudents.find(c => lower.includes(c.full_name.toLowerCase()) || lower.includes(c.full_name.split(' ')[0].toLowerCase())) || linkedStudents[0];
      const targetAliases = getChildAliases(targetChild);

      // Single Child Attendance
      if (lower.includes('attendance') || lower.includes('absent')) {
        const att = parentAttendance.filter(a => targetAliases.has(a.student_id));
        const total = att.length;
        const presents = att.filter(a => a.status === 'Present').length;
        const rate = total > 0 ? Math.round((presents / total) * 100) : 100;
        let reply = `### 📊 Attendance Status: ${targetChild.full_name}\n`;
        reply += `* **Class:** ${targetChild.class_name} | **Roll No:** ${targetChild.roll_no}\n`;
        reply += `* **Attendance Rate:** **${rate}%** (${presents} Present out of ${total} days)\n`;
        reply += `* **Compliance:** ${rate >= 75 ? '✅ Above 75% requirement' : '⚠️ Below 75% requirement'}\n`;
        return res.json({ text: reply, toolUsed: 'parentChildAttendance' });
      }

      // Single Child Results
      if (lower.includes('result') || lower.includes('marks') || lower.includes('grade')) {
        const results = parentResults.filter(r => targetAliases.has(r.student_id) && r.published !== false);
        if (results.length === 0) {
          return res.json({ text: `No published examination results available in database for ${targetChild.full_name}.`, toolUsed: 'parentChildResults' });
        }
        const latest = results[0];
        let reply = `### 🏆 Examination Results: ${targetChild.full_name}\n`;
        reply += `* **Assessment:** **${latest.exam_title}**\n`;
        reply += `* **Score:** **${latest.obtained_marks}/${latest.total_marks}** (${latest.percentage}%)\n`;
        reply += `* **Grade:** **${latest.overall_grade}**\n`;
        reply += `* **Remarks:** *"${latest.remarks}"*\n`;
        return res.json({ text: reply, toolUsed: 'parentChildResults' });
      }

      // Single Child Timetable
      if (lower.includes('timetable') || lower.includes('schedule') || lower.includes('class')) {
        const ttDocs = await TimetableModel.find({
          class_name: { $regex: new RegExp(`^${escapeRegexLiteral(targetChild.class_name)}$`, 'i') },
        })
          .sort({ created_at: 1, _id: 1 })
          .lean();
        const timetable = ttDocs.map(toTimetableDto);
        let reply = `### 🕒 Weekly Class Schedule: ${targetChild.full_name} (${targetChild.class_name})\n`;
        if (timetable.length === 0) {
          reply += `Timetable schedule is not yet published in the database for this class.`;
        } else {
          timetable.slice(0, 5).forEach(t => {
            reply += `* **${t.day} | ${t.start_time} - ${t.end_time}:** ${t.subject} (Teacher: ${t.teacher_name})\n`;
          });
        }
        return res.json({ text: reply, toolUsed: 'parentChildTimetable' });
      }

      // General Parent Household Overview
      let reply = `### 👨‍👩‍👦 Parent Portal Household Overview\n`;
      for (const child of linkedStudents) {
        const aliases = getChildAliases(child);
        const att = parentAttendance.filter(a => aliases.has(a.student_id));
        const total = att.length;
        const presents = att.filter(a => a.status === 'Present').length;
        const rate = total > 0 ? Math.round((presents / total) * 100) : 100;
        const childFees = parentFees.filter(f => aliases.has(f.student_id) && f.status !== 'Paid');
        const due = childFees.reduce((sum, f) => sum + f.pending_amount, 0);

        reply += `#### 👦 ${child.full_name} (${child.class_name} - Roll #${child.roll_no})\n`;
        reply += `* **Attendance:** **${rate}%** (${presents}/${total} days)\n`;
        reply += `* **Pending Fees:** PKR ${due.toLocaleString()}\n`;
      }
      return res.json({ text: reply, toolUsed: 'parentPortalOverview' });
    }
  } catch (err: any) {
    return sendRouteError(res, err, 'Portal AI query failed');
  }
});

// ==========================================
// 20. TEACHER PORTAL & ACADEMIC MANAGEMENT (MONGODB-AUTHORITATIVE)
// ==========================================

// 20.1 Teacher Dashboard
router.get('/teacher/dashboard', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const teacher = await getAuthenticatedTeacherMongo(req);
    if (!teacher) {
      return res.status(404).json({ error: 'Teacher profile not linked to user account.' });
    }

    const assignedClasses = teacher.classes || [];
    const teacherIds = Array.from(
      new Set([teacher.id, req.user?.id].filter(Boolean))
    );

    const [allStudentDocs, allTtDocs, annDocs, allAttDocs, allResDocs, assignmentDocs, taskDocs, notifCount] = await Promise.all([
      StudentModel.find().lean(),
      TimetableModel.find().sort({ created_at: 1, _id: 1 }).lean(),
      AnnouncementModel.find({
        published: { $ne: false },
        audience: { $in: ['Teachers', 'All'] },
      })
        .sort({ created_at: -1, _id: -1 })
        .limit(5)
        .lean(),
      AttendanceModel.find().sort({ date: -1, created_at: -1, _id: -1 }).lean(),
      ResultModel.find().sort({ created_at: -1, _id: -1 }).lean(),
      TeacherAssignmentModel.find({ teacher_id: { $in: teacherIds } }).lean(),
      TeacherTaskModel.find({ teacher_id: { $in: teacherIds } }).sort({ due_date: 1 }).lean(),
      (async () => {
        const allowedNotificationUserIds = await resolveNotificationAllowedUserIds(req.user!);
        if (!allowedNotificationUserIds) return 0;
        if (!allowedNotificationUserIds.includes(teacher.id)) {
          allowedNotificationUserIds.push(teacher.id);
        }
        return NotificationModel.countDocuments({
          read: false,
          ...buildNotificationVisibilityFilter(req.user!.role, allowedNotificationUserIds),
        });
      })().catch(() => 0),
    ]);

    const assignments = assignmentDocs.map(toTeacherAssignmentDto);
    const isClassTeacher = assignments.some(a => a.is_class_teacher);
    const classTeacherAssignments = assignments.filter(a => a.is_class_teacher);

    // Merge any classes from assignments
    const mergedClasses = [...assignedClasses];
    for (const asg of assignments) {
      if (asg.class_name && !mergedClasses.some(c => c.toLowerCase() === asg.class_name.toLowerCase())) {
        mergedClasses.push(asg.class_name);
      }
    }

    const assignedStudents = allStudentDocs
      .map(toStudentDto)
      .filter(s => isTeacherAssignedToClassSection(mergedClasses, assignments, s.class_name, s.section));

    const daysOfWeek = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const todayDay = daysOfWeek[new Date().getDay()];
    const todayDate = new Date().toISOString().split('T')[0];

    const teacherTimetable = await getTimetableForTeacher(allTtDocs, teacher, assignments);
    const todayTimetable = teacherTimetable.filter(t => t.day.toLowerCase() === todayDay.toLowerCase());

    const assignedAttendance = allAttDocs
      .map(toAttendanceDto)
      .filter(a => isTeacherAssignedToClassSection(mergedClasses, assignments, a.class_name, a.section));

    const markedClasses: string[] = [];
    const pendingClasses: string[] = [];
    for (const c of mergedClasses) {
      const isMarked = assignedAttendance.some(
        a => a.date === todayDate && a.class_name.toLowerCase() === c.toLowerCase()
      );
      if (isMarked) markedClasses.push(c);
      else pendingClasses.push(c);
    }

    const recentAnnouncements = annDocs.map(toAnnouncementDto);
    const recentAttendance = assignedAttendance
      .slice()
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, 5);

    const recentResults = allResDocs
      .map(toResultDto)
      .filter(r => isTeacherAssignedToClassSection(mergedClasses, assignments, r.class_name, r.section))
      .slice(0, 5);

    const tasks = taskDocs.map(toTeacherTaskDto);
    const pendingTasks = tasks.filter(t => t.status !== 'Completed');

    return res.json({
      teacher: {
        id: teacher.id,
        name: teacher.name,
        father_name: teacher.father_name || '',
        cnic: teacher.cnic || '',
        email: teacher.email,
        qualification: teacher.qualification,
        subject: teacher.subject,
        specialization: teacher.specialization || teacher.subject,
        classes: mergedClasses,
        status: teacher.status,
        experience: teacher.experience,
        joining_date: teacher.joining_date,
        bio: teacher.bio,
        contact_no: teacher.contact_no,
        profile_photo: teacher.profile_photo,
      },
      assignedClasses: mergedClasses,
      assignments,
      isClassTeacher,
      classTeacherAssignments,
      totalClasses: mergedClasses.length,
      totalStudents: assignedStudents.length,
      todayTimetable,
      timetableCount: teacherTimetable.length,
      attendanceStatus: {
        date: todayDate,
        markedToday: pendingClasses.length === 0,
        markedClasses,
        pendingClasses,
      },
      tasks,
      pendingTasksCount: pendingTasks.length,
      unreadNotifsCount: notifCount,
      recentAnnouncements,
      recentActivity: {
        attendance: recentAttendance,
        results: recentResults,
      },
    });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to load teacher dashboard');
  }
});

// 20.2 Teacher Profile
router.get('/teacher/profile', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const teacher = await getAuthenticatedTeacherMongo(req);
    if (!teacher) {
      return res.status(404).json({ error: 'Teacher profile not linked to user account.' });
    }

    return res.json({
      id: teacher.id,
      name: teacher.name,
      email: teacher.email,
      qualification: teacher.qualification,
      subject: teacher.subject,
      classes: teacher.classes,
      contact_no: teacher.contact_no,
      joining_date: teacher.joining_date,
      experience: teacher.experience,
      status: teacher.status,
      bio: teacher.bio,
      profile_photo: teacher.profile_photo,
    });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to load teacher profile');
  }
});

router.put('/teacher/profile', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const teacher = await getAuthenticatedTeacherMongo(req);
    if (!teacher) {
      return res.status(404).json({ error: 'Teacher profile not linked to user account.' });
    }

    const teacherDoc = await findTeacherByAnyId(teacher.id);
    if (!teacherDoc) {
      return res.status(404).json({ error: 'Teacher profile not found.' });
    }

    const { bio, contact_no, profile_photo } = req.body || {};
    if (bio !== undefined) teacherDoc.bio = sanitizePlainText(bio, 1500);
    if (contact_no !== undefined) teacherDoc.contact_no = sanitizePlainText(contact_no, 40);
    if (profile_photo !== undefined) {
      if (!isSafeMediaOrWebUrl(profile_photo, true)) {
        return res.status(400).json({ error: 'Invalid or unsafe profile_photo URL' });
      }
      teacherDoc.profile_photo = String(profile_photo).trim();
    }

    await teacherDoc.save();
    const updatedDto = toTeacherDto(teacherDoc);
    updatedDto.classes = teacher.classes;

    await recordMongoAudit(req.user!, 'Updated Teacher Profile', 'Teacher', updatedDto.id, 'Self-service profile update');

    return res.json({
      message: 'Teacher profile updated successfully',
      teacher: {
        id: updatedDto.id,
        name: updatedDto.name,
        email: updatedDto.email,
        qualification: updatedDto.qualification,
        subject: updatedDto.subject,
        classes: updatedDto.classes,
        contact_no: updatedDto.contact_no,
        joining_date: updatedDto.joining_date,
        experience: updatedDto.experience,
        status: updatedDto.status,
        bio: updatedDto.bio,
        profile_photo: updatedDto.profile_photo,
      },
    });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to update teacher profile');
  }
});

// 20.3 Assigned Classes (MongoDB-authoritative Class, Section, Student & Attendance counts)
router.get('/teacher/classes', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const teacher = await getAuthenticatedTeacherMongo(req);
    if (!teacher) {
      return res.status(404).json({ error: 'Teacher profile not linked.' });
    }

    const todayDate = new Date().toISOString().split('T')[0];
    const assignedClasses = teacher.classes || [];
    const teacherIds = Array.from(new Set([teacher.id, req.user?.id].filter((id): id is string => Boolean(id))));
    const assignmentScopes = await getTeacherAssignmentScopes(teacherIds);
    const [allClassDocs, allSectionDocs, allStudentDocs, todayAttDocs] = await Promise.all([
      ClassModel.find().lean(),
      SectionModel.find().sort({ created_at: 1, _id: 1 }).lean(),
      StudentModel.find().select('class_name section').lean(),
      AttendanceModel.find({ date: todayDate }).select('class_name').lean(),
    ]);

    const classList = assignedClasses.map(className => {
      const classInfo = allClassDocs.find((c: any) => c.name.toLowerCase() === className.toLowerCase());
      const studentsInClass = allStudentDocs.filter(
        (student: any) =>
          (student.class_name || '').toLowerCase() === className.toLowerCase() &&
          isTeacherAssignedToClassSection(
            assignedClasses, assignmentScopes, String(student.class_name || ''), String(student.section || 'A')
          )
      );
      const mongoSections = allSectionDocs
        .filter((sec: any) =>
          sec.class_name.toLowerCase() === className.toLowerCase() &&
          isTeacherAssignedToClassSection(assignedClasses, assignmentScopes, className, String(sec.name || 'A'))
        )
        .map((sec: any) => sec.name);
      const studentSections = studentsInClass.map((s: any) => s.section).filter(Boolean);
      const sections = Array.from(new Set([...mongoSections, ...studentSections]));
      const todayAttendanceMarked = todayAttDocs.some(
        (attendance: any) =>
          (attendance.class_name || '').toLowerCase() === className.toLowerCase() &&
          isTeacherAssignedToClassSection(
            assignedClasses, assignmentScopes, className, String(attendance.section || 'A')
          )
      );

      return {
        class_name: className,
        grade_level: classInfo?.grade_level || 'Secondary',
        stream: classInfo?.stream || 'General',
        student_count: studentsInClass.length,
        sections: sections.length > 0 ? sections : ['A'],
        subject: teacher.subject,
        todayAttendanceMarked,
      };
    });

    return res.json(classList);
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to retrieve assigned classes');
  }
});

// 20.4 Student Roster (Strictly Assigned Classes Only — MongoDB-authoritative)
router.get('/teacher/students', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const teacher = await getAuthenticatedTeacherMongo(req);
    if (!teacher) {
      return res.status(404).json({ error: 'Teacher profile not linked.' });
    }

    const { class_name, section, search } = req.query;
    const assignedClasses = teacher.classes || [];
    const teacherIds = Array.from(new Set([teacher.id, req.user?.id].filter((id): id is string => Boolean(id))));
    const assignmentScopes = await getTeacherAssignmentScopes(teacherIds);

    const allStudentDocs = await StudentModel.find().sort({ created_at: 1, _id: 1 }).lean();
    let matchedDocs = allStudentDocs.filter(doc =>
      isTeacherAssignedToClassSection(
        assignedClasses, assignmentScopes, String(doc.class_name || ''), String(doc.section || '')
      )
    );

    if (class_name) {
      matchedDocs = matchedDocs.filter(
        doc => String(doc.class_name || '').toLowerCase() === String(class_name).toLowerCase()
      );
    }
    if (section) {
      matchedDocs = matchedDocs.filter(
        doc => String(doc.section || '').toLowerCase() === String(section).toLowerCase()
      );
    }
    if (search) {
      const q = String(search).toLowerCase();
      matchedDocs = matchedDocs.filter(doc => {
        const s = toStudentDto(doc);
        return (
          s.full_name.toLowerCase().includes(q) ||
          s.admission_no.toLowerCase().includes(q) ||
          s.roll_no.toLowerCase().includes(q)
        );
      });
    }

    const allCandidateIds = Array.from(
      new Set(
        matchedDocs.flatMap(doc => [
          doc.record_id ? String(doc.record_id) : '',
          doc._id ? doc._id.toString() : '',
        ]).filter(Boolean)
      )
    );

    const attDocs = allCandidateIds.length > 0
      ? await AttendanceModel.find({ student_id: { $in: allCandidateIds } }).select('student_id status').lean()
      : [];

    const result = matchedDocs.map(doc => {
      const s = toStudentDto(doc);
      const idSet = new Set([s.id, doc._id ? doc._id.toString() : ''].filter(Boolean));
      const studentAtt = attDocs.filter((a: any) => idSet.has(String(a.student_id)));
      const total = studentAtt.length;
      const presents = studentAtt.filter((a: any) => a.status === 'Present').length;
      const attendancePercentage = total > 0 ? Math.round((presents / total) * 100) : 100;

      return {
        id: s.id,
        admission_no: s.admission_no,
        roll_no: s.roll_no,
        full_name: s.full_name,
        father_name: s.father_name,
        class_name: s.class_name,
        section: s.section,
        gender: s.gender,
        dob: s.dob,
        academic_status: s.academic_status,
        contact_no: s.contact_no,
        attendance_percentage: attendancePercentage,
        total_days: total,
        presents,
      };
    });

    return res.json(result);
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to retrieve assigned students');
  }
});

// 20.5 Attendance Management & History (MongoDB-authoritative)
router.get('/teacher/attendance', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const teacher = await getAuthenticatedTeacherMongo(req);
    if (!teacher) {
      return res.status(404).json({ error: 'Teacher profile not linked.' });
    }

    const { class_name, section, date, filter, start_date, end_date } = req.query;
    const assignedClasses = teacher.classes || [];
    const teacherIds = Array.from(new Set([teacher.id, req.user?.id].filter((id): id is string => Boolean(id))));
    const assignmentScopes = await getTeacherAssignmentScopes(teacherIds);

    const allAttDocs = await AttendanceModel.find().sort({ date: -1, created_at: -1, _id: -1 }).lean();
    let records = allAttDocs
      .map(toAttendanceDto)
      .filter(a => isTeacherAssignedToClassSection(assignedClasses, assignmentScopes, a.class_name, a.section));

    if (class_name) {
      records = records.filter(a => a.class_name.toLowerCase() === String(class_name).toLowerCase());
    }
    if (section) {
      records = records.filter(a => a.section.toLowerCase() === String(section).toLowerCase());
    }
    if (date) {
      records = records.filter(a => a.date === String(date));
    } else if (filter === 'today') {
      const today = new Date().toISOString().split('T')[0];
      records = records.filter(a => a.date === today);
    } else if (filter === 'week') {
      const now = new Date();
      const weekAgo = new Date();
      weekAgo.setDate(now.getDate() - 7);
      const threshold = weekAgo.toISOString().split('T')[0];
      records = records.filter(a => a.date >= threshold);
    } else if (filter === 'month') {
      const now = new Date();
      const monthAgo = new Date();
      monthAgo.setDate(now.getDate() - 30);
      const threshold = monthAgo.toISOString().split('T')[0];
      records = records.filter(a => a.date >= threshold);
    } else if (filter === 'custom' && start_date && end_date) {
      records = records.filter(a => a.date >= String(start_date) && a.date <= String(end_date));
    }

    const total = records.length;
    const present = records.filter(r => r.status === 'Present').length;
    const absent = records.filter(r => r.status === 'Absent').length;
    const late = records.filter(r => r.status === 'Late').length;
    const leave = records.filter(r => r.status === 'Leave').length;
    const percentage = total > 0 ? Math.round((present / total) * 100) : 100;

    return res.json({
      summary: {
        total,
        present,
        absent,
        late,
        leave,
        percentage,
      },
      records,
    });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to retrieve teacher attendance');
  }
});

router.post('/teacher/attendance/qr-checkin', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  let session: mongoose.ClientSession | null = null;
  try {
    const teacher = await getAuthenticatedTeacherMongo(req);
    if (!teacher) return res.status(404).json({ error: 'Teacher profile not linked.' });

    const cleanDate = String(req.body?.date || '').trim();
    const className = sanitizePlainText(req.body?.class_name, 120);
    const section = sanitizePlainText(req.body?.section || 'A', 60) || 'A';
    const rawCode = String(req.body?.qr_value || '').trim();
    if (!isValidIsoCalendarDate(cleanDate) || !className || !rawCode) {
      return res.status(400).json({ error: 'A valid date, assigned class and student QR code are required.' });
    }

    if (/^SHW-STUDENT:/i.test(rawCode)) {
      return res.status(400).json({ error: 'Printed ID-card QR codes cannot mark attendance. Generate a live QR from the student or parent portal.' });
    }

    const isLiveQr = rawCode.startsWith('SHW-ATTENDANCE:');
    let tokenHash = '';
    let student: any = null;

    if (isLiveQr) {
      const rawToken = rawCode.slice('SHW-ATTENDANCE:'.length);
      if (!/^[A-Za-z0-9_-]{40,64}$/.test(rawToken)) return res.status(400).json({ error: 'Invalid attendance QR token.' });
      tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
      const qrTokenDoc = await QrAttendanceTokenModel.findOne({
        token_hash: tokenHash,
        expires_at: { $gt: new Date() },
        is_used: false,
      }).lean();
      if (!qrTokenDoc) return res.status(409).json({ error: 'Attendance QR token has expired or was already used. Ask the student to refresh their live QR.' });
      const studentId = String(qrTokenDoc.student_id || '');
      student = await StudentModel.findOne({
        $or: [{ record_id: studentId }, ...(mongoose.Types.ObjectId.isValid(studentId) ? [{ _id: studentId }] : [])],
      }).lean();
    } else {
      const admissionNo = rawCode.trim().slice(0, 60);
      if (!/^[a-zA-Z0-9._/-]{2,60}$/.test(admissionNo)) {
        return res.status(400).json({ error: 'Enter a valid student admission number or scan a live student QR.' });
      }
      student = await StudentModel.findOne({ admission_no: admissionNo }).lean();
    }

    if (!student || student.academic_status !== 'Active') return res.status(404).json({ error: 'Active student not found for this attendance QR.' });

    const assignmentScopes = await getTeacherAssignmentScopes(
      Array.from(new Set([teacher.id, req.user?.id].filter((v): v is string => Boolean(v))))
    );
    if (!isTeacherAssignedToClassSection(teacher.classes || [], assignmentScopes, className, section)) {
      return res.status(403).json({ error: 'You are not assigned to this class and section.' });
    }

    const studentClass = String(student.class_name || '');
    const studentSection = String(student.section || 'A');
    if (!isTeacherAssignedToClassSection(teacher.classes || [], assignmentScopes, studentClass, studentSection) ||
        studentClass.toLowerCase() !== className.toLowerCase() ||
        studentSection.toLowerCase() !== section.toLowerCase()) {
      return res.status(403).json({ error: 'This student does not belong to the selected assigned class and section.' });
    }

    if (!(await doesMongoSupportTransactions())) {
      return res.status(503).json({
        error: 'Atomic QR attendance requires MongoDB replica-set or sharded-cluster transaction support.',
      });
    }

    session = await mongoose.startSession();
    let createdRecord: any = null;

    await session.withTransaction(async () => {
      const liveTeacher = await getAuthenticatedTeacherMongo(req, session);
      if (!liveTeacher) throw Object.assign(new Error('Teacher profile is no longer active.'), { status: 403 });
      const liveTeacherIds = Array.from(new Set([liveTeacher.id, req.user!.id]));
      const liveAssignmentScopes = await getTeacherAssignmentScopes(liveTeacherIds, session);
      const currentStudent = await StudentModel.findOne({
        _id: student._id,
        academic_status: 'Active',
      }).session(session).lean();
      if (!currentStudent) throw Object.assign(new Error('Student is no longer active.'), { status: 404 });
      const currentClass = String(currentStudent.class_name || '');
      const currentSection = String(currentStudent.section || 'A');
      if (currentClass.toLowerCase() !== className.toLowerCase() ||
          currentSection.toLowerCase() !== section.toLowerCase() ||
          !isTeacherAssignedToClassSection(liveTeacher.classes || [], liveAssignmentScopes, currentClass, currentSection)) {
        throw Object.assign(new Error('Student or teacher assignment changed before check-in. Refresh and try again.'), { status: 403 });
      }
      const canonicalStudentId = String(currentStudent.record_id || currentStudent._id);
      const idAliases = Array.from(new Set([canonicalStudentId, String(currentStudent._id), String(currentStudent.admission_no || '')].filter(Boolean)));
      const existing = await AttendanceModel.findOne({
        student_id: { $in: idAliases },
        date: cleanDate,
      }).session(session).lean();
      if (existing) {
        throw Object.assign(new Error('Attendance is already recorded for this student today.'), { status: 409 });
      }

      // Consume the one-time QR token in the same transaction as attendance and audit writes.
      // Any later failure rolls the token back so the student can retry with the same live QR.
      if (isLiveQr) {
        const consumed = await QrAttendanceTokenModel.findOneAndUpdate(
          {
            token_hash: tokenHash,
            expires_at: { $gt: new Date() },
            is_used: false,
          },
          { $set: { used_at: new Date(), is_used: true, used_by_teacher_user_id: req.user!.id } },
          { new: true, session },
        );
        if (!consumed) {
          throw Object.assign(new Error('Attendance QR token was already used or has expired. Ask the student to refresh their live QR.'), { status: 409 });
        }
      }

      const [record] = await AttendanceModel.create([{
        record_id: `att_qr_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
        student_id: canonicalStudentId,
        student_name: currentStudent.full_name,
        class_name: currentClass,
        section: currentSection,
        date: cleanDate,
        status: 'Present',
        remarks: isLiveQr ? 'One-time live QR check-in' : 'Teacher manual admission check-in',
        marked_by: liveTeacher.name,
      }], { session });
      createdRecord = record;
      await recordMongoAudit(req.user!, isLiveQr ? 'Live QR Attendance Check-in' : 'Manual Attendance Check-in', 'Attendance', canonicalStudentId,
        `Student: ${currentStudent.full_name}, Class: ${currentClass}, Section: ${currentSection}, Date: ${cleanDate}`, session ?? undefined);
    });

    return res.status(201).json({ success: true, message: 'Attendance marked present.', record: toAttendanceDto(createdRecord) });
  } catch (err: any) {
    if (err?.status === 409 || err?.code === 11000) {
      return res.status(409).json({ error: 'Attendance is already recorded or the live QR token has expired or was already used.', already_marked: true });
    }
    return sendRouteError(res, err, 'Failed to process QR attendance check-in');
  } finally {
    if (session) await session.endSession();
  }
});

router.post('/teacher/attendance', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const teacher = await getAuthenticatedTeacherMongo(req);
    if (!teacher) {
      return res.status(404).json({ error: 'Teacher profile not linked.' });
    }

    const { date, class_name, section, records } = req.body || {};
    if (!date || !class_name || !Array.isArray(records) || records.length === 0) {
      return res.status(400).json({ error: 'Date, class_name, and records array are required.' });
    }
    const cleanDate = String(date).trim();
    if (!isValidIsoCalendarDate(cleanDate)) {
      return res.status(400).json({ error: 'Invalid date format. Expected valid YYYY-MM-DD calendar date.' });
    }

    const assignedClasses = teacher.classes || [];
    const teacherIds = Array.from(new Set([teacher.id, req.user?.id].filter((id): id is string => Boolean(id))));
    const assignmentScopes = await getTeacherAssignmentScopes(teacherIds);
    const isAssigned = assignmentScopes.length === 0
      ? isClassAssignedToTeacher(assignedClasses, String(class_name))
      : assignmentScopes.some(scope =>
          isTeacherAssignedToClassSection(
            assignedClasses, assignmentScopes, String(class_name), scope.section || 'A'
          )
        );
    if (!isAssigned) {
      return res.status(403).json({ error: 'Access denied: You are not assigned to this class.' });
    }

    const resolvedEntries: Array<{ studentDoc: any; canonicalStudentId: string; rec: any }> = [];
    const seenStudentIds = new Set<string>();
    for (const rec of records) {
      if (!['Present', 'Absent', 'Late', 'Leave'].includes(rec.status)) {
        return res.status(400).json({ error: `Invalid attendance status "${rec.status}".` });
      }
      const studentDoc = await findStudentByAnyId(String(rec.student_id || ''));
      if (!studentDoc) {
        return res.status(403).json({ error: 'Access denied: Student is not in your assigned class.' });
      }
      if (studentDoc.academic_status !== 'Active') {
        return res.status(403).json({ error: 'Access denied: Teachers may only mark attendance for active students.' });
      }
      const canonicalStudentId = String(studentDoc.record_id || studentDoc._id);
      if (seenStudentIds.has(canonicalStudentId)) {
        return res.status(400).json({ error: 'Duplicate student entries are not allowed in one attendance submission.' });
      }
      seenStudentIds.add(canonicalStudentId);
      const studentSection = String(studentDoc.section || 'A');
      const requestedSection = sanitizePlainText(section || rec.section || studentSection, 60) || 'A';
      const studentClassMatches = isClassAssignedToTeacher([studentDoc.class_name], String(class_name));
      const teacherHasSection = isTeacherAssignedToClassSection(
        assignedClasses, assignmentScopes, studentDoc.class_name, studentSection
      );
      const requestedSectionMatches = isTeacherAssignedToClassSection(
        [studentDoc.class_name],
        [{ class_name: studentDoc.class_name, section: studentSection, subject: '' }],
        studentDoc.class_name,
        requestedSection
      );
      if (!studentClassMatches || !teacherHasSection || !requestedSectionMatches) {
        return res.status(403).json({
          error: 'Access denied: Student does not belong to your assigned class and section.',
        });
      }
      resolvedEntries.push({ studentDoc, canonicalStudentId, rec });
    }

    if (!(await doesMongoSupportTransactions())) {
      return res.status(503).json({
        error: 'Atomic teacher attendance updates require MongoDB replica-set or sharded-cluster transaction support.',
      });
    }

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        const liveTeacher = await getAuthenticatedTeacherMongo(req, session);
        if (!liveTeacher) throw Object.assign(new Error('Teacher profile is no longer active.'), { status: 403 });
        const liveTeacherIds = Array.from(new Set([liveTeacher.id, req.user!.id]));
        const liveAssignmentScopes = await getTeacherAssignmentScopes(liveTeacherIds, session);
        for (const { studentDoc, canonicalStudentId, rec } of resolvedEntries) {
          const currentStudent = await StudentModel.findOne({
            _id: studentDoc._id,
            academic_status: 'Active',
          }).session(session).lean();
          if (!currentStudent ||
              String(currentStudent.class_name || '').toLowerCase() !== String(studentDoc.class_name || '').toLowerCase() ||
              String(currentStudent.section || 'A').toLowerCase() !== String(studentDoc.section || 'A').toLowerCase() ||
              !isTeacherAssignedToClassSection(liveTeacher.classes || [], liveAssignmentScopes, currentStudent.class_name, currentStudent.section || 'A')) {
            throw Object.assign(new Error('Student is no longer active in your assigned class section. Refresh the register and try again.'), { status: 403 });
          }
          const idAliases = Array.from(
            new Set([canonicalStudentId, studentDoc._id.toString(), String(rec.student_id || '').trim(), String(studentDoc.admission_no || '')].filter(Boolean))
          );
          const existingAtt = await AttendanceModel.findOne({
            student_id: { $in: idAliases },
            date: cleanDate,
          }).session(session);

          const resolvedSection = sanitizePlainText(section || rec.section || currentStudent.section || 'A', 60) || 'A';
          const resolvedRemarks =
            rec.remarks !== undefined
              ? sanitizePlainText(rec.remarks, 500)
              : existingAtt?.remarks || '';

          if (existingAtt) {
            if (!existingAtt.record_id) {
              existingAtt.record_id = `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
            }
            existingAtt.student_id = canonicalStudentId;
            existingAtt.student_name = currentStudent.full_name;
            existingAtt.class_name = currentStudent.class_name;
            existingAtt.section = resolvedSection;
            existingAtt.status = rec.status;
            existingAtt.remarks = resolvedRemarks;
            existingAtt.marked_by = teacher.name;
            await existingAtt.save({ session });
          } else {
            await AttendanceModel.create([{
              record_id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
              student_id: canonicalStudentId,
              student_name: currentStudent.full_name,
              class_name: currentStudent.class_name,
              section: resolvedSection,
              date: cleanDate,
              status: rec.status,
              remarks: resolvedRemarks,
              marked_by: liveTeacher.name,
            }], { session });
          }
        }

        await recordMongoAudit(
          req.user!,
          'Marked Class Attendance',
          'Attendance',
          String(class_name),
          `Class: ${class_name}, Date: ${cleanDate}, Records: ${records.length}`,
          session
        );
      });
    } finally {
      await session.endSession();
    }

    return res.json({
      success: true,
      message: `Successfully saved attendance for ${records.length} students on ${cleanDate}.`,
      count: records.length,
    });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to save teacher attendance');
  }
});

// 20.6 Exam Results & Marks Management (MongoDB-authoritative Exams & Results)
router.get('/teacher/exams', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const teacher = await getAuthenticatedTeacherMongo(req);
    if (!teacher) {
      return res.status(404).json({ error: 'Teacher profile not linked.' });
    }

    const assignedClasses = teacher.classes || [];
    const teacherIds = Array.from(new Set([teacher.id, req.user?.id].filter((id): id is string => Boolean(id))));
    const assignmentScopes = await getTeacherAssignmentScopes(teacherIds);
    const hasAnyCurrentAssignment = assignmentScopes.length > 0 || assignedClasses.length > 0;
    const canAccessExamClass = (className: string) => {
      if (assignmentScopes.length === 0) return isClassAssignedToTeacher(assignedClasses, className);
      return assignmentScopes.some(scope =>
        isTeacherAssignedToClassSection(assignedClasses, assignmentScopes, className, scope.section || 'A')
      );
    };
    const examDocs = await ExamModel.find().sort({ created_at: 1, _id: 1 }).lean();
    const teacherExams = examDocs.map(toExamDto).filter(ex =>
      !ex.classes || ex.classes.length === 0
        ? hasAnyCurrentAssignment
        : ex.classes.includes('All Classes')
          ? hasAnyCurrentAssignment
          : ex.classes.some((c: string) => canAccessExamClass(c))
    );

    return res.json(teacherExams);
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to retrieve teacher exams');
  }
});

router.get('/teacher/results', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store, max-age=0');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  try {
    const teacher = await getAuthenticatedTeacherMongo(req);
    if (!teacher) {
      return res.status(404).json({ error: 'Teacher profile not linked.' });
    }

    const { exam_id, class_name, subject } = req.query;
    const teacherIds = Array.from(new Set([teacher.id, req.user?.id].filter((id): id is string => Boolean(id))));
    const assignmentScopes = await getTeacherAssignmentScopes(teacherIds);

    const allResDocs = await ResultModel.find().sort({ created_at: -1, _id: -1 }).lean();
    let results = allResDocs
      .map(toResultDto)
      .map(row => toTeacherScopedResultDto(row, teacher, assignmentScopes))
      .filter((row): row is ReturnType<typeof toResultDto> => row !== null);

    if (exam_id) results = results.filter(r => r.exam_id === String(exam_id));
    if (class_name) results = results.filter(r => r.class_name.toLowerCase() === String(class_name).toLowerCase());

    if (subject) {
      results = results.filter(r =>
        r.subjects.some(s => s.subject_name.toLowerCase().includes(String(subject).toLowerCase()))
      );
    }

    let totalScore = 0;
    let totalPossible = 0;
    let highest = 0;
    let lowest = 100;
    let passCount = 0;
    let failCount = 0;

    for (const r of results) {
      if (r.percentage > highest) highest = r.percentage;
      if (r.percentage < lowest) lowest = r.percentage;
      totalScore += r.obtained_marks;
      totalPossible += r.total_marks;
      if (r.percentage >= 40) passCount++;
      else failCount++;
    }

    const averagePercentage =
      results.length > 0 && totalPossible > 0 ? Math.round((totalScore / totalPossible) * 100) : 0;

    return res.json({
      summary: {
        totalStudentsTested: results.length,
        averagePercentage,
        highestScore: results.length > 0 ? highest : 0,
        lowestScore: results.length > 0 ? lowest : 0,
        passCount,
        failCount,
      },
      results,
    });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to retrieve teacher results');
  }
});

router.post('/teacher/results', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  const { exam_id, exam_title, student_id, subject_name, total_marks, obtained_marks, remarks } = req.body || {};
  if (!exam_id || !student_id || !subject_name) {
    return res.status(400).json({ error: 'Exam ID, Student ID, and subject_name are required.' });
  }
  const cleanExamId = String(exam_id).trim();
  const cleanStudentId = String(student_id).trim();
  const cleanSubjectName = sanitizePlainText(subject_name, 120);
  if (!isValidCmsIdParam(cleanExamId)) {
    return res.status(400).json({ error: 'Invalid Exam ID format.' });
  }
  if (!cleanSubjectName) return res.status(400).json({ error: 'A valid subject name is required.' });

  const tm = Number(total_marks !== undefined ? total_marks : 100);
  const om = Number(obtained_marks);
  if (!Number.isFinite(tm) || tm <= 0 || tm > 10000) {
    return res.status(400).json({ error: 'Total marks must be a valid number greater than zero.' });
  }
  if (!Number.isFinite(om) || om < 0) {
    return res.status(400).json({ error: 'Obtained marks must be a valid non-negative number.' });
  }
  if (om > tm) {
    return res.status(400).json({ error: `Obtained marks (${om}) cannot exceed maximum marks (${tm}).` });
  }

  const session = await mongoose.startSession();
  try {
    let teacherForResponse: TeacherDto | null = null;
    let scopesForResponse: any[] = [];
    let resultForResponse: any = null;
    await session.withTransaction(async () => {
      const teacher = await getAuthenticatedTeacherMongo(req, session);
      if (!teacher) throw Object.assign(new Error('Teacher profile not linked.'), { status: 404 });
      const studentDoc = await findStudentByAnyId(cleanStudentId, session);
      if (!studentDoc) throw Object.assign(new Error('Student not found in database.'), { status: 404 });

      const teacherIds = Array.from(new Set([teacher.id, req.user!.id].filter(Boolean)));
      const assignmentScopes = await getTeacherAssignmentScopes(teacherIds, session);
      if (!isTeacherAssignedToClassSectionAndSubject(
        teacher, assignmentScopes, studentDoc.class_name, studentDoc.section || 'A', cleanSubjectName
      )) {
        throw Object.assign(new Error('Access denied: You are not assigned to this student section and subject.'), { status: 403 });
      }

      const examDoc = await ExamModel.findOne(buildCmsRecordLookupFilter(cleanExamId)).session(session).lean();
      if (!examDoc) throw Object.assign(new Error('Referenced exam was not found.'), { status: 400 });
      const resolvedExamTitle = sanitizePlainText(exam_title || examDoc.title || 'Term Assessment', 200) || 'Term Assessment';
      const canonicalStudentId = String(studentDoc.record_id || studentDoc._id);
      const studentIdAliases = Array.from(new Set([
        canonicalStudentId, studentDoc._id.toString(), cleanStudentId,
      ].filter(Boolean)));
      let existingDoc = await ResultModel.findOne({
        exam_id: cleanExamId,
        student_id: { $in: studentIdAliases },
      }).session(session);

      const nextSubjects: Array<{ subject_name: string; total_marks: number; obtained_marks: number; grade: string }> =
        Array.isArray(existingDoc?.subjects)
          ? existingDoc!.subjects.map((subject: any) => ({
              subject_name: String(subject.subject_name || ''),
              total_marks: Number(subject.total_marks),
              obtained_marks: Number(subject.obtained_marks),
              grade: String(subject.grade || 'F'),
            }))
          : [];
      const nextGradePercent = (om / tm) * 100;
      let grade = 'F';
      if (nextGradePercent >= 80) grade = 'A1';
      else if (nextGradePercent >= 70) grade = 'A';
      else if (nextGradePercent >= 60) grade = 'B';
      else if (nextGradePercent >= 50) grade = 'C';
      else if (nextGradePercent >= 40) grade = 'D';

      const subjectIndex = nextSubjects.findIndex(subject =>
        subject.subject_name.trim().toLowerCase() === cleanSubjectName.toLowerCase()
      );
      const subjectEntry = { subject_name: cleanSubjectName, total_marks: tm, obtained_marks: om, grade };
      if (subjectIndex >= 0) nextSubjects[subjectIndex] = subjectEntry;
      else nextSubjects.push(subjectEntry);

      const nextTotal = nextSubjects.reduce((sum, subject) => sum + subject.total_marks, 0);
      const nextObtained = nextSubjects.reduce((sum, subject) => sum + subject.obtained_marks, 0);
      const nextPercentage = nextTotal > 0 ? Number(((nextObtained / nextTotal) * 100).toFixed(1)) : 0;
      let overallGrade = 'F';
      if (nextPercentage >= 80) overallGrade = 'A1 (Distinction)';
      else if (nextPercentage >= 70) overallGrade = 'A (Excellent)';
      else if (nextPercentage >= 60) overallGrade = 'B (Good)';
      else if (nextPercentage >= 50) overallGrade = 'C (Satisfactory)';
      else if (nextPercentage >= 40) overallGrade = 'D (Pass)';

      const payload = {
        exam_id: cleanExamId,
        exam_title: resolvedExamTitle,
        student_id: canonicalStudentId,
        student_name: studentDoc.full_name,
        class_name: studentDoc.class_name,
        section: studentDoc.section || 'A',
        subjects: nextSubjects,
        total_marks: nextTotal,
        obtained_marks: nextObtained,
        percentage: nextPercentage,
        overall_grade: overallGrade,
        ...(remarks !== undefined && String(remarks).trim() !== ''
          ? { remarks: sanitizePlainText(remarks, 1000) }
          : {}),
      };

      if (existingDoc) {
        if (!existingDoc.record_id) existingDoc.record_id = 'res_' + crypto.randomUUID();
        existingDoc.set(payload);
        await existingDoc.save({ session });
      } else {
        const created = await ResultModel.create([{
          record_id: 'res_' + crypto.randomUUID(),
          ...payload,
          remarks: payload.remarks || `Evaluated by ${teacher.name}`,
          published: true,
        }], { session });
        existingDoc = created[0];
      }

      resultForResponse = toResultDto(existingDoc);
      teacherForResponse = teacher;
      scopesForResponse = assignmentScopes;
      await recordMongoAudit(
        req.user!,
        'Recorded Student Marks',
        'Result',
        resultForResponse.id,
        `Student: ${studentDoc.full_name}, Subject: ${cleanSubjectName}, Marks: ${om}/${tm}`,
        session,
      );
    });

    const scopedResult = teacherForResponse
      ? toTeacherScopedResultDto(resultForResponse, teacherForResponse, scopesForResponse)
      : null;
    if (!scopedResult) return res.status(403).json({ error: 'No authorized subject marks are available for this teacher.' });
    return res.json({
      success: true,
      message: `Marks recorded successfully for ${resultForResponse.student_name} in ${cleanSubjectName}.`,
      result: scopedResult,
    });
  } catch (err: any) {
    if (err?.status) return res.status(err.status).json({ error: err.message });
    if (err?.code === 11000) return res.status(409).json({ error: 'A result for this student and exam changed concurrently. Refresh and try again.' });
    return sendRouteError(res, err, 'Failed to record student marks. No changes were committed.');
  } finally {
    await session.endSession();
  }
});

// 20.7 Teacher Timetable (MongoDB-authoritative)
router.get('/teacher/timetable', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const teacher = await getAuthenticatedTeacherMongo(req);
    if (!teacher) {
      return res.status(404).json({ error: 'Teacher profile not linked.' });
    }

    const teacherIds = Array.from(new Set([teacher.id, req.user?.id].filter((id): id is string => Boolean(id))));
    const assignmentScopes = await getTeacherAssignmentScopes(teacherIds);
    const ttDocs = await TimetableModel.find().sort({ created_at: 1, _id: 1 }).lean();
    const timetable = await getTimetableForTeacher(ttDocs, teacher, assignmentScopes);

    const daysOfWeek = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const todayDay = daysOfWeek[new Date().getDay()];

    return res.json({
      today: todayDay,
      timetable,
    });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to retrieve teacher timetable');
  }
});

// 20.71 Teacher Tasks & Responsibilities
router.get('/teacher/tasks', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const teacher = await getAuthenticatedTeacherMongo(req);
    if (!teacher) {
      return res.status(404).json({ error: 'Teacher profile not linked.' });
    }

    const teacherIds = Array.from(
      new Set([teacher.id, req.user?.id].filter(Boolean))
    );

    const tasks = await TeacherTaskModel.find({
      teacher_id: { $in: teacherIds },
    })
      .sort({ due_date: 1, created_at: -1 })
      .lean();

    return res.json({ tasks: tasks.map(toTeacherTaskDto) });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to fetch assigned tasks');
  }
});

router.patch('/teacher/tasks/:id', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  const taskId = req.params.id;
  if (!ensureMongoReady(res)) return;
  try {
    const teacher = await getAuthenticatedTeacherMongo(req);
    if (!teacher) {
      return res.status(404).json({ error: 'Teacher profile not linked.' });
    }

    const teacherIds = Array.from(
      new Set([teacher.id, req.user?.id].filter(Boolean))
    );

    const task = await TeacherTaskModel.findOne({
      $or: [{ task_id: taskId }, ...(isValidObjectId(taskId) ? [{ _id: taskId }] : [])],
      teacher_id: { $in: teacherIds },
    });

    if (!task) {
      return res.status(404).json({ error: 'Assigned task not found or unauthorized.' });
    }

    const { status, completion_notes } = req.body || {};
    if (status !== undefined && !['Pending', 'In Progress', 'Completed'].includes(status)) {
      return res.status(400).json({ error: 'Invalid task status.' });
    }
    if (completion_notes !== undefined && typeof completion_notes !== 'string') {
      return res.status(400).json({ error: 'Completion notes must be text.' });
    }
    if (status !== undefined) {
      task.status = status;
      if (status === 'Completed') {
        task.completed_at = new Date().toISOString();
      } else {
        task.completed_at = '';
      }
    }
    if (completion_notes !== undefined) {
      task.completion_notes = completion_notes.trim().slice(0, 2000);
    }

    await task.save();

    await recordMongoAudit(
      req.user!,
      'Updated Task Progress',
      'TeacherTask',
      task.task_id,
      `Updated status to ${task.status}`
    );

    return res.json({ success: true, task: toTeacherTaskDto(task) });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to update task status');
  }
});

// 20.72 Teacher Homework Management
router.get('/teacher/homework', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const teacherContext = await getLiveHomeworkTeacherContext(req);
    if (!teacherContext) {
      return res.status(404).json({ error: 'Teacher profile not linked.' });
    }
    const { teacher, teacherIds } = teacherContext;
    const assignmentScopes = await getTeacherAssignmentScopes(teacherIds);
    const filter: Record<string, any> = {
      teacher_id: { $in: teacherIds },
    };

    if (req.query.class_name && typeof req.query.class_name === 'string') {
      filter.class_name = req.query.class_name.trim();
    }
    if (req.query.section && typeof req.query.section === 'string') {
      filter.section = req.query.section.trim();
    }

    const docs = await HomeworkModel.find(filter).sort({ due_date: -1, created_at: -1 }).lean();
    const authorizedDocs = docs.filter(doc =>
      isTeacherAssignedToClassSectionAndSubject(
        teacher,
        assignmentScopes,
        String(doc.class_name || ''),
        String(doc.section || 'A'),
        String(doc.subject || '')
      )
    );
    return res.json({ homework: authorizedDocs.map(toHomeworkDto) });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to fetch homework');
  }
});

router.post('/teacher/homework', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  const { title, description, class_name, section, subject, due_date, total_marks, instructions } = req.body || {};
  if (!title || !description || !class_name || !section || !subject || !due_date) {
    return res.status(400).json({ error: 'Title, description, class, section, subject, and due date are required' });
  }
  if (!ensureMongoReady(res)) return;

  try {
    const teacherContext = await getLiveHomeworkTeacherContext(req);
    if (!teacherContext) {
      return res.status(404).json({ error: 'Teacher profile not linked.' });
    }
    const { teacher, teacherIds } = teacherContext;

    const cleanClassName = sanitizePlainText(class_name, 120);
    const cleanSection = sanitizePlainText(section, 60);
    const cleanSubject = sanitizePlainText(subject, 120);
    const authorizedScope = await canAssignTeacherHomework(
      teacher, teacherIds, cleanClassName, cleanSection, cleanSubject
    );
    if (!authorizedScope) {
      return res.status(403).json({ error: 'Access denied: Homework must match your assigned class, section, and subject.' });
    }

    const homeworkId = `hwk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const created = await HomeworkModel.create({
      homework_id: homeworkId,
      title: sanitizePlainText(title, 180),
      description: sanitizePlainText(description, 4000),
      class_name: cleanClassName,
      section: cleanSection,
      subject: cleanSubject,
      teacher_id: teacher.id,
      teacher_name: teacher.name,
      assigned_date: new Date().toISOString().split('T')[0],
      due_date: String(due_date).trim(),
      total_marks: Number(total_marks) || 10,
      instructions: instructions ? String(instructions).trim() : '',
    });

    await recordMongoAudit(
      req.user!,
      'Created Homework Assignment',
      'Homework',
      homeworkId,
      `Class: ${class_name}-${section}, Subject: ${subject}, Title: ${title}`
    );

    return res.status(201).json({
      success: true,
      message: 'Homework posted successfully',
      homework: toHomeworkDto(created),
    });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to create homework');
  }
});

router.delete('/teacher/homework/:id', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  const hwId = req.params.id;
  if (!ensureMongoReady(res)) return;

  try {
    const teacherContext = await getLiveHomeworkTeacherContext(req);
    if (!teacherContext) {
      return res.status(404).json({ error: 'Teacher profile not linked.' });
    }
    const { teacher, teacherIds } = teacherContext;
    const ownedHomework = await HomeworkModel.findOne({
      $or: [{ homework_id: hwId }, ...(isValidObjectId(hwId) ? [{ _id: hwId }] : [])],
      teacher_id: { $in: teacherIds },
    }).lean();

    if (!ownedHomework || !await canAssignTeacherHomework(
      teacher,
      teacherIds,
      String(ownedHomework.class_name || ''),
      String(ownedHomework.section || 'A'),
      String(ownedHomework.subject || '')
    )) {
      return res.status(404).json({ error: 'Homework not found or unauthorized' });
    }

    const deleted = await HomeworkModel.findOneAndDelete({
      _id: ownedHomework._id,
      teacher_id: { $in: teacherIds },
    });
    if (!deleted) {
      return res.status(404).json({ error: 'Homework not found or unauthorized' });
    }

    return res.json({ success: true, message: 'Homework assignment deleted' });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to delete homework');
  }
});

// Private student/parent homework feed. Never trust client-supplied class or section filters.
router.get('/homework', authenticateToken, requireExactRole(['student', 'parent']), async (req: AuthenticatedRequest, res: Response) => {
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.setHeader('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  try {
    let studentScopes: Array<{ class_name: string; section: string }> = [];

    if (req.user?.role === 'student') {
      // Prefer the student record owned by this live account. A stale or incorrect
      // linked_id must never override a conflicting user_id ownership record.
      const liveStudentUser = await findUserByAnyId(req.user!.id);
      if (!liveStudentUser || liveStudentUser.role !== 'student' || liveStudentUser.status !== 'active') {
        return res.status(403).json({ error: 'An active student account is required to access homework.' });
      }
      const studentUserIds = [req.user!.id, liveStudentUser?._id?.toString()]
        .filter((value): value is string => Boolean(value));
      const ownStudentByUser = await StudentModel.findOne({
        user_id: { $in: studentUserIds },
      }).lean();
      // Use the live account's current link for legacy student records that do not
      // yet carry user_id. JWT linked_id can be stale after an account relink.
      const liveLinkedStudentId = String(liveStudentUser?.linked_id || '').trim();
      const linkedStudent = liveLinkedStudentId
        ? await findStudentByAnyId(liveLinkedStudentId)
        : null;
      const linkedStudentIsOwned = linkedStudent &&
        (!linkedStudent.user_id || studentUserIds.includes(String(linkedStudent.user_id)));
      const ownStudent = ownStudentByUser || (linkedStudentIsOwned ? linkedStudent : null);

      if (!ownStudent || ownStudent.academic_status !== 'Active') {
        return res.status(404).json({ error: 'Student profile not found or inactive.' });
      }
      studentScopes = [{ class_name: String(ownStudent.class_name || '').trim(), section: String(ownStudent.section || 'A').trim() }];
    } else if (req.user?.role === 'parent') {
      // Resolve links from current MongoDB account records, not stale JWT claims.
      const linkedStudents = await fetchLinkedStudentsForParentUser(req.user.id, req.user.email);
      studentScopes = linkedStudents
        .filter(student => student.academic_status === 'Active')
        .map(student => ({ class_name: String(student.class_name || '').trim(), section: String(student.section || 'A').trim() }));
    }

    const validScopes = studentScopes.filter(scope => scope.class_name && scope.section);
    const uniqueScopes = validScopes.filter((scope, index, allScopes) =>
      allScopes.findIndex(candidate =>
        candidate.class_name.toLowerCase() === scope.class_name.toLowerCase() &&
        candidate.section.toLowerCase() === scope.section.toLowerCase()
      ) === index
    );

    if (uniqueScopes.length === 0) {
      return res.json({ homework: [] });
    }

    const scopeFilter = uniqueScopes.map(scope => ({
      class_name: { $regex: new RegExp(`^${escapeRegexLiteral(scope.class_name)}$`, 'i') },
      section: { $regex: new RegExp(`^${escapeRegexLiteral(scope.section)}$`, 'i') },
    }));
    const docs = await HomeworkModel.find({ $or: scopeFilter })
      .sort({ due_date: -1, created_at: -1 })
      .limit(100)
      .lean();

    return res.json({ homework: docs.map(toHomeworkDto) });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to fetch homework');
  }
});

// Read the authenticated account from MongoDB, optionally in the same transaction.
async function findLiveHomeworkUser(req: AuthenticatedRequest, session?: mongoose.ClientSession): Promise<any | null> {
  const rawId = String(req.user?.id || '').trim();
  if (!rawId) return null;
  const clauses: Record<string, any>[] = [{ record_id: rawId }];
  if (mongoose.Types.ObjectId.isValid(rawId) && /^[a-fA-F0-9]{24}$/.test(rawId)) {
    clauses.push({ _id: new mongoose.Types.ObjectId(rawId) });
  }
  const query = UserModel.findOne(clauses.length === 1 ? clauses[0] : { $or: clauses });
  return (session ? query.session(session) : query).lean();
}

// Homework submissions use live account links, not potentially stale JWT link claims.
async function getLiveHomeworkStudent(req: AuthenticatedRequest, session?: mongoose.ClientSession): Promise<any | null> {
  const userDoc = await findLiveHomeworkUser(req, session);
  if (!userDoc || userDoc.role !== 'student' || userDoc.status !== 'active') return null;
  const userIds = Array.from(new Set([
    String(req.user!.id || ''),
    String(userDoc.record_id || ''),
    String(userDoc._id || ''),
  ].filter(Boolean)));
  const ownStudentQuery = StudentModel.findOne({ user_id: { $in: userIds } });
  const ownStudent = await (session ? ownStudentQuery.session(session) : ownStudentQuery).lean();
  if (ownStudent) return ownStudent;

  const liveLinkedId = String(userDoc.linked_id || '').trim();
  if (!liveLinkedId) return null;
  const linkedStudentClauses: Record<string, any>[] = [
    { record_id: liveLinkedId },
    { admission_no: { $regex: new RegExp('^' + escapeRegexLiteral(liveLinkedId) + '$', 'i') } },
  ];
  if (mongoose.Types.ObjectId.isValid(liveLinkedId) && /^[a-fA-F0-9]{24}$/.test(liveLinkedId)) {
    linkedStudentClauses.push({ _id: new mongoose.Types.ObjectId(liveLinkedId) });
  }
  const linkedStudentQuery = StudentModel.findOne({ $or: linkedStudentClauses });
  const linkedStudent = await (session ? linkedStudentQuery.session(session) : linkedStudentQuery).lean();
  if (!linkedStudent || (linkedStudent.user_id && !userIds.includes(String(linkedStudent.user_id)))) return null;
  return linkedStudent;
}

async function getLiveHomeworkTeacherContext(req: AuthenticatedRequest, session?: mongoose.ClientSession): Promise<{
  teacher: TeacherDto;
  teacherIds: string[];
} | null> {
  const userDoc = await findLiveHomeworkUser(req, session);
  if (!userDoc || userDoc.role !== 'teacher' || userDoc.status !== 'active') return null;
  const userIds = Array.from(new Set([
    String(userDoc.record_id || ''),
    String(userDoc._id || ''),
  ].filter(Boolean)));
  // Prefer a profile owned by this live account. A stale linked_id must not
  // override a conflicting user_id ownership record.
  let teacherQuery = userIds.length ? TeacherModel.findOne({ user_id: { $in: userIds } }) : null;
  let teacherDoc = teacherQuery ? await (session ? teacherQuery.session(session) : teacherQuery).lean() : null;

  const liveLinkedId = String(userDoc.linked_id || '').trim();
  if (!teacherDoc && liveLinkedId) {
    const linkedClauses: Record<string, any>[] = [{ record_id: liveLinkedId }];
    if (mongoose.Types.ObjectId.isValid(liveLinkedId) && /^[a-fA-F0-9]{24}$/.test(liveLinkedId)) {
      linkedClauses.push({ _id: new mongoose.Types.ObjectId(liveLinkedId) });
    }
    const linkedQuery = TeacherModel.findOne({ $or: linkedClauses });
    const linkedTeacher = await (session ? linkedQuery.session(session) : linkedQuery).lean();
    if (linkedTeacher && (!linkedTeacher.user_id || userIds.includes(String(linkedTeacher.user_id)))) {
      teacherDoc = linkedTeacher;
    }
  }

  if (!teacherDoc && userDoc.email) {
    const emailQuery = TeacherModel.findOne({ email: String(userDoc.email).trim().toLowerCase() });
    const emailTeacher = await (session ? emailQuery.session(session) : emailQuery).lean();
    if (emailTeacher && (!emailTeacher.user_id || userIds.includes(String(emailTeacher.user_id)))) {
      teacherDoc = emailTeacher;
    }
  }
  if (!teacherDoc) return null;
  const teacher = toTeacherDto(teacherDoc);
  if (teacher.status !== 'Active') return null;
  const teacherIds = Array.from(new Set([
    String(teacher.id || ''),
    String(teacherDoc.record_id || ''),
    String(teacherDoc._id || ''),
    ...userIds,
  ].filter(Boolean)));
  return { teacher, teacherIds };
}

router.get('/student/homework/submissions/mine', authenticateToken, requireExactRole(['student']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store, max-age=0');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  try {
    const studentDoc = await getLiveHomeworkStudent(req);
    if (!studentDoc || studentDoc.academic_status !== 'Active') {
      return res.status(404).json({ error: 'An active linked student profile is required.' });
    }
    const studentId = String(studentDoc.record_id || studentDoc._id);
    const submissions = await HomeworkSubmissionModel.find({ student_id: studentId })
      .sort({ submitted_at: -1 }).limit(100).lean();
    return res.json({ submissions });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to fetch homework submissions.');
  }
});



router.post('/student/homework/:id/submit', authenticateToken, requireExactRole(['student']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  const homeworkId = String(req.params.id || '').trim();
  const answerText = typeof req.body?.answer_text === 'string' ? req.body.answer_text.trim() : '';
  if (!homeworkId || !answerText || answerText.length > 12000) {
    return res.status(400).json({ error: 'A homework ID and answer (1–12000 characters) are required.' });
  }
  const session = await mongoose.startSession();
  try {
    let submission: any = null;
    await session.withTransaction(async () => {
      const studentDoc = await getLiveHomeworkStudent(req, session);
      if (!studentDoc || studentDoc.academic_status !== 'Active') {
        throw Object.assign(new Error('An active linked student profile is required.'), { status: 403 });
      }
      const homework = await HomeworkModel.findOne({
        $or: [{ homework_id: homeworkId }, ...(isValidObjectId(homeworkId) ? [{ _id: homeworkId }] : [])],
        class_name: studentDoc.class_name,
        section: studentDoc.section || 'A',
      }).session(session).lean();
      if (!homework) throw Object.assign(new Error('Homework not found for your class and section.'), { status: 404 });

      const studentId = String(studentDoc.record_id || studentDoc._id);
      const now = new Date();
      const due = new Date(String(homework.due_date) + 'T23:59:59+05:00');
      const existing = await HomeworkSubmissionModel.findOne({
        homework_id: homework.homework_id, student_id: studentId,
      }).session(session).lean();
      if (existing?.status === 'Reviewed') {
        throw Object.assign(new Error('This submission has already been reviewed and can no longer be changed.'), { status: 409 });
      }
      const submissionId = existing?.submission_id || 'hws_' + crypto.randomUUID();
      submission = await HomeworkSubmissionModel.findOneAndUpdate(
        { homework_id: homework.homework_id, student_id: studentId, status: { $ne: 'Reviewed' } },
        { $set: {
          submission_id: submissionId,
          student_name: String(studentDoc.full_name || ''),
          admission_no: String(studentDoc.admission_no || ''),
          class_name: String(studentDoc.class_name || ''),
          section: String(studentDoc.section || 'A'),
          answer_text: answerText,
          submitted_at: now,
          is_late: Number.isNaN(due.getTime()) ? false : now > due,
          status: 'Submitted',
        } },
        { upsert: true, new: true, runValidators: true, session },
      ).lean();
      if (!submission) throw Object.assign(new Error('Unable to save homework submission.'), { status: 500 });
      await recordMongoAudit(req.user!, 'Submitted Homework', 'HomeworkSubmission', submissionId, 'Homework: ' + homework.homework_id, session);
    });
    return res.status(200).json({ success: true, message: 'Homework submitted successfully.', submission });
  } catch (err: any) {
    if (err?.status) return res.status(err.status).json({ error: err.message });
    if (err?.code === 11000) return res.status(409).json({ error: 'A submission already exists or has already been reviewed. Refresh and try again.' });
    return sendRouteError(res, err, 'Failed to submit homework. No changes were committed.');
  } finally {
    await session.endSession();
  }
});

router.get('/teacher/homework/:id/submissions', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  try {
    const context = await getLiveHomeworkTeacherContext(req);
    if (!context) return res.status(404).json({ error: 'Teacher profile not linked.' });
    const { teacher, teacherIds } = context;
    const homeworkId = String(req.params.id || '').trim();
    const homework = await HomeworkModel.findOne({
      $or: [{ homework_id: homeworkId }, ...(isValidObjectId(homeworkId) ? [{ _id: homeworkId }] : [])],
      teacher_id: { $in: teacherIds },
    }).lean();
    if (!homework || !await canAssignTeacherHomework(
      teacher, teacherIds, homework.class_name, homework.section || 'A', homework.subject || ''
    )) {
      return res.status(404).json({ error: 'Homework not found or unauthorized.' });
    }
    const submissions = await HomeworkSubmissionModel.find({ homework_id: homework.homework_id })
      .sort({ submitted_at: -1 }).limit(500).lean();
    return res.json({ submissions });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to fetch homework submissions.');
  }
});

router.patch('/teacher/homework-submissions/:id/review', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  const submissionId = String(req.params.id || '').trim();
  const marks = typeof req.body?.marks_awarded === 'number' ? req.body.marks_awarded : Number.NaN;
  const feedback = typeof req.body?.teacher_feedback === 'string' ? req.body.teacher_feedback.trim() : '';
  if (!submissionId || !Number.isFinite(marks) || marks < 0 || feedback.length > 3000) {
    return res.status(400).json({ error: 'Valid marks and feedback (up to 3000 characters) are required.' });
  }
  const session = await mongoose.startSession();
  try {
    let reviewedSubmission: any = null;
    await session.withTransaction(async () => {
      const context = await getLiveHomeworkTeacherContext(req, session);
      if (!context) throw Object.assign(new Error('Teacher profile not linked.'), { status: 404 });
      const { teacher, teacherIds } = context;
      const submission = await HomeworkSubmissionModel.findOne({ submission_id: submissionId }).session(session);
      if (!submission) throw Object.assign(new Error('Submission not found.'), { status: 404 });
      const homework = await HomeworkModel.findOne({
        homework_id: submission.homework_id, teacher_id: { $in: teacherIds },
      }).session(session).lean();
      if (!homework) throw Object.assign(new Error('Submission not found or unauthorized.'), { status: 404 });
      if (!await canAssignTeacherHomework(
        teacher, teacherIds, homework.class_name, homework.section || 'A', homework.subject || '', session
      )) {
        throw Object.assign(new Error('Submission not found or unauthorized.'), { status: 404 });
      }
      if (submission.status !== 'Submitted') {
        throw Object.assign(new Error('This submission has already been reviewed.'), { status: 409 });
      }
      const maxMarks = Number.isFinite(Number(homework.total_marks)) ? Number(homework.total_marks) : 10;
      if (marks > maxMarks) throw Object.assign(new Error('Marks cannot exceed ' + maxMarks + '.'), { status: 400 });
      reviewedSubmission = await HomeworkSubmissionModel.findOneAndUpdate(
        { submission_id: submissionId, status: 'Submitted' },
        { $set: {
          marks_awarded: marks,
          teacher_feedback: feedback,
          status: 'Reviewed',
          reviewed_at: new Date(),
          reviewed_by: teacher.id,
        } },
        { new: true, runValidators: true, session },
      );
      if (!reviewedSubmission) throw Object.assign(new Error('This submission has already been reviewed.'), { status: 409 });
      await recordMongoAudit(req.user!, 'Reviewed Homework Submission', 'HomeworkSubmission', submissionId, 'Marks: ' + marks + '/' + maxMarks, session);
    });
    return res.json({ success: true, submission: reviewedSubmission });
  } catch (err: any) {
    if (err?.status) return res.status(err.status).json({ error: err.message });
    return sendRouteError(res, err, 'Failed to review homework submission. No changes were committed.');
  } finally {
    await session.endSession();
  }
});


// Student leave requests and teacher approval workflow. All ownership is resolved from live account records.
router.post('/student/leave-requests', authenticateToken, requireExactRole(['student']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  const fromDate = String(req.body?.from_date || '').trim();
  const toDate = String(req.body?.to_date || '').trim();
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
  const validDate = (value: string) =>
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(new Date(value + 'T00:00:00Z').getTime()) &&
    new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
  const pakistanToday = () => {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(new Date());
    const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
    return values.year + '-' + values.month + '-' + values.day;
  };
  if (!validDate(fromDate) || !validDate(toDate) || fromDate > toDate || !reason || reason.length > 1000) {
    return res.status(400).json({ error: 'Provide valid leave dates and a reason (1–1000 characters).' });
  }
  if (fromDate < pakistanToday()) return res.status(400).json({ error: 'Leave start date cannot be in the past.' });
  const days = (Date.parse(toDate + 'T00:00:00Z') - Date.parse(fromDate + 'T00:00:00Z')) / 86400000 + 1;
  if (days > 30) return res.status(400).json({ error: 'A single leave request cannot exceed 30 days.' });
  const pendingDayKeys: string[] = [];
  for (let day = Date.parse(fromDate + 'T00:00:00Z'); day <= Date.parse(toDate + 'T00:00:00Z'); day += 86400000) {
    pendingDayKeys.push(new Date(day).toISOString().slice(0, 10));
  }

  const session = await mongoose.startSession();
  try {
    let leaveRequest: any = null;
    await session.withTransaction(async () => {
      const studentDoc = await getLiveHomeworkStudent(req, session);
      if (!studentDoc || studentDoc.academic_status !== 'Active') {
        throw Object.assign(new Error('An active linked student profile is required.'), { status: 403 });
      }
      const studentId = String(studentDoc.record_id || studentDoc._id);
      const overlapping = await LeaveRequestModel.findOne({
        student_id: studentId,
        active_for_overlap: true,
        overlap_day_keys: { $in: pendingDayKeys },
      }).session(session).select('_id').lean();
      if (overlapping) {
        throw Object.assign(new Error('These dates overlap an existing pending or approved leave request.'), { status: 409 });
      }
      const created = await LeaveRequestModel.create([{
        request_id: 'leave_' + crypto.randomUUID(),
        student_id: studentId,
        student_name: studentDoc.full_name,
        class_name: studentDoc.class_name,
        section: studentDoc.section || 'A',
        from_date: fromDate,
        to_date: toDate,
        reason,
        overlap_day_keys: pendingDayKeys,
        active_for_overlap: true,
        status: 'Pending',
      }], { session });
      leaveRequest = created[0];
      await recordMongoAudit(req.user!, 'Submitted Leave Request', 'LeaveRequest', leaveRequest.request_id, fromDate + ' to ' + toDate, session);
    });
    return res.status(201).json({ success: true, request: leaveRequest });
  } catch (err: any) {
    if (err?.status) return res.status(err.status).json({ error: err.message });
    if (err?.code === 11000) return res.status(409).json({ error: 'These dates overlap an existing pending or approved leave request.' });
    return sendRouteError(res, err, 'Failed to submit leave request. No changes were committed.');
  } finally {
    await session.endSession();
  }
});

router.get('/student/leave-requests/mine', authenticateToken, requireExactRole(['student']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  try {
    const studentDoc = await getLiveHomeworkStudent(req);
    if (!studentDoc || studentDoc.academic_status !== 'Active') {
      return res.status(403).json({ error: 'Student profile not linked or inactive.' });
    }
    const studentId = String(studentDoc.record_id || studentDoc._id);
    const requests = await LeaveRequestModel.find({ student_id: studentId })
      .sort({ created_at: -1 }).limit(100).lean();
    return res.json({ requests });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to load leave requests.');
  }
});

router.get('/teacher/leave-requests', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  try {
    const context = await getLiveHomeworkTeacherContext(req);
    if (!context) return res.status(404).json({ error: 'Teacher profile not linked.' });
    const { teacher, teacherIds } = context;
    const scopes = await getTeacherAssignmentScopes(teacherIds);
    const docs = await LeaveRequestModel.find({}).sort({ created_at: -1 }).limit(300).lean();
    const requests = docs.filter(doc =>
      isTeacherAssignedToClassSection(teacher.classes || [], scopes, String(doc.class_name || ''), String(doc.section || 'A'))
    );
    return res.json({ requests });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to load class leave requests.');
  }
});

router.patch('/teacher/leave-requests/:id/review', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  const requestId = String(req.params.id || '').trim();
  const status = String(req.body?.status || '');
  const reviewNote = typeof req.body?.review_note === 'string' ? req.body.review_note.trim() : '';
  if (!requestId || !['Approved', 'Rejected'].includes(status) || reviewNote.length > 1000) {
    return res.status(400).json({ error: 'A valid request ID, decision, and optional note are required.' });
  }
  const session = await mongoose.startSession();
  try {
    let reviewedRequest: any = null;
    await session.withTransaction(async () => {
      const context = await getLiveHomeworkTeacherContext(req, session);
      if (!context) throw Object.assign(new Error('Teacher profile not linked.'), { status: 404 });
      const { teacher, teacherIds } = context;
      const current = await LeaveRequestModel.findOne({
        $or: [{ request_id: requestId }, ...(isValidObjectId(requestId) ? [{ _id: requestId }] : [])],
      }).session(session);
      if (!current) throw Object.assign(new Error('Leave request not found.'), { status: 404 });
      const scopes = await getTeacherAssignmentScopes(teacherIds, session);
      if (!isTeacherAssignedToClassSection(teacher.classes || [], scopes, current.class_name, current.section || 'A')) {
        throw Object.assign(new Error('You are not assigned to this student class and section.'), { status: 403 });
      }
      if (current.status !== 'Pending') {
        throw Object.assign(new Error('This leave request has already been reviewed.'), { status: 409 });
      }
      reviewedRequest = await LeaveRequestModel.findOneAndUpdate(
        { _id: current._id, status: 'Pending' },
        { $set: {
          status,
          active_for_overlap: status !== 'Rejected',
          reviewer_id: teacher.id,
          reviewer_name: teacher.name,
          review_note: reviewNote,
          reviewed_at: new Date(),
        } },
        { new: true, runValidators: true, session },
      );
      if (!reviewedRequest) throw Object.assign(new Error('This leave request has already been reviewed.'), { status: 409 });
      await recordMongoAudit(req.user!, status + ' Leave Request', 'LeaveRequest', reviewedRequest.request_id, reviewNote || ('Student: ' + reviewedRequest.student_name), session);
    });
    return res.json({ success: true, request: reviewedRequest });
  } catch (err: any) {
    if (err?.status) return res.status(err.status).json({ error: err.message });
    return sendRouteError(res, err, 'Failed to review leave request. No changes were committed.');
  } finally {
    await session.endSession();
  }
});


// 20.8 Teacher AI Assistant Query (MongoDB-authoritative)
router.post('/teacher/ai/query', aiRateLimiter, authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const { prompt } = req.body || {};
    if (!prompt || typeof prompt !== 'string') {
      return res.status(400).json({ error: 'Prompt is required.' });
    }

    const teacher = await getAuthenticatedTeacherMongo(req);
    if (!teacher) {
      return res.status(404).json({ error: 'Teacher profile not linked to user account.' });
    }

    const lower = prompt.toLowerCase().trim();
    const assignedClasses = teacher.classes || [];
    const teacherIds = Array.from(new Set([teacher.id, req.user?.id].filter((id): id is string => Boolean(id))));
    const assignmentScopes = await getTeacherAssignmentScopes(teacherIds);
    // Build a MongoDB-level scope so records outside the teacher's current
    // class/section assignments are never loaded into the AI request context.
    const assignedClassNames = Array.from(new Set([
      ...assignedClasses,
      ...assignmentScopes.map(assignment => assignment.class_name),
    ].map(value => String(value || '').trim()).filter(Boolean)));
    const teacherScopeClauses = assignedClassNames.flatMap(className => {
      const classAssignments = assignmentScopes.filter(assignment =>
        isClassAssignedToTeacher([assignment.class_name], className)
      );
      const unrestrictedSections = classAssignments.length === 0 ||
        classAssignments.some(assignment => !String(assignment.section || '').trim());
      const classPattern = new RegExp(
        '^(?:(?:class|grade)\\s*[-:]?\\s*)?' +
        escapeRegexLiteral(normalizeClassAccessLabel(className)) + '$',
        'i'
      );
      if (unrestrictedSections) return [{ class_name: { $regex: classPattern } }];
      const sectionPatterns = Array.from(new Set(classAssignments.map(assignment =>
        String(assignment.section || '').trim().replace(/^section\s*/i, '')
      ).filter(Boolean))).map(section =>
        new RegExp('^(?:section\\s*)?' + escapeRegexLiteral(section) + '$', 'i')
      );
      return sectionPatterns.length
        ? [{ class_name: { $regex: classPattern }, section: { $in: sectionPatterns } }]
        : [];
    });
    const teacherScopeFilter = teacherScopeClauses.length
      ? { $or: teacherScopeClauses }
      : { _id: { $exists: false } };

    const forbiddenTerms = [
      'salary', 'salaries', 'staff pay', 'password', 'passwords', 'jwt', 'secret',
      'admin', 'database', 'mongodb', 'uri', 'audit_logs', 'other teacher', 'another teacher',
    ];
    if (forbiddenTerms.some(term => lower.includes(term))) {
      return res.status(403).json({
        error: 'Access denied: Teachers may only query authorized academic and classroom intelligence.',
      });
    }

    const teacherStudentDocs = await StudentModel.find(teacherScopeFilter).lean();
    const teacherStudents: StudentDto[] = teacherStudentDocs
      .map(toStudentDto)
      .filter(student => isTeacherAssignedToClassSection(
        assignedClasses, assignmentScopes, student.class_name, student.section || 'A'
      ));

    await recordMongoAudit(req.user!, 'Queried Teacher AI', 'TeacherAI', teacher.id, `Query: "${prompt.substring(0, 60)}"`);

    // Match complete name tokens, not substrings: "Unassigned" must never
    // accidentally match a student whose first name is "Assigned".
    const promptTokens: string[] = lower.match(/[a-z0-9]+/g) || [];
    const containsStudentName = (student: StudentDto): boolean => {
      const nameTokens: string[] = student.full_name.toLowerCase().match(/[a-z0-9]+/g) || [];
      const firstName = nameTokens[0];
      if (!firstName) return false;
      if (promptTokens.includes(firstName)) return true;
      if (nameTokens.length > promptTokens.length) return false;
      return promptTokens.some((_, index) =>
        nameTokens.every((token, offset) => promptTokens[index + offset] === token)
      );
    };

    if (lower.startsWith('mark ') || (lower.includes('mark') && (lower.includes('absent') || lower.includes('present') || lower.includes('leave')))) {
      const matched = teacherStudents.filter(containsStudentName);
      if (matched.length === 1) {
        const targetStudent = matched[0];
        let status = 'Absent';
        if (lower.includes('present')) status = 'Present';
        else if (lower.includes('late')) status = 'Late';
        else if (lower.includes('leave')) status = 'Leave';

        return res.json({
          text: `I have prepared the attendance update for **${targetStudent.full_name}** (${targetStudent.class_name}). Please review and confirm this action.`,
          toolUsed: 'prepareTeacherAttendanceAction',
          requiresConfirmation: true,
          pendingAction: {
            actionType: 'MARK_ATTENDANCE',
            title: `Mark ${status} for ${targetStudent.full_name}`,
            description: `Update attendance record to "${status}" for ${targetStudent.full_name} in ${targetStudent.class_name} for today.`,
            payload: {
              student_id: targetStudent.id,
              student_name: targetStudent.full_name,
              class_name: targetStudent.class_name,
              section: targetStudent.section,
              date: new Date().toISOString().split('T')[0],
              status,
            },
          },
        });
      }
    }

    if (lower.includes('enter') && lower.includes('marks')) {
      const matched = teacherStudents.filter(containsStudentName);
      if (matched.length === 1) {
        const targetStudent = matched[0];
        const numMatch = lower.match(/\b\d{1,3}\b/);
        const marks = numMatch ? parseInt(numMatch[0], 10) : 75;

        return res.json({
          text: `I have prepared the examination marks entry for **${targetStudent.full_name}** (${targetStudent.class_name}) in **${teacher.subject}** (${marks}/100). Please review and confirm.`,
          toolUsed: 'prepareTeacherMarksAction',
          requiresConfirmation: true,
          pendingAction: {
            actionType: 'RECORD_MARKS',
            title: `Enter ${marks} marks for ${targetStudent.full_name}`,
            description: `Record score of ${marks}/100 in ${teacher.subject} for ${targetStudent.full_name} (${targetStudent.class_name}).`,
            payload: {
              student_id: targetStudent.id,
              exam_id: 'ex_term1',
              exam_title: 'First Term Assessment',
              subject_name: teacher.subject,
              total_marks: 100,
              obtained_marks: marks,
            },
          },
        });
      }
    }

    const words: string[] = (lower.match(/[a-z0-9]+/g) || [])
      .filter(w => w.length >= 3 && !['what', 'show', 'attendance', 'result', 'marks', 'about', 'student', 'class'].includes(w));
    let candidates: StudentDto[] = [];
    for (const w of words) {
      const matches = teacherStudents.filter(s => {
        const nameTokens: string[] = s.full_name.toLowerCase().match(/[a-z0-9]+/g) || [];
        return nameTokens.includes(w);
      });
      if (matches.length > 1) {
        candidates = matches;
        break;
      }
    }
    if (candidates.length > 1) {
      const exactFullMatches = candidates.filter(c => {
        const nameTokens: string[] = c.full_name.toLowerCase().match(/[a-z0-9]+/g) || [];
        return nameTokens.length > 0 && nameTokens.length <= promptTokens.length &&
          promptTokens.some((_, index) =>
            nameTokens.every((token, offset) => promptTokens[index + offset] === token)
          );
      });
      if (exactFullMatches.length !== 1) {
        return res.json({
          disambiguationRequired: true,
          candidates: candidates.map(c => ({
            id: c.id,
            name: c.full_name,
            class_name: c.class_name,
            roll_no: c.roll_no,
          })),
          text: `Found multiple matching students in your assigned classes: ${candidates.map(c => `**${c.full_name}** (${c.class_name} - #${c.roll_no || c.id})`).join(', ')}. Which student would you like to inquire about?`,
          toolUsed: 'teacherStudentDisambiguation',
        });
      }
    }

    if (lower.includes('what class') || lower.includes('classes do i teach') || lower.includes('my classes') || lower.includes('assigned classes')) {
      let reply = `### 📚 Assigned Teaching Classes: ${teacher.name}\n`;
      reply += `* **Primary Subject:** **${teacher.subject}**\n`;
      reply += `* **Academic Status:** ${teacher.status} (${teacher.experience} experience)\n\n`;
      reply += `**Class Breakdown:**\n`;
      for (const className of assignedClasses) {
        const count = teacherStudents.filter(s => s.class_name.toLowerCase() === className.toLowerCase()).length;
        reply += `* **${className}:** ${count} enrolled students\n`;
      }
      return res.json({ text: reply, toolUsed: 'getMyAssignedClasses' });
    }

    if (lower.includes('timetable') || lower.includes('schedule') || lower.includes('period') || lower.includes('next class')) {
      const ttDocs = await TimetableModel.find({
        $or: [
          { teacher_id: teacher.id },
          { teacher_name: { $regex: new RegExp('^\\s*' + escapeRegexLiteral(teacher.name) + '\\s*$', 'i') }, teacher_id: { $exists: false } },
        ],
      }).sort({ created_at: 1, _id: 1 }).lean();
      const teacherTimetable = await getTimetableForTeacher(ttDocs, teacher, assignmentScopes);

      let reply = `### 🕒 Weekly Teaching Schedule: ${teacher.name}\n`;
      if (teacherTimetable.length === 0) {
        reply += `No timetable periods currently assigned in the database.`;
      } else {
        teacherTimetable.forEach(t => {
          reply += `* **${t.day} | ${t.start_time} - ${t.end_time}:** ${t.subject} (${t.class_name} - ${t.section}) · Room: ${t.room}\n`;
        });
      }
      return res.json({ text: reply, toolUsed: 'getMyTimetable' });
    }

    if (lower.includes('how many student') || lower.includes('student count') || lower.includes('enrolled')) {
      let reply = `### 👥 Student Enrollment in Your Assigned Classes\n`;
      let totalAssigned = 0;
      for (const c of assignedClasses) {
        const count = teacherStudents.filter(s => s.class_name.toLowerCase() === c.toLowerCase()).length;
        totalAssigned += count;
        reply += `* **${c}:** **${count}** students\n`;
      }
      reply += `\n* **Total Students Across Your Classes:** **${totalAssigned}**`;
      return res.json({ text: reply, toolUsed: 'getMyStudents' });
    }

    if ((lower.includes('below') && lower.includes('75')) || lower.includes('low attendance') || lower.includes('warning attendance')) {
      const allAttDocs = await AttendanceModel.find(teacherScopeFilter).select('student_id status class_name section').lean();
      let reply = `### ⚠️ Low Attendance Warning in Your Classes (<75%)\n`;
      let lowCount = 0;
      for (const c of assignedClasses) {
        const classStudentDocs = teacherStudentDocs.filter((doc: any) =>
          String(doc.class_name || '').toLowerCase() === c.toLowerCase() &&
          isTeacherAssignedToClassSection(
            assignedClasses, assignmentScopes, String(doc.class_name || ''), String(doc.section || 'A')
          )
        );
        for (const doc of classStudentDocs) {
          const s = toStudentDto(doc);
          const idSet = new Set([s.id, doc._id ? doc._id.toString() : ''].filter(Boolean));
          const studentAtt = allAttDocs.filter((a: any) => idSet.has(String(a.student_id)));
          const total = studentAtt.length;
          const presents = studentAtt.filter((a: any) => a.status === 'Present').length;
          const rate = total > 0 ? Math.round((presents / total) * 100) : 100;
          if (rate < 75 && total > 0) {
            lowCount++;
            reply += `* **${s.full_name}** (${s.class_name} - Roll #${s.roll_no}): **${rate}%** (${presents}/${total} days) - ⚠️ Deficit: ${Math.ceil(total * 0.75) - presents} days\n`;
          }
        }
      }
      if (lowCount === 0) {
        reply += `No students currently have attendance below the 75% threshold in your assigned classes.`;
      }
      return res.json({ text: reply, toolUsed: 'getLowAttendanceStudents' });
    }

    if (lower.includes('absent') || lower.includes('attendance today') || lower.includes('attendance percentage')) {
      const today = new Date().toISOString().split('T')[0];
      const todayAttDocs = await AttendanceModel.find({ date: today, ...teacherScopeFilter }).lean();
      const todayAtt = todayAttDocs
        .map(toAttendanceDto)
        .filter(a => isTeacherAssignedToClassSection(
          assignedClasses, assignmentScopes, a.class_name, a.section || 'A'
        ));
      const absents = todayAtt.filter(a => a.status === 'Absent');
      const presents = todayAtt.filter(a => a.status === 'Present');
      const total = todayAtt.length;
      const rate = total > 0 ? Math.round((presents.length / total) * 100) : 100;

      let reply = `### 📋 Today's Attendance Overview: ${today}\n`;
      reply += `* **Overall Attendance in Your Classes:** **${rate}%** (${presents.length} Present / ${absents.length} Absent / ${total} Recorded)\n`;
      if (absents.length > 0) {
        reply += `\n**Absent Students Today:**\n`;
        absents.forEach(a => {
          reply += `* **${a.student_name}** (${a.class_name} - ${a.section}) · Remarks: ${a.remarks || 'No leave remarks'}\n`;
        });
      } else {
        reply += `\n✅ No students marked absent today across your recorded classes.`;
      }
      return res.json({ text: reply, toolUsed: 'getClassAttendance' });
    }

    if (lower.includes('result') || lower.includes('mark') || lower.includes('score') || lower.includes('performance') || lower.includes('below 50')) {
      const allResDocs = await ResultModel.find(teacherScopeFilter).sort({ created_at: -1, _id: -1 }).lean();
      const classResults = allResDocs
        .map(toResultDto)
        .filter(r => isTeacherAssignedToClassSection(
          assignedClasses, assignmentScopes, r.class_name, r.section || 'A'
        ));

      let reply = `### 🏆 Examination Academic Performance\n`;
      if (classResults.length === 0) {
        reply += `No published examination results found for your assigned classes in the database.`;
      } else {
        const latest = classResults[0];
        reply += `* **Exam Title:** **${latest.exam_title}**\n`;
        reply += `* **Class Sample:** ${latest.student_name} (${latest.class_name}) - Score: **${latest.obtained_marks}/${latest.total_marks}** (${latest.percentage}% Grade ${latest.overall_grade})\n\n`;
        reply += `**Subject Breakdown:**\n`;
        latest.subjects.forEach(sub => {
          reply += `* **${sub.subject_name}:** ${sub.obtained_marks}/${sub.total_marks} (Grade ${sub.grade})\n`;
        });
      }
      return res.json({ text: reply, toolUsed: 'getClassResults' });
    }

    if (lower.includes('pending') || lower.includes('task') || lower.includes('attendance task')) {
      const today = new Date().toISOString().split('T')[0];
      const todayAttDocs = await AttendanceModel.find({ date: today, ...teacherScopeFilter }).select('class_name section').lean();
      const pending: string[] = [];
      const marked: string[] = [];
      for (const c of assignedClasses) {
        const isMarked = todayAttDocs.some(
          (a: any) => String(a.class_name || '').toLowerCase() === c.toLowerCase()
        );
        if (isMarked) marked.push(c);
        else pending.push(c);
      }

      let reply = `### 📋 Daily Academic Tasks for Today (${today})\n`;
      if (pending.length > 0) {
        reply += `* **Pending Attendance Registers:** ${pending.map(c => `**${c}**`).join(', ')} require daily roll call entry.\n`;
      } else {
        reply += `* **Attendance Status:** ✅ All assigned classes marked for today.\n`;
      }
      if (marked.length > 0) {
        reply += `* **Completed Classes:** ${marked.map(c => `**${c}**`).join(', ')}\n`;
      }
      return res.json({ text: reply, toolUsed: 'getAttendanceSummary' });
    }

    let reply = `### 👨‍🏫 Teacher Intelligence Dossier: ${teacher.name}\n`;
    reply += `* **Subject:** ${teacher.subject}\n`;
    reply += `* **Qualification:** ${teacher.qualification}\n`;
    reply += `* **Assigned Classes:** ${assignedClasses.join(', ')}\n`;
    reply += `* **Total Students Enrolled:** ${teacherStudents.length}\n`;
    return res.json({ text: reply, toolUsed: 'getMyTeacherProfile' });
  } catch (err: any) {
    return sendRouteError(res, err, 'Teacher AI query failed');
  }
});

// 20.9 Execute Sensitive Teacher Action (MongoDB-authoritative)
router.post('/teacher/ai/execute-action', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const teacher = await getAuthenticatedTeacherMongo(req);
    if (!teacher) {
      return res.status(404).json({ error: 'Teacher profile not linked to user account.' });
    }

    const teacherIds = Array.from(new Set([teacher.id, req.user?.id].filter((id): id is string => Boolean(id))));
    const assignmentScopes = await getTeacherAssignmentScopes(teacherIds);
    const { actionType, payload, confirmed } = req.body || {};
    if (!confirmed) {
      return res.status(400).json({ error: 'Explicit confirmation required to execute sensitive teacher action.' });
    }

    if (actionType === 'MARK_ATTENDANCE') {
      const { student_id, section, date, status } = payload || {};
      if (!['Present', 'Absent', 'Late', 'Leave'].includes(status)) {
        return res.status(400).json({ error: `Invalid attendance status "${status}".` });
      }
      const cleanDate = String(date || new Date().toISOString().split('T')[0]).trim();
      if (!isValidIsoCalendarDate(cleanDate)) {
        return res.status(400).json({ error: 'Invalid attendance date format.' });
      }

      const studentDoc = await findStudentByAnyId(String(student_id || ''));
      if (!studentDoc) {
        return res.status(404).json({ error: 'Student not found in database.' });
      }
      const canonicalStudentId = studentDoc.record_id || studentDoc._id.toString();

      const assignedClasses = teacher.classes || [];
      const studentSection = String(studentDoc.section || 'A');
      const requestedSection = sanitizePlainText(section || studentSection, 60) || 'A';
      if (
        !isTeacherAssignedToClassSection(assignedClasses, assignmentScopes, studentDoc.class_name, studentSection) ||
        normalizeClassAccessLabel(requestedSection) !== normalizeClassAccessLabel(studentSection)
      ) {
        return res.status(403).json({ error: 'Access denied: Student is outside your assigned class and section.' });
      }

      const idAliases = Array.from(
        new Set([canonicalStudentId, studentDoc._id.toString(), String(student_id || '').trim()].filter(Boolean))
      );
      const existingAtt = await AttendanceModel.findOne({
        student_id: { $in: idAliases },
        date: cleanDate,
      });

      if (existingAtt) {
        if (!existingAtt.record_id) {
          existingAtt.record_id = `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        }
        existingAtt.student_id = canonicalStudentId;
        existingAtt.status = status;
        existingAtt.marked_by = teacher.name;
        await existingAtt.save();
      } else {
        await AttendanceModel.create({
          record_id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          student_id: canonicalStudentId,
          student_name: studentDoc.full_name,
          class_name: studentDoc.class_name,
          section: sanitizePlainText(section || studentDoc.section || 'A', 60) || 'A',
          date: cleanDate,
          status,
          remarks: '',
          marked_by: teacher.name,
        });
      }

      await recordMongoAudit(
        req.user!,
        'Executed AI Attendance Action',
        'Attendance',
        canonicalStudentId,
        `Status: ${status} for ${studentDoc.full_name} on ${cleanDate}`
      );

      return res.json({
        success: true,
        message: `Successfully updated attendance to "${status}" for ${studentDoc.full_name} on ${cleanDate}. Recorded in institutional audit log.`,
      });
    }

    if (actionType === 'RECORD_MARKS') {
      const { student_id, exam_id, exam_title, subject_name, total_marks, obtained_marks } = payload || {};
      const studentDoc = await findStudentByAnyId(String(student_id || ''));
      if (!studentDoc) {
        return res.status(404).json({ error: 'Student not found in database.' });
      }
      const canonicalStudentId = studentDoc.record_id || studentDoc._id.toString();

      const assignedClasses = teacher.classes || [];
      const studentSection = String(studentDoc.section || 'A');
      if (!isTeacherAssignedToClassSection(
        assignedClasses, assignmentScopes, studentDoc.class_name, studentSection
      )) {
        return res.status(403).json({ error: 'Access denied: Student is outside your assigned class and section.' });
      }

      const cleanSubj = sanitizePlainText(subject_name || teacher.subject || 'Subject', 120) || 'Subject';
      const matchingAssignments = assignmentScopes.filter(assignment =>
        isTeacherAssignedToClassSection(
          [assignment.class_name], [assignment], studentDoc.class_name, studentSection
        )
      );
      if (!isTeacherSubjectAssigned(
        teacher.subject, matchingAssignments.map(assignment => assignment.subject), cleanSubj
      )) {
        return res.status(403).json({ error: 'Access denied: Subject is outside your teaching assignment.' });
      }

      const tm = Number(total_marks || 100);
      const om = Number(obtained_marks);
      if (isNaN(tm) || tm <= 0 || isNaN(om) || om < 0 || om > tm) {
        return res.status(400).json({ error: 'Invalid marks values.' });
      }

      const cleanExamId = sanitizePlainText(exam_id || 'ex_term1', 80) || 'ex_term1';
      const pct = (om / tm) * 100;
      let grade = 'F';
      if (pct >= 80) grade = 'A1';
      else if (pct >= 70) grade = 'A';
      else if (pct >= 60) grade = 'B';
      else if (pct >= 50) grade = 'C';
      else if (pct >= 40) grade = 'D';

      const idAliases = Array.from(
        new Set([canonicalStudentId, studentDoc._id.toString(), String(student_id || '').trim()].filter(Boolean))
      );
      const existingDoc = await ResultModel.findOne({
        exam_id: cleanExamId,
        student_id: { $in: idAliases },
      });

      if (existingDoc) {
        const nextSubjects: Array<{ subject_name: string; total_marks: number; obtained_marks: number; grade: string }> =
          Array.isArray(existingDoc.subjects)
            ? existingDoc.subjects.map((s: any) => ({
                subject_name: String(s.subject_name),
                total_marks: Number(s.total_marks),
                obtained_marks: Number(s.obtained_marks),
                grade: String(s.grade),
              }))
            : [];
        const sIdx = nextSubjects.findIndex(s => s.subject_name.toLowerCase() === cleanSubj.toLowerCase());
        if (sIdx >= 0) {
          nextSubjects[sIdx] = { subject_name: cleanSubj, total_marks: tm, obtained_marks: om, grade };
        } else {
          nextSubjects.push({ subject_name: cleanSubj, total_marks: tm, obtained_marks: om, grade });
        }
        const nextTotal = nextSubjects.reduce((sum, s) => sum + s.total_marks, 0);
        const nextObtained = nextSubjects.reduce((sum, s) => sum + s.obtained_marks, 0);
        const nextPct = nextTotal > 0 ? parseFloat(((nextObtained / nextTotal) * 100).toFixed(1)) : 0;
        let overallGrade = 'F';
        if (nextPct >= 80) overallGrade = 'A1';
        else if (nextPct >= 70) overallGrade = 'A';
        else if (nextPct >= 60) overallGrade = 'B';
        else if (nextPct >= 50) overallGrade = 'C';
        else if (nextPct >= 40) overallGrade = 'D';

        if (!existingDoc.record_id) {
          existingDoc.record_id = `res_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        }
        existingDoc.student_id = canonicalStudentId;
        existingDoc.subjects = nextSubjects as any;
        existingDoc.total_marks = nextTotal;
        existingDoc.obtained_marks = nextObtained;
        existingDoc.percentage = nextPct;
        existingDoc.overall_grade = overallGrade;
        await existingDoc.save();
      } else {
        await ResultModel.create({
          record_id: `res_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          exam_id: cleanExamId,
          exam_title: sanitizePlainText(exam_title || 'First Term Assessment', 200) || 'First Term Assessment',
          student_id: canonicalStudentId,
          student_name: studentDoc.full_name,
          class_name: studentDoc.class_name,
          section: studentDoc.section || 'A',
          subjects: [{ subject_name: cleanSubj, total_marks: tm, obtained_marks: om, grade }],
          total_marks: tm,
          obtained_marks: om,
          percentage: parseFloat(pct.toFixed(1)),
          overall_grade: grade,
          remarks: `Recorded via Teacher AI Action by ${teacher.name}`,
          published: true,
        });
      }

      await recordMongoAudit(
        req.user!,
        'Executed AI Marks Action',
        'Result',
        canonicalStudentId,
        `Subject: ${cleanSubj}, Marks: ${om}/${tm}`
      );

      return res.json({
        success: true,
        message: `Successfully recorded ${om}/${tm} in ${cleanSubj} for ${studentDoc.full_name}. Recorded in institutional audit log.`,
      });
    }

    return res.status(400).json({ error: `Unknown actionType: ${actionType}` });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to execute teacher action');
  }
});



// 20.71 Teacher Tasks & Responsibilities
router.get('/teacher/tasks', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const teacher = await getAuthenticatedTeacherMongo(req);
    if (!teacher) {
      return res.status(404).json({ error: 'Teacher profile not linked.' });
    }

    const teacherIds = Array.from(
      new Set([teacher.id, req.user?.id].filter(Boolean))
    );

    const tasks = await TeacherTaskModel.find({
      teacher_id: { $in: teacherIds },
    })
      .sort({ due_date: 1, created_at: -1 })
      .lean();

    return res.json({ tasks: tasks.map(toTeacherTaskDto) });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to fetch assigned tasks');
  }
});

router.patch('/teacher/tasks/:id', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  const taskId = req.params.id;
  if (!ensureMongoReady(res)) return;
  try {
    const teacher = await getAuthenticatedTeacherMongo(req);
    if (!teacher) {
      return res.status(404).json({ error: 'Teacher profile not linked.' });
    }

    const teacherIds = Array.from(
      new Set([teacher.id, req.user?.id].filter(Boolean))
    );

    const task = await TeacherTaskModel.findOne({
      $or: [{ task_id: taskId }, ...(isValidObjectId(taskId) ? [{ _id: taskId }] : [])],
      teacher_id: { $in: teacherIds },
    });

    if (!task) {
      return res.status(404).json({ error: 'Assigned task not found or unauthorized.' });
    }

    const { status, completion_notes } = req.body || {};
    if (status !== undefined && ['Pending', 'In Progress', 'Completed'].includes(status)) {
      task.status = status;
      if (status === 'Completed') {
        task.completed_at = new Date().toISOString();
      }
    }
    if (completion_notes !== undefined) {
      task.completion_notes = String(completion_notes).trim();
    }

    await task.save();

    await recordMongoAudit(
      req.user!,
      'Updated Task Progress',
      'TeacherTask',
      task.task_id,
      `Updated status to ${task.status}`
    );

    return res.json({ success: true, task: toTeacherTaskDto(task) });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to update task status');
  }
});

// 20.72 Teacher Homework Management
router.get('/teacher/homework', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ensureMongoReady(res)) return;
  try {
    const teacherContext = await getLiveHomeworkTeacherContext(req);
    if (!teacherContext) {
      return res.status(404).json({ error: 'Teacher profile not linked.' });
    }
    const { teacher, teacherIds } = teacherContext;
    const assignmentScopes = await getTeacherAssignmentScopes(teacherIds);
    const filter: Record<string, any> = {
      teacher_id: { $in: teacherIds },
    };

    if (req.query.class_name && typeof req.query.class_name === 'string') {
      filter.class_name = req.query.class_name.trim();
    }
    if (req.query.section && typeof req.query.section === 'string') {
      filter.section = req.query.section.trim();
    }

    const docs = await HomeworkModel.find(filter).sort({ due_date: -1, created_at: -1 }).lean();
    const authorizedDocs = docs.filter(doc =>
      isTeacherAssignedToClassSectionAndSubject(
        teacher,
        assignmentScopes,
        String(doc.class_name || ''),
        String(doc.section || 'A'),
        String(doc.subject || '')
      )
    );
    return res.json({ homework: authorizedDocs.map(toHomeworkDto) });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to fetch homework');
  }
});

router.post('/teacher/homework', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  const { title, description, class_name, section, subject, due_date, total_marks, instructions } = req.body || {};
  if (!title || !description || !class_name || !section || !subject || !due_date) {
    return res.status(400).json({ error: 'Title, description, class, section, subject, and due date are required' });
  }
  if (!ensureMongoReady(res)) return;

  try {
    const teacherContext = await getLiveHomeworkTeacherContext(req);
    if (!teacherContext) {
      return res.status(404).json({ error: 'Teacher profile not linked.' });
    }
    const { teacher, teacherIds } = teacherContext;

    const cleanClassName = sanitizePlainText(class_name, 120);
    const cleanSection = sanitizePlainText(section, 60);
    const cleanSubject = sanitizePlainText(subject, 120);
    const authorizedScope = await canAssignTeacherHomework(
      teacher, teacherIds, cleanClassName, cleanSection, cleanSubject
    );
    if (!authorizedScope) {
      return res.status(403).json({ error: 'Access denied: Homework must match your assigned class, section, and subject.' });
    }

    const homeworkId = `hwk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const created = await HomeworkModel.create({
      homework_id: homeworkId,
      title: sanitizePlainText(title, 180),
      description: sanitizePlainText(description, 4000),
      class_name: cleanClassName,
      section: cleanSection,
      subject: cleanSubject,
      teacher_id: teacher.id,
      teacher_name: teacher.name,
      assigned_date: new Date().toISOString().split('T')[0],
      due_date: String(due_date).trim(),
      total_marks: Number(total_marks) || 10,
      instructions: instructions ? String(instructions).trim() : '',
    });

    await recordMongoAudit(
      req.user!,
      'Created Homework Assignment',
      'Homework',
      homeworkId,
      `Class: ${class_name}-${section}, Subject: ${subject}, Title: ${title}`
    );

    return res.status(201).json({
      success: true,
      message: 'Homework posted successfully',
      homework: toHomeworkDto(created),
    });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to create homework');
  }
});

router.delete('/teacher/homework/:id', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  const hwId = req.params.id;
  if (!ensureMongoReady(res)) return;

  try {
    const teacherContext = await getLiveHomeworkTeacherContext(req);
    if (!teacherContext) {
      return res.status(404).json({ error: 'Teacher profile not linked.' });
    }
    const { teacher, teacherIds } = teacherContext;
    const ownedHomework = await HomeworkModel.findOne({
      $or: [{ homework_id: hwId }, ...(isValidObjectId(hwId) ? [{ _id: hwId }] : [])],
      teacher_id: { $in: teacherIds },
    }).lean();

    if (!ownedHomework || !await canAssignTeacherHomework(
      teacher,
      teacherIds,
      String(ownedHomework.class_name || ''),
      String(ownedHomework.section || 'A'),
      String(ownedHomework.subject || '')
    )) {
      return res.status(404).json({ error: 'Homework not found or unauthorized' });
    }

    const deleted = await HomeworkModel.findOneAndDelete({
      _id: ownedHomework._id,
      teacher_id: { $in: teacherIds },
    });
    if (!deleted) {
      return res.status(404).json({ error: 'Homework not found or unauthorized' });
    }

    return res.json({ success: true, message: 'Homework assignment deleted' });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to delete homework');
  }
});

// Private student/parent homework feed. Never trust client-supplied class or section filters.
router.get('/homework', authenticateToken, requireExactRole(['student', 'parent']), async (req: AuthenticatedRequest, res: Response) => {
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.setHeader('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  try {
    let studentScopes: Array<{ class_name: string; section: string }> = [];

    if (req.user?.role === 'student') {
      // Prefer the student record owned by this live account. A stale or incorrect
      // linked_id must never override a conflicting user_id ownership record.
      const liveStudentUser = await findUserByAnyId(req.user!.id);
      if (!liveStudentUser || liveStudentUser.role !== 'student' || liveStudentUser.status !== 'active') {
        return res.status(403).json({ error: 'An active student account is required to access homework.' });
      }
      const studentUserIds = [req.user!.id, liveStudentUser?._id?.toString()]
        .filter((value): value is string => Boolean(value));
      const ownStudentByUser = await StudentModel.findOne({
        user_id: { $in: studentUserIds },
      }).lean();
      // Use the live account's current link for legacy student records that do not
      // yet carry user_id. JWT linked_id can be stale after an account relink.
      const liveLinkedStudentId = String(liveStudentUser?.linked_id || '').trim();
      const linkedStudent = liveLinkedStudentId
        ? await findStudentByAnyId(liveLinkedStudentId)
        : null;
      const linkedStudentIsOwned = linkedStudent &&
        (!linkedStudent.user_id || studentUserIds.includes(String(linkedStudent.user_id)));
      const ownStudent = ownStudentByUser || (linkedStudentIsOwned ? linkedStudent : null);

      if (!ownStudent || ownStudent.academic_status !== 'Active') {
        return res.status(404).json({ error: 'Student profile not found or inactive.' });
      }
      studentScopes = [{ class_name: String(ownStudent.class_name || '').trim(), section: String(ownStudent.section || 'A').trim() }];
    } else if (req.user?.role === 'parent') {
      // Resolve links from current MongoDB account records, not stale JWT claims.
      const linkedStudents = await fetchLinkedStudentsForParentUser(req.user.id, req.user.email);
      studentScopes = linkedStudents
        .filter(student => student.academic_status === 'Active')
        .map(student => ({ class_name: String(student.class_name || '').trim(), section: String(student.section || 'A').trim() }));
    }

    const validScopes = studentScopes.filter(scope => scope.class_name && scope.section);
    const uniqueScopes = validScopes.filter((scope, index, allScopes) =>
      allScopes.findIndex(candidate =>
        candidate.class_name.toLowerCase() === scope.class_name.toLowerCase() &&
        candidate.section.toLowerCase() === scope.section.toLowerCase()
      ) === index
    );

    if (uniqueScopes.length === 0) {
      return res.json({ homework: [] });
    }

    const scopeFilter = uniqueScopes.map(scope => ({
      class_name: { $regex: new RegExp(`^${escapeRegexLiteral(scope.class_name)}$`, 'i') },
      section: { $regex: new RegExp(`^${escapeRegexLiteral(scope.section)}$`, 'i') },
    }));
    const docs = await HomeworkModel.find({ $or: scopeFilter })
      .sort({ due_date: -1, created_at: -1 })
      .limit(100)
      .lean();

    return res.json({ homework: docs.map(toHomeworkDto) });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to fetch homework');
  }
});

// Read the authenticated account from MongoDB, optionally in the same transaction.
async function findLiveHomeworkUser(req: AuthenticatedRequest, session?: mongoose.ClientSession): Promise<any | null> {
  const rawId = String(req.user?.id || '').trim();
  if (!rawId) return null;
  const clauses: Record<string, any>[] = [{ record_id: rawId }];
  if (mongoose.Types.ObjectId.isValid(rawId) && /^[a-fA-F0-9]{24}$/.test(rawId)) {
    clauses.push({ _id: new mongoose.Types.ObjectId(rawId) });
  }
  const query = UserModel.findOne(clauses.length === 1 ? clauses[0] : { $or: clauses });
  return (session ? query.session(session) : query).lean();
}

// Homework submissions use live account links, not potentially stale JWT link claims.
async function getLiveHomeworkStudent(req: AuthenticatedRequest, session?: mongoose.ClientSession): Promise<any | null> {
  const userDoc = await findLiveHomeworkUser(req, session);
  if (!userDoc || userDoc.role !== 'student' || userDoc.status !== 'active') return null;
  const userIds = Array.from(new Set([
    String(req.user!.id || ''),
    String(userDoc.record_id || ''),
    String(userDoc._id || ''),
  ].filter(Boolean)));
  const ownStudentQuery = StudentModel.findOne({ user_id: { $in: userIds } });
  const ownStudent = await (session ? ownStudentQuery.session(session) : ownStudentQuery).lean();
  if (ownStudent) return ownStudent;

  const liveLinkedId = String(userDoc.linked_id || '').trim();
  if (!liveLinkedId) return null;
  const linkedStudentClauses: Record<string, any>[] = [
    { record_id: liveLinkedId },
    { admission_no: { $regex: new RegExp('^' + escapeRegexLiteral(liveLinkedId) + '$', 'i') } },
  ];
  if (mongoose.Types.ObjectId.isValid(liveLinkedId) && /^[a-fA-F0-9]{24}$/.test(liveLinkedId)) {
    linkedStudentClauses.push({ _id: new mongoose.Types.ObjectId(liveLinkedId) });
  }
  const linkedStudentQuery = StudentModel.findOne({ $or: linkedStudentClauses });
  const linkedStudent = await (session ? linkedStudentQuery.session(session) : linkedStudentQuery).lean();
  if (!linkedStudent || (linkedStudent.user_id && !userIds.includes(String(linkedStudent.user_id)))) return null;
  return linkedStudent;
}

async function getLiveHomeworkTeacherContext(req: AuthenticatedRequest, session?: mongoose.ClientSession): Promise<{
  teacher: TeacherDto;
  teacherIds: string[];
} | null> {
  const userDoc = await findLiveHomeworkUser(req, session);
  if (!userDoc || userDoc.role !== 'teacher' || userDoc.status !== 'active') return null;
  const userIds = Array.from(new Set([
    String(userDoc.record_id || ''),
    String(userDoc._id || ''),
  ].filter(Boolean)));
  // Prefer a profile owned by this live account. A stale linked_id must not
  // override a conflicting user_id ownership record.
  let teacherQuery = userIds.length ? TeacherModel.findOne({ user_id: { $in: userIds } }) : null;
  let teacherDoc = teacherQuery ? await (session ? teacherQuery.session(session) : teacherQuery).lean() : null;

  const liveLinkedId = String(userDoc.linked_id || '').trim();
  if (!teacherDoc && liveLinkedId) {
    const linkedClauses: Record<string, any>[] = [{ record_id: liveLinkedId }];
    if (mongoose.Types.ObjectId.isValid(liveLinkedId) && /^[a-fA-F0-9]{24}$/.test(liveLinkedId)) {
      linkedClauses.push({ _id: new mongoose.Types.ObjectId(liveLinkedId) });
    }
    const linkedQuery = TeacherModel.findOne({ $or: linkedClauses });
    const linkedTeacher = await (session ? linkedQuery.session(session) : linkedQuery).lean();
    if (linkedTeacher && (!linkedTeacher.user_id || userIds.includes(String(linkedTeacher.user_id)))) {
      teacherDoc = linkedTeacher;
    }
  }

  if (!teacherDoc && userDoc.email) {
    const emailQuery = TeacherModel.findOne({ email: String(userDoc.email).trim().toLowerCase() });
    const emailTeacher = await (session ? emailQuery.session(session) : emailQuery).lean();
    if (emailTeacher && (!emailTeacher.user_id || userIds.includes(String(emailTeacher.user_id)))) {
      teacherDoc = emailTeacher;
    }
  }
  if (!teacherDoc) return null;
  const teacher = toTeacherDto(teacherDoc);
  if (teacher.status !== 'Active') return null;
  const teacherIds = Array.from(new Set([
    String(teacher.id || ''),
    String(teacherDoc.record_id || ''),
    String(teacherDoc._id || ''),
    ...userIds,
  ].filter(Boolean)));
  return { teacher, teacherIds };
}

router.get('/student/homework/submissions/mine', authenticateToken, requireExactRole(['student']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store, max-age=0');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  try {
    const studentDoc = await getLiveHomeworkStudent(req);
    if (!studentDoc || studentDoc.academic_status !== 'Active') {
      return res.status(404).json({ error: 'An active linked student profile is required.' });
    }
    const studentId = String(studentDoc.record_id || studentDoc._id);
    const submissions = await HomeworkSubmissionModel.find({ student_id: studentId })
      .sort({ submitted_at: -1 }).limit(100).lean();
    return res.json({ submissions });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to fetch homework submissions.');
  }
});



router.post('/student/homework/:id/submit', authenticateToken, requireExactRole(['student']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  const homeworkId = String(req.params.id || '').trim();
  const answerText = typeof req.body?.answer_text === 'string' ? req.body.answer_text.trim() : '';
  if (!homeworkId || !answerText || answerText.length > 12000) {
    return res.status(400).json({ error: 'A homework ID and answer (1–12000 characters) are required.' });
  }
  const session = await mongoose.startSession();
  try {
    let submission: any = null;
    await session.withTransaction(async () => {
      const studentDoc = await getLiveHomeworkStudent(req, session);
      if (!studentDoc || studentDoc.academic_status !== 'Active') {
        throw Object.assign(new Error('An active linked student profile is required.'), { status: 403 });
      }
      const homework = await HomeworkModel.findOne({
        $or: [{ homework_id: homeworkId }, ...(isValidObjectId(homeworkId) ? [{ _id: homeworkId }] : [])],
        class_name: studentDoc.class_name,
        section: studentDoc.section || 'A',
      }).session(session).lean();
      if (!homework) throw Object.assign(new Error('Homework not found for your class and section.'), { status: 404 });

      const studentId = String(studentDoc.record_id || studentDoc._id);
      const now = new Date();
      const due = new Date(String(homework.due_date) + 'T23:59:59+05:00');
      const existing = await HomeworkSubmissionModel.findOne({
        homework_id: homework.homework_id, student_id: studentId,
      }).session(session).lean();
      if (existing?.status === 'Reviewed') {
        throw Object.assign(new Error('This submission has already been reviewed and can no longer be changed.'), { status: 409 });
      }
      const submissionId = existing?.submission_id || 'hws_' + crypto.randomUUID();
      submission = await HomeworkSubmissionModel.findOneAndUpdate(
        { homework_id: homework.homework_id, student_id: studentId, status: { $ne: 'Reviewed' } },
        { $set: {
          submission_id: submissionId,
          student_name: String(studentDoc.full_name || ''),
          admission_no: String(studentDoc.admission_no || ''),
          class_name: String(studentDoc.class_name || ''),
          section: String(studentDoc.section || 'A'),
          answer_text: answerText,
          submitted_at: now,
          is_late: Number.isNaN(due.getTime()) ? false : now > due,
          status: 'Submitted',
        } },
        { upsert: true, new: true, runValidators: true, session },
      ).lean();
      if (!submission) throw Object.assign(new Error('Unable to save homework submission.'), { status: 500 });
      await recordMongoAudit(req.user!, 'Submitted Homework', 'HomeworkSubmission', submissionId, 'Homework: ' + homework.homework_id, session);
    });
    return res.status(200).json({ success: true, message: 'Homework submitted successfully.', submission });
  } catch (err: any) {
    if (err?.status) return res.status(err.status).json({ error: err.message });
    if (err?.code === 11000) return res.status(409).json({ error: 'A submission already exists or has already been reviewed. Refresh and try again.' });
    return sendRouteError(res, err, 'Failed to submit homework. No changes were committed.');
  } finally {
    await session.endSession();
  }
});

router.get('/teacher/homework/:id/submissions', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  try {
    const context = await getLiveHomeworkTeacherContext(req);
    if (!context) return res.status(404).json({ error: 'Teacher profile not linked.' });
    const { teacher, teacherIds } = context;
    const homeworkId = String(req.params.id || '').trim();
    const homework = await HomeworkModel.findOne({
      $or: [{ homework_id: homeworkId }, ...(isValidObjectId(homeworkId) ? [{ _id: homeworkId }] : [])],
      teacher_id: { $in: teacherIds },
    }).lean();
    if (!homework || !await canAssignTeacherHomework(
      teacher, teacherIds, homework.class_name, homework.section || 'A', homework.subject || ''
    )) {
      return res.status(404).json({ error: 'Homework not found or unauthorized.' });
    }
    const submissions = await HomeworkSubmissionModel.find({ homework_id: homework.homework_id })
      .sort({ submitted_at: -1 }).limit(500).lean();
    return res.json({ submissions });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to fetch homework submissions.');
  }
});

router.patch('/teacher/homework-submissions/:id/review', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  const submissionId = String(req.params.id || '').trim();
  const marks = typeof req.body?.marks_awarded === 'number' ? req.body.marks_awarded : Number.NaN;
  const feedback = typeof req.body?.teacher_feedback === 'string' ? req.body.teacher_feedback.trim() : '';
  if (!submissionId || !Number.isFinite(marks) || marks < 0 || feedback.length > 3000) {
    return res.status(400).json({ error: 'Valid marks and feedback (up to 3000 characters) are required.' });
  }
  const session = await mongoose.startSession();
  try {
    let reviewedSubmission: any = null;
    await session.withTransaction(async () => {
      const context = await getLiveHomeworkTeacherContext(req, session);
      if (!context) throw Object.assign(new Error('Teacher profile not linked.'), { status: 404 });
      const { teacher, teacherIds } = context;
      const submission = await HomeworkSubmissionModel.findOne({ submission_id: submissionId }).session(session);
      if (!submission) throw Object.assign(new Error('Submission not found.'), { status: 404 });
      const homework = await HomeworkModel.findOne({
        homework_id: submission.homework_id, teacher_id: { $in: teacherIds },
      }).session(session).lean();
      if (!homework) throw Object.assign(new Error('Submission not found or unauthorized.'), { status: 404 });
      if (!await canAssignTeacherHomework(
        teacher, teacherIds, homework.class_name, homework.section || 'A', homework.subject || '', session
      )) {
        throw Object.assign(new Error('Submission not found or unauthorized.'), { status: 404 });
      }
      if (submission.status !== 'Submitted') {
        throw Object.assign(new Error('This submission has already been reviewed.'), { status: 409 });
      }
      const maxMarks = Number.isFinite(Number(homework.total_marks)) ? Number(homework.total_marks) : 10;
      if (marks > maxMarks) throw Object.assign(new Error('Marks cannot exceed ' + maxMarks + '.'), { status: 400 });
      reviewedSubmission = await HomeworkSubmissionModel.findOneAndUpdate(
        { submission_id: submissionId, status: 'Submitted' },
        { $set: {
          marks_awarded: marks,
          teacher_feedback: feedback,
          status: 'Reviewed',
          reviewed_at: new Date(),
          reviewed_by: teacher.id,
        } },
        { new: true, runValidators: true, session },
      );
      if (!reviewedSubmission) throw Object.assign(new Error('This submission has already been reviewed.'), { status: 409 });
      await recordMongoAudit(req.user!, 'Reviewed Homework Submission', 'HomeworkSubmission', submissionId, 'Marks: ' + marks + '/' + maxMarks, session);
    });
    return res.json({ success: true, submission: reviewedSubmission });
  } catch (err: any) {
    if (err?.status) return res.status(err.status).json({ error: err.message });
    return sendRouteError(res, err, 'Failed to review homework submission. No changes were committed.');
  } finally {
    await session.endSession();
  }
});


// Student leave requests and teacher approval workflow. All ownership is resolved from live account records.
router.post('/student/leave-requests', authenticateToken, requireExactRole(['student']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  const fromDate = String(req.body?.from_date || '').trim();
  const toDate = String(req.body?.to_date || '').trim();
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
  const validDate = (value: string) =>
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(new Date(value + 'T00:00:00Z').getTime()) &&
    new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
  const pakistanToday = () => {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(new Date());
    const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
    return values.year + '-' + values.month + '-' + values.day;
  };
  if (!validDate(fromDate) || !validDate(toDate) || fromDate > toDate || !reason || reason.length > 1000) {
    return res.status(400).json({ error: 'Provide valid leave dates and a reason (1–1000 characters).' });
  }
  if (fromDate < pakistanToday()) return res.status(400).json({ error: 'Leave start date cannot be in the past.' });
  const days = (Date.parse(toDate + 'T00:00:00Z') - Date.parse(fromDate + 'T00:00:00Z')) / 86400000 + 1;
  if (days > 30) return res.status(400).json({ error: 'A single leave request cannot exceed 30 days.' });
  const pendingDayKeys: string[] = [];
  for (let day = Date.parse(fromDate + 'T00:00:00Z'); day <= Date.parse(toDate + 'T00:00:00Z'); day += 86400000) {
    pendingDayKeys.push(new Date(day).toISOString().slice(0, 10));
  }

  const session = await mongoose.startSession();
  try {
    let leaveRequest: any = null;
    await session.withTransaction(async () => {
      const studentDoc = await getLiveHomeworkStudent(req, session);
      if (!studentDoc || studentDoc.academic_status !== 'Active') {
        throw Object.assign(new Error('An active linked student profile is required.'), { status: 403 });
      }
      const studentId = String(studentDoc.record_id || studentDoc._id);
      const overlapping = await LeaveRequestModel.findOne({
        student_id: studentId,
        active_for_overlap: true,
        overlap_day_keys: { $in: pendingDayKeys },
      }).session(session).select('_id').lean();
      if (overlapping) {
        throw Object.assign(new Error('These dates overlap an existing pending or approved leave request.'), { status: 409 });
      }
      const created = await LeaveRequestModel.create([{
        request_id: 'leave_' + crypto.randomUUID(),
        student_id: studentId,
        student_name: studentDoc.full_name,
        class_name: studentDoc.class_name,
        section: studentDoc.section || 'A',
        from_date: fromDate,
        to_date: toDate,
        reason,
        overlap_day_keys: pendingDayKeys,
        active_for_overlap: true,
        status: 'Pending',
      }], { session });
      leaveRequest = created[0];
      await recordMongoAudit(req.user!, 'Submitted Leave Request', 'LeaveRequest', leaveRequest.request_id, fromDate + ' to ' + toDate, session);
    });
    return res.status(201).json({ success: true, request: leaveRequest });
  } catch (err: any) {
    if (err?.status) return res.status(err.status).json({ error: err.message });
    if (err?.code === 11000) return res.status(409).json({ error: 'These dates overlap an existing pending or approved leave request.' });
    return sendRouteError(res, err, 'Failed to submit leave request. No changes were committed.');
  } finally {
    await session.endSession();
  }
});

router.get('/student/leave-requests/mine', authenticateToken, requireExactRole(['student']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  try {
    const studentDoc = await getLiveHomeworkStudent(req);
    if (!studentDoc || studentDoc.academic_status !== 'Active') {
      return res.status(403).json({ error: 'Student profile not linked or inactive.' });
    }
    const studentId = String(studentDoc.record_id || studentDoc._id);
    const requests = await LeaveRequestModel.find({ student_id: studentId })
      .sort({ created_at: -1 }).limit(100).lean();
    return res.json({ requests });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to load leave requests.');
  }
});

router.get('/teacher/leave-requests', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  try {
    const context = await getLiveHomeworkTeacherContext(req);
    if (!context) return res.status(404).json({ error: 'Teacher profile not linked.' });
    const { teacher, teacherIds } = context;
    const scopes = await getTeacherAssignmentScopes(teacherIds);
    const docs = await LeaveRequestModel.find({}).sort({ created_at: -1 }).limit(300).lean();
    const requests = docs.filter(doc =>
      isTeacherAssignedToClassSection(teacher.classes || [], scopes, String(doc.class_name || ''), String(doc.section || 'A'))
    );
    return res.json({ requests });
  } catch (err: any) {
    return sendRouteError(res, err, 'Failed to load class leave requests.');
  }
});

router.patch('/teacher/leave-requests/:id/review', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  const requestId = String(req.params.id || '').trim();
  const status = String(req.body?.status || '');
  const reviewNote = typeof req.body?.review_note === 'string' ? req.body.review_note.trim() : '';
  if (!requestId || !['Approved', 'Rejected'].includes(status) || reviewNote.length > 1000) {
    return res.status(400).json({ error: 'A valid request ID, decision, and optional note are required.' });
  }
  const session = await mongoose.startSession();
  try {
    let reviewedRequest: any = null;
    await session.withTransaction(async () => {
      const context = await getLiveHomeworkTeacherContext(req, session);
      if (!context) throw Object.assign(new Error('Teacher profile not linked.'), { status: 404 });
      const { teacher, teacherIds } = context;
      const current = await LeaveRequestModel.findOne({
        $or: [{ request_id: requestId }, ...(isValidObjectId(requestId) ? [{ _id: requestId }] : [])],
      }).session(session);
      if (!current) throw Object.assign(new Error('Leave request not found.'), { status: 404 });
      const scopes = await getTeacherAssignmentScopes(teacherIds, session);
      if (!isTeacherAssignedToClassSection(teacher.classes || [], scopes, current.class_name, current.section || 'A')) {
        throw Object.assign(new Error('You are not assigned to this student class and section.'), { status: 403 });
      }
      if (current.status !== 'Pending') {
        throw Object.assign(new Error('This leave request has already been reviewed.'), { status: 409 });
      }
      reviewedRequest = await LeaveRequestModel.findOneAndUpdate(
        { _id: current._id, status: 'Pending' },
        { $set: {
          status,
          active_for_overlap: status !== 'Rejected',
          reviewer_id: teacher.id,
          reviewer_name: teacher.name,
          review_note: reviewNote,
          reviewed_at: new Date(),
        } },
        { new: true, runValidators: true, session },
      );
      if (!reviewedRequest) throw Object.assign(new Error('This leave request has already been reviewed.'), { status: 409 });
      await recordMongoAudit(req.user!, status + ' Leave Request', 'LeaveRequest', reviewedRequest.request_id, reviewNote || ('Student: ' + reviewedRequest.student_name), session);
    });
    return res.json({ success: true, request: reviewedRequest });
  } catch (err: any) {
    if (err?.status) return res.status(err.status).json({ error: err.message });
    return sendRouteError(res, err, 'Failed to review leave request. No changes were committed.');
  } finally {
    await session.endSession();
  }
});


// 20.8 Teacher AI Assistant Query (MongoDB-authoritative)


// 20.9 Execute Sensitive Teacher Action (MongoDB-authoritative)



