import express, { type Request, type Response } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import jsonwebtoken from 'jsonwebtoken';
import fs from 'fs';
import path from 'path';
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
import { isClassAssignedToTeacher, normalizeClassAccessLabel } from './classAccess.ts';
import { canAssignTeacherHomework, getTeacherAssignmentScopes, isTeacherAssignedToClassSection, isTeacherSubjectAssigned } from './teacherHomeworkAccess.ts';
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
  toFeePaymentDto,
  AdmissionModel,
  computeAdmissionDedupeKey,
  toAdmissionDto,
  TimetableModel,
  toTimetableDto,
  AnnouncementModel,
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

export const router = express.Router();
router.use('/finance', financeRouter);

// Concurrency lock for in-flight fee payment operations per voucher ID (single-process fast guard, paired with DB atomic filter)
const activePaymentLocks = new Set<string>();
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

async function findStudentByAnyId(rawId: string): Promise<any | null> {
  const trimmed = String(rawId || '').trim();
  if (!trimmed) return null;
  const clauses: Record<string, any>[] = [
    { record_id: trimmed },
    { admission_no: { $regex: new RegExp(`^${escapeRegexLiteral(trimmed)}$`, 'i') } },
  ];
  if (mongoose.Types.ObjectId.isValid(trimmed) && /^[a-fA-F0-9]{24}$/.test(trimmed)) {
    clauses.push({ _id: new mongoose.Types.ObjectId(trimmed) });
  }
  return StudentModel.findOne({ $or: clauses });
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

async function getLinkedStudentIdsForParent(user: {
  id: string;
  email?: string;
  linked_id?: string;
  linked_student_ids?: string[];
}): Promise<Set<string>> {
  const ids = new Set<string>();
  if (user.linked_id) ids.add(String(user.linked_id).trim());
  if (Array.isArray(user.linked_student_ids)) {
    for (const s of user.linked_student_ids) {
      if (s && String(s).trim()) ids.add(String(s).trim());
    }
  }

  const parentQueryClauses: Record<string, any>[] = [{ user_id: user.id }];
  if (user.email) {
    parentQueryClauses.push({ email: user.email.toLowerCase() });
  }
  const [parentDoc, childDocs] = await Promise.all([
    ParentModel.findOne({ $or: parentQueryClauses }).lean(),
    StudentModel.find({ parent_user_id: user.id }).select('record_id _id').lean(),
  ]);

  if (parentDoc && Array.isArray(parentDoc.linked_students)) {
    for (const rawLinked of parentDoc.linked_students) {
      const clean = String(rawLinked || '').trim();
      if (clean) ids.add(clean);
    }
  }

  for (const child of childDocs) {
    const cid = child.record_id || (child._id ? child._id.toString() : '');
    if (cid) ids.add(cid);
  }

  // Normalize any ObjectId or admission_no references in ids to include canonical student DTO IDs
  if (ids.size > 0) {
    const idArr = Array.from(ids);
    const objIds = idArr
      .filter(v => mongoose.Types.ObjectId.isValid(v) && /^[a-fA-F0-9]{24}$/.test(v))
      .map(v => new mongoose.Types.ObjectId(v));
    const matchedStudents = await StudentModel.find({
      $or: [
        { record_id: { $in: idArr } },
        { admission_no: { $in: idArr } },
        ...(objIds.length > 0 ? [{ _id: { $in: objIds } }] : []),
      ],
    })
      .select('record_id _id')
      .lean();
    for (const st of matchedStudents) {
      if (st.record_id) ids.add(st.record_id);
      if (st._id) ids.add(st._id.toString());
    }
  }

  return ids;
}

async function getAuthenticatedTeacherMongo(req: AuthenticatedRequest): Promise<TeacherDto | null> {
  if (!req.user) return null;
  const clauses: Record<string, any>[] = [];
  if (req.user.linked_id) {
    const lid = String(req.user.linked_id).trim();
    if (lid) {
      clauses.push({ record_id: lid });
      if (mongoose.Types.ObjectId.isValid(lid) && /^[a-fA-F0-9]{24}$/.test(lid)) {
        clauses.push({ _id: new mongoose.Types.ObjectId(lid) });
      }
    }
  }
  if (req.user.id) {
    clauses.push({ user_id: req.user.id });
  }
  if (req.user.email) {
    clauses.push({ email: req.user.email.toLowerCase() });
  }
  if (clauses.length === 0) return null;

  const teacherDoc = await TeacherModel.findOne({ $or: clauses }).lean();
  if (!teacherDoc) return null;

  const dto = toTeacherDto(teacherDoc);
  const teacherIds = Array.from(
    new Set([dto.id, teacherDoc._id ? teacherDoc._id.toString() : ''].filter(Boolean))
  );
  const assignmentDocs = await TeacherAssignmentModel.find({
    teacher_id: { $in: teacherIds },
  })
    .select('class_name')
    .lean();

  const mergedClasses = [...dto.classes];
  for (const asg of assignmentDocs) {
    if (
      asg.class_name &&
      !mergedClasses.some(existing => existing.toLowerCase() === asg.class_name.toLowerCase())
    ) {
      mergedClasses.push(asg.class_name);
    }
  }
  dto.classes = mergedClasses;
  return dto;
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
  details?: string
): Promise<void> {
  await AuditLogModel.create({
    user_id: user.id || 'system',
    user_name: user.name || 'System',
    user_role: user.role || 'admin',
    action,
    target_type,
    target_id: target_id || '',
    details: details || '',
    timestamp: new Date().toISOString(),
  });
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

    const passwordMatch = await bcrypt.compare(password, userDoc.password_hash);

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
    try {
      const decoded: any = jsonwebtoken.decode(rawToken);
      await revokeToken(rawToken, typeof decoded?.exp === 'number' ? decoded.exp : undefined, 'logout');
    } catch {
      await revokeToken(rawToken, undefined, 'logout');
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

  if (!full_name || !email || !password || !father_name || !class_name) {
    return res.status(400).json({ error: 'Full name, email, password, father name, and class are required' });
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
    const newStudentId = `std_${ts}_${randSuffix}`;
    const newUserId = `usr_${ts}_${randSuffix}`;
    const year = new Date().getFullYear();

    let admission_no = '';
    for (let attempt = 0; attempt < 10; attempt++) {
      const candidate = `SSC-${year}-${Math.floor(1000 + Math.random() * 9000)}`;
      const exists = await StudentModel.exists({ admission_no: candidate });
      if (!exists) {
        admission_no = candidate;
        break;
      }
    }
    if (!admission_no) {
      admission_no = `SSC-${year}-${String(ts).slice(-5)}`;
    }

    const cleanClassName = sanitizePlainText(class_name, 120);
    const cleanSection = sanitizePlainText(section, 60) || 'A';

    // Allocate unique roll_no within (class_name, section)
    const totalStudentsCount = await StudentModel.countDocuments();
    let rollNum = totalStudentsCount + 101;
    let roll_no = String(rollNum);
    while (
      await StudentModel.exists({
        class_name: { $regex: new RegExp(`^${escapeRegexLiteral(cleanClassName)}$`, 'i') },
        section: { $regex: new RegExp(`^${escapeRegexLiteral(cleanSection)}$`, 'i') },
        roll_no,
      })
    ) {
      rollNum++;
      roll_no = String(rollNum);
    }

    const admissionDate = new Date().toISOString().split('T')[0];
    const cleanFullName = sanitizePlainText(full_name, 150);
    const cleanFatherName = sanitizePlainText(father_name, 150);
    const cleanPhone = phone ? sanitizePlainText(phone, 40) : '';
    const cleanAddress = address ? sanitizePlainText(address, 300) : 'Paharpur, Dera Ismail Khan';
    const normalizedGender: 'Male' | 'Female' | 'Other' =
      gender === 'Female' ? 'Female' : gender === 'Other' ? 'Other' : 'Male';
    const cleanDob = dob ? sanitizePlainText(dob, 20) : '2010-01-01';

    const createdUser = await UserModel.create({
      record_id: newUserId,
      email: cleanEmail,
      password_hash,
      name: cleanFullName,
      role: 'student',
      phone: cleanPhone,
      linked_id: newStudentId,
      linked_student_ids: [],
      status: 'active',
    });

    let createdStudent: any;
    try {
      createdStudent = await StudentModel.create({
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
      });
    } catch (studentErr) {
      await UserModel.deleteOne({ _id: createdUser._id }).catch(() => {});
      throw studentErr;
    }

    const academicYear = '2026-2027';
    await EnrollmentModel.create({
      record_id: `enr_${ts}_${randSuffix}`,
      student_id: newStudentId,
      student_name: cleanFullName,
      class_name: cleanClassName,
      section: cleanSection,
      academic_year: academicYear,
      roll_no,
      enrolled_date: admissionDate,
      status: 'Active',
      active_enrollment_key: computeActiveEnrollmentKey(newStudentId, academicYear, 'Active'),
    }).catch(() => {});

    const userDto = toUserDto(createdUser);
    const studentDto = toStudentDto(createdStudent);

    await recordMongoAudit(
      { id: userDto.id, name: userDto.name, role: userDto.role },
      'Student Account Registered',
      'Student',
      studentDto.id,
      `Class: ${studentDto.class_name}`
    );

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

    // Optional child linking during signup requires BOTH matching admission_no AND child_dob
    if (child_admission_no && String(child_admission_no).trim()) {
      const cleanAdm = String(child_admission_no).trim().toUpperCase();
      const cleanChildDob = child_dob ? String(child_dob).trim() : '';
      if (!cleanChildDob) {
        return res.status(400).json({
          error: 'Child date of birth is required when linking a student by admission number during registration',
        });
      }
      const studentDoc = await StudentModel.findOne({
        admission_no: { $regex: new RegExp(`^${escapeRegexLiteral(cleanAdm)}$`, 'i') },
      });
      if (!studentDoc || studentDoc.dob !== cleanChildDob) {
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

    const createdUser = await UserModel.create({
      record_id: newUserId,
      email: cleanEmail,
      password_hash,
      name: cleanName,
      role: 'parent',
      phone: cleanPhone,
      linked_id: linkedStudentIds[0] || '',
      linked_student_ids: linkedStudentIds,
      status: 'active',
    });

    if (pendingStudentDoc) {
      const claimedStudent = await claimStudentForParent(
        pendingStudentDoc, newUserId, createdUser._id.toString()
      );
      if (!claimedStudent) {
        await UserModel.deleteOne({ _id: createdUser._id });
        return res.status(409).json({
          error: 'This student is already linked to another parent account. Please contact the school administration.',
        });
      }
      linkedStudentDtos.push(toStudentDto(claimedStudent));
    }

    try {
      await ParentModel.create({
        record_id: `prt_${newUserId}`,
        user_id: newUserId,
        name: cleanName,
        father_name: cleanName,
        phone: cleanPhone,
        email: cleanEmail,
        address: cleanAddress,
        occupation: cleanOccupation,
        linked_students: linkedStudentIds,
      });
    } catch (parentCreateError) {
      if (pendingStudentDoc) {
        await StudentModel.updateOne(
          { _id: pendingStudentDoc._id, parent_user_id: newUserId },
          { $set: { parent_user_id: '' } }
        ).catch(() => {});
      }
      await UserModel.deleteOne({ _id: createdUser._id }).catch(() => {});
      throw parentCreateError;
    }

    const userDto = toUserDto(createdUser);
    await recordMongoAudit(
      { id: userDto.id, name: userDto.name, role: userDto.role },
      'Parent Account Registered',
      'Parent',
      userDto.id,
      `Linked students: ${linkedStudentIds.length}`
    );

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

    const chosenSubject = String(subject || specialization || 'General').trim();
    const chosenSpec = String(specialization || subject || '').trim();

    // 1. Create Teacher profile in 'Pending' state
    const teacherDoc = await TeacherModel.create({
      record_id: newTeacherId,
      user_id: newUserId,
      name: String(full_name).trim(),
      father_name: father_name ? String(father_name).trim() : '',
      cnic: cnic ? String(cnic).trim() : '',
      profile_photo: profile_photo ? String(profile_photo).trim() : '',
      qualification: String(qualification).trim(),
      subject: chosenSubject,
      specialization: chosenSpec,
      classes: [],
      contact_no: cleanPhone,
      email: cleanEmail,
      joining_date: new Date().toISOString().split('T')[0],
      experience: experience ? String(experience).trim() : '',
      status: 'Pending',
      bio: bio ? String(bio).trim() : '',
    });

    // 2. Create User account strictly with role: 'teacher' and status: 'pending'
    await UserModel.create({
      record_id: newUserId,
      email: cleanEmail,
      name: String(full_name).trim(),
      password_hash,
      role: 'teacher',
      status: 'pending',
      linked_id: newTeacherId,
      phone: cleanPhone,
    });

    // 3. Log to AuditLog
    await AuditLogModel.create({
      log_id: `aud_${ts}_${randSuffix}`,
      user_id: newUserId,
      user_name: String(full_name).trim(),
      role: 'teacher',
      action: 'TEACHER_SIGNUP_REQUEST',
      details: `Teacher self-registration submitted: ${full_name} (${cleanEmail}), subject: ${chosenSubject}. Pending admin approval.`,
      ip_address: req.ip || '',
    }).catch(() => {});

    // 4. Create Notification for School Admin
    await NotificationModel.create({
      notification_id: `notif_${ts}_${randSuffix}`,
      user_id: 'admin',
      role: 'admin',
      title: 'New Teacher Signup Application',
      message: `${full_name} (${cleanEmail}) applied for teacher position (${chosenSubject}). Please review in Admin Console.`,
      type: 'info',
      read: false,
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
  const ids = await getLinkedStudentIdsForParent({
    id: userId,
    email: email || userDoc?.email,
    linked_id: userDoc?.linked_id,
    linked_student_ids: userDoc?.linked_student_ids,
  });
  if (ids.size === 0) return [];
  const idArr = Array.from(ids);
  const objIds = idArr
    .filter(v => mongoose.Types.ObjectId.isValid(v) && /^[a-fA-F0-9]{24}$/.test(v))
    .map(v => new mongoose.Types.ObjectId(v));
  const docs = await StudentModel.find({
    $or: [
      { record_id: { $in: idArr } },
      { admission_no: { $in: idArr } },
      { parent_user_id: userId },
      ...(objIds.length > 0 ? [{ _id: { $in: objIds } }] : []),
    ],
  })
    .sort({ created_at: -1, _id: -1 })
    .lean();
  return docs.map(toStudentDto);
}

async function claimStudentForParent(studentDoc: any, canonicalUserId: string, mongoUserId: string): Promise<any | null> {
  return StudentModel.findOneAndUpdate(
    buildStudentParentClaimFilter(studentDoc._id, canonicalUserId, mongoUserId),
    { $set: { parent_user_id: canonicalUserId } },
    { returnDocument: 'after', runValidators: true }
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

    const canonicalStudentId = studentDoc.record_id || studentDoc._id.toString();
    const canonicalUserId = userDoc.record_id || userDoc._id.toString();

    const claimedStudent = await claimStudentForParent(studentDoc, canonicalUserId, userDoc._id.toString());
    if (!claimedStudent) {
      return res.status(409).json({
        error: 'This student is already linked to another parent account. Please contact school administration.',
      });
    }

    await UserModel.findOneAndUpdate(
      { _id: userDoc._id },
      {
        $addToSet: { linked_student_ids: canonicalStudentId },
        $set: { linked_id: canonicalStudentId },
      },
      { returnDocument: 'after', runValidators: true }
    );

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
      { upsert: true }
    );

    await recordMongoAudit(
      req.user!,
      'Linked Student to Parent',
      'Student',
      canonicalStudentId,
      `Admission No: ${studentDoc.admission_no}`
    );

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

    const claimedStudent = await claimStudentForParent(studentDoc, canonicalUserId, userDoc._id.toString());
    if (!claimedStudent) {
      return res.status(409).json({
        error: 'This student is already linked to another parent account. Please contact school administration.',
      });
    }

    await UserModel.findOneAndUpdate(
      { _id: userDoc._id },
      {
        $addToSet: { linked_student_ids: canonicalStudentId },
        $set: { linked_id: canonicalStudentId },
      },
      { returnDocument: 'after', runValidators: true }
    );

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
      { upsert: true }
    );

    await recordMongoAudit(
      req.user!,
      'Linked Student to Guardian Account',
      'Student',
      canonicalStudentId,
      `Name: ${studentDoc.full_name}, Class: ${studentDoc.class_name}, Roll: ${studentDoc.roll_no}`
    );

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

    const filteredIds = (userDoc.linked_student_ids || []).filter((id: string) => !idsToPull.has(id));
    const nextActiveChildId =
      !userDoc.linked_id || idsToPull.has(userDoc.linked_id)
        ? filteredIds[0] || ''
        : userDoc.linked_id;

    await UserModel.updateOne(
      { _id: userDoc._id },
      {
        $pull: { linked_student_ids: { $in: Array.from(idsToPull) } },
        $set: { linked_id: nextActiveChildId },
      }
    );

    // Conditional update prevents a stale unlink request from clearing a new parent's claim.
    await StudentModel.updateOne(
      {
        _id: studentDoc._id,
        parent_user_id: { $in: [canonicalUserId, userDoc._id.toString()] },
      },
      { $set: { parent_user_id: '' } }
    );

    await ParentModel.updateMany(
      { $or: [{ user_id: canonicalUserId }, { email: userDoc.email.toLowerCase() }] },
      { $pull: { linked_students: { $in: Array.from(idsToPull) } } }
    );

    await recordMongoAudit(
      req.user!,
      'Unlinked Student from Guardian Account',
      'Student',
      canonicalStudentId,
      `Student: ${studentDoc.full_name}`
    );

    const remainingLinked = await fetchLinkedStudentsForParentUser(canonicalUserId, userDoc.email);
    return res.json({
      success: true,
      message: `Successfully unlinked ${studentDoc.full_name} from your account.`,
      linked_students: remainingLinked,
      active_child_id: nextActiveChildId || undefined,
    });
  } catch (err: any) {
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
    if (!userDoc) {
      return res.status(404).json({ error: 'User not found' });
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
  try {
    const parentDoc = await findParentByAnyId(req.params.id);
    const userDoc = await findUserByAnyId(parentDoc?.user_id || req.params.id);

    if (!parentDoc && (!userDoc || userDoc.role !== 'parent')) {
      return res.status(404).json({ error: 'Parent profile not found' });
    }

    const ownerUserId = userDoc ? userDoc.record_id || userDoc._id.toString() : parentDoc?.user_id;
    const parentName = userDoc?.name || parentDoc?.name || req.params.id;

    if (parentDoc) {
      await ParentModel.deleteOne({ _id: parentDoc._id });
    } else if (ownerUserId) {
      await ParentModel.deleteMany({ user_id: ownerUserId });
    }

    if (userDoc && userDoc.role === 'parent') {
      await UserModel.deleteOne({ _id: userDoc._id });
    }

    if (ownerUserId) {
      await StudentModel.updateMany({ parent_user_id: ownerUserId }, { $set: { parent_user_id: '' } });
    }

    await recordMongoAudit(req.user!, 'Deleted Parent Account', 'Parent', ownerUserId || req.params.id, `Name: ${parentName}`);
    return res.json({ message: 'Parent account deleted successfully', id: ownerUserId || req.params.id });
  } catch (err: any) {
    return res.status(500).json({ error: sanitizeErrorMessage(err?.message || 'Failed to delete parent account') });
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

    // Admin linking must obey the same atomic one-parent ownership claim as self-service linking.
    const claimedStudent = await claimStudentForParent(studentDoc, canonicalParentId, parentUser._id.toString());
    if (!claimedStudent) {
      return res.status(409).json({
        error: 'This student is already linked to another parent account. Unlink the existing relationship before assigning a new parent.',
      });
    }

    const updatedParent = await UserModel.findOneAndUpdate(
      { _id: parentUser._id, role: 'parent' },
      {
        $addToSet: { linked_student_ids: canonicalStudentId },
        ...(!parentUser.linked_id ? { $set: { linked_id: canonicalStudentId } } : {}),
      },
      { returnDocument: 'after', runValidators: true }
    );
    if (!updatedParent) {
      if (!studentDoc.parent_user_id) {
        await StudentModel.updateOne(
          { _id: studentDoc._id, parent_user_id: canonicalParentId },
          { $set: { parent_user_id: '' } }
        );
      }
      return res.status(404).json({ error: 'Parent account not found.' });
    }

    await ParentModel.findOneAndUpdate(
      { $or: [{ user_id: canonicalParentId }, { email: parentUser.email.toLowerCase() }] },
      {
        $setOnInsert: {
          record_id: `prt_${canonicalParentId}`,
          user_id: canonicalParentId,
          name: parentUser.name,
          father_name: parentUser.name,
          phone: parentUser.phone || '',
          email: parentUser.email.toLowerCase(),
        },
        $addToSet: { linked_students: canonicalStudentId },
      },
      { upsert: true }
    );

    await recordMongoAudit(
      req.user!,
      'Admin Linked Student to Parent',
      'ParentLink',
      canonicalStudentId,
      `Parent: ${parentUser.name}, Student: ${claimedStudent.full_name}`
    );

    return res.json({
      success: true,
      message: `Linked student ${claimedStudent.full_name} to parent ${parentUser.name}`,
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

    const filteredIds = (parentUser.linked_student_ids || []).filter((id: string) => !idsToPull.has(id));
    parentUser.linked_student_ids = filteredIds;
    if (!parentUser.linked_id || idsToPull.has(parentUser.linked_id)) {
      parentUser.linked_id = filteredIds.length > 0 ? filteredIds[0] : '';
    }
    await parentUser.save();

    if (studentDoc.parent_user_id === canonicalParentId || studentDoc.parent_user_id === String(parent_id)) {
      studentDoc.parent_user_id = '';
      await studentDoc.save();
    }

    await ParentModel.updateMany(
      { $or: [{ user_id: canonicalParentId }, { email: parentUser.email.toLowerCase() }] },
      { $pull: { linked_students: { $in: Array.from(idsToPull) } } }
    );

    await recordMongoAudit(
      req.user!,
      'Admin Unlinked Student from Parent',
      'ParentLink',
      canonicalStudentId,
      `Parent: ${parentUser.name}`
    );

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
      ? Array.from(new Set([teacher.id, req.user?.linked_id, req.user?.id].filter((id): id is string => Boolean(id))))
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
        (req.user.linked_id ? await findStudentByAnyId(req.user.linked_id) : null) ||
        (await StudentModel.findOne({ user_id: req.user.id }));
      return res.json(ownDoc ? [toStudentDto(ownDoc)] : []);
    }

    // Object-level isolation for parents (explicitly linked children only — no phone-matching escalation)
    if (req.user?.role === 'parent') {
      const linkedStudents = await fetchLinkedStudentsForParentUser(req.user.id, req.user.email);
      return res.json(linkedStudents);
    }

    const docs = await StudentModel.find().sort({ created_at: -1, _id: -1 }).lean();
    let result = docs.map(toStudentDto);

    // Object-level isolation for teachers (only assigned classes)
    if (req.user?.role === 'teacher') {
      const teacher = await getAuthenticatedTeacherMongo(req);
      const assignedClasses = teacher?.classes || [];
      const teacherIds = teacher
        ? Array.from(new Set([teacher.id, req.user?.linked_id, req.user?.id].filter((id): id is string => Boolean(id))))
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
      const isStudentSelf =
        (req.user.linked_id && studentIds.has(req.user.linked_id)) ||
        (student.user_id && student.user_id === req.user.id);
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
        ? Array.from(new Set([teacher.id, req.user?.linked_id, req.user?.id].filter((id): id is string => Boolean(id))))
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
      const isSelf =
        req.user.linked_id === teacher.id ||
        req.user.linked_id === teacherDoc._id.toString() ||
        teacher.user_id === req.user.id ||
        (teacher.email && teacher.email.toLowerCase() === req.user.email.toLowerCase());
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

    // Notify teacher
    if (teacher?.user_id) {
      await NotificationModel.create({
        notification_id: `notif_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        user_id: teacher.user_id,
        role: 'teacher',
        title: 'New Responsibility Assigned',
        message: `Admin assigned a new duty: "${title}" (Due: ${due_date}). Please review your tasks tab.`,
        type: 'info',
        read: false,
      }).catch(() => {});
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