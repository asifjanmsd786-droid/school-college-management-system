import express, { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { db, User, Student, Teacher, ClassItem, SubjectItem, SectionItem, EnrollmentItem, TeacherAssignmentItem, AdmissionApplication, AttendanceRecord, FeeRecord, TimetableEntry, Exam, ResultRecord, Announcement, SchoolEvent, GalleryItem, ContactMessage, SchoolSettings } from './db';
import {
  generateToken,
  authenticateToken,
  requireRole,
  requireExactRole,
  AuthenticatedRequest,
  authRateLimiter,
  contactRateLimiter,
  validateEmail,
  validatePassword,
} from './auth';
import { getMongoStatus } from './config/db';
import {
  UserModel,
  StudentModel,
  TeacherModel,
  ParentModel,
  ClassModel,
  SectionModel,
  SubjectModel,
  AttendanceModel,
  ExamModel,
  ResultModel,
  FeeModel,
  AdmissionModel,
  TimetableModel,
  AnnouncementModel,
  SchoolEventModel,
  GalleryModel,
  ContactMessageModel,
  SchoolSettingsModel,
  NotificationModel,
} from './models';
import mongoose from 'mongoose';
import { processAdminAiQuery, ControlledSchoolTools, AdminAiQueryContext } from './services/aiAssistantService';
import { AuditLogModel } from './models/AuditLog';
import { AdmissionHistoryModel } from './models/AdmissionHistory';
import { createStudent, countStudents, findStudentById, findStudentByAdmissionNo, listStudents, permanentlyDeleteStudent, updateStudent } from './repositories/studentRepository';
import { projectStudentToLegacy, removeStudentFromLegacyProjection } from './repositories/studentLegacyProjection';
import { createParent, deactivateParent, findParentById, findParentByEmail, findParentByUserId, linkStudent as linkParentStudent, listParents, unlinkStudent as unlinkParentStudent, updateParent } from './repositories/parentRepository';
import { projectParentToLegacy } from './repositories/parentLegacyProjection';
import { getSmsConfigStatus } from './services/smsService';
import { processGeminiAdminQuery } from './services/geminiAdminAgentService';



function escapeRegex(value: string): string {
  return String(value ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}


async function getMongoParentContext(req: AuthenticatedRequest) {
  if (req.user?.role !== 'parent') return null;
  const parent = await findParentById(req.user.id) || await findParentByEmail(req.user.email);
  if (!parent) return null;
  const mongoUser = await UserModel.findOne({
    role: 'parent',
    $or: [{ id: parent.id }, { email: parent.email }],
  }).lean();
  if (!mongoUser || mongoUser.status !== 'active') return null;
  return { parent, mongoUser };
}

async function getMongoLinkedStudents(parent: { linked_students: string[] }) {
  if (!parent.linked_students.length) return [];
  return listStudents({ id: { $in: parent.linked_students } });
}

export const router = express.Router();

// ==========================================
// 0. MONGODB ATLAS DATABASE STATUS & SYNC
// ==========================================

router.get('/mongodb/status', async (req: Request, res: Response) => {
  try {
    const status = await getMongoStatus();
    res.json(status);
  } catch (err: any) {
    res.status(500).json({
      connected: false,
      state: 'error',
      isAtlas: false,
      databaseName: 'shawan_school',
      host: 'unknown',
      uriMasked: 'Error checking MongoDB',
      error: err.message,
      lastChecked: new Date().toISOString(),
    });
  }
});

router.post('/mongodb/sync-all', authenticateToken, requireRole(['super_admin', 'admin']), (_req: AuthenticatedRequest, res: Response) => {
  return res.status(409).json({
    success: false,
    message: 'Legacy bulk synchronization is disabled. Use reviewed, module-specific migration procedures after a verified backup.',
  });
});

router.get('/mongodb/test-connection', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const start = Date.now();
    if (!mongoose.connection.db) {
      return res.status(503).json({ success: false, message: 'MongoDB not connected' });
    }
    const pingRes = await mongoose.connection.db.admin().ping();
    const latency = Date.now() - start;
    res.json({
      success: true,
      ping: pingRes,
      latencyMs: latency,
      databaseName: mongoose.connection.name,
      host: mongoose.connection.host,
      message: `Ping OK (${latency}ms) to MongoDB database "${mongoose.connection.name}"`,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/mongodb/collections', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    if (!mongoose.connection.db) {
      return res.json([]);
    }
    const list = await mongoose.connection.db.listCollections().toArray();
    const stats = [];
    for (const c of list) {
      const count = await mongoose.connection.db.collection(c.name).countDocuments();
      stats.push({ name: c.name, count, type: c.type || 'collection' });
    }
    res.json(stats);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 1. AUTHENTICATION & PROFILE
// ==========================================

router.post('/auth/login', authRateLimiter, async (req: Request, res: Response) => {
  const { email, password } = req.body;
  if (!email || !password) {
    return res.status(400).json({ error: 'Email and password are required' });
  }

  const cleanEmail = String(email).trim().toLowerCase();

  // MongoDB is the preferred authentication source. If an account exists in MongoDB,
  // a failed password must NOT fall back to legacy JSON, preventing credential bypasses.
  const mongoUser = await UserModel.findOne({ email: cleanEmail, status: 'active' }).lean();
  if (mongoUser) {
    const passwordMatch = await bcrypt.compare(String(password), mongoUser.password_hash);
    if (!passwordMatch) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const user: User = {
      id: mongoUser.role === 'parent' && mongoUser.id ? String(mongoUser.id) : String(mongoUser._id),
      email: mongoUser.email,
      password_hash: mongoUser.password_hash,
      name: mongoUser.name,
      role: mongoUser.role,
      phone: mongoUser.phone,
      avatar: mongoUser.avatar,
      linked_id: mongoUser.linked_id,
      linked_student_ids: mongoUser.linked_student_ids || [],
      created_at: mongoUser.created_at.toISOString(),
    };

    const token = generateToken(user);
    return res.json({
      token,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        phone: user.phone,
        linked_id: user.linked_id,
        linked_student_ids: user.linked_student_ids || [],
      },
    });
  }

  // Compatibility bridge: existing accounts remain usable until their individual
  // module/account migration is completed. No new credentials are initialized here.
  const legacyData = db.getData();
  const legacyUser = legacyData.users.find(u => u.email.toLowerCase() === cleanEmail);
  if (!legacyUser) {
    return res.status(401).json({ error: 'Invalid email or password' });
  }

  const passwordMatch = await bcrypt.compare(String(password), legacyUser.password_hash);
  if (!passwordMatch) {
    return res.status(401).json({ error: 'Invalid email or password' });
  }

  const token = generateToken(legacyUser);
  return res.json({
    token,
    user: {
      id: legacyUser.id,
      email: legacyUser.email,
      name: legacyUser.name,
      role: legacyUser.role,
      phone: legacyUser.phone,
      linked_id: legacyUser.linked_id,
      linked_student_ids: legacyUser.linked_student_ids || [],
    },
  });
});

// Student self-signup — MongoDB is the source of truth for the student profile and account.
router.post('/auth/register-student', authRateLimiter, async (req: Request, res: Response) => {
  try {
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
    } = req.body;

    if (!full_name || !email || !password || !father_name || !class_name) {
      return res.status(400).json({ error: 'Full name, email, password, father name, and class are required' });
    }

    if (password !== confirm_password) {
      return res.status(400).json({ error: 'Passwords do not match' });
    }

    const passCheck = validatePassword(password);
    if (!passCheck.valid) {
      return res.status(400).json({ error: passCheck.message });
    }

    const cleanEmail = String(email).trim().toLowerCase();
    if (!validateEmail(cleanEmail)) {
      return res.status(400).json({ error: 'Please provide a valid email address' });
    }

    const [mongoUser, mongoEmail] = await Promise.all([
      UserModel.findOne({ email: cleanEmail }).lean(),
      UserModel.exists({ email: cleanEmail }),
    ]);
    if (mongoUser || mongoEmail) {
      return res.status(409).json({ error: 'An account with this email address already exists' });
    }

    // Legacy accounts remain a compatibility boundary until the User module migrates.
    const legacyData = db.getData();
    if (legacyData.users.some(u => u.email.toLowerCase() === cleanEmail)) {
      return res.status(409).json({ error: 'An account with this email address already exists' });
    }

    const year = new Date().getFullYear();
    const randomNo = Math.floor(1000 + Math.random() * 9000);
    const admission_no = `SSC-${year}-${randomNo}`;
    const studentId = `std_${Date.now()}`;
    const password_hash = await bcrypt.hash(String(password), 12);

    const existingAdmission = await StudentModel.exists({ admission_no });
    if (existingAdmission) {
      return res.status(409).json({ error: 'Unable to allocate a unique admission number. Please try again.' });
    }

    const studentCountBeforeCreate = await countStudents();
    let mongoUserDoc: any = null;
    try {
      mongoUserDoc = await UserModel.create({
        email: cleanEmail,
        password_hash,
        name: String(full_name).trim(),
        role: 'student',
        phone: phone ? String(phone).trim() : '',
        linked_id: studentId,
        status: 'active',
      });

      const studentProfile = await createStudent({
        id: studentId,
        admission_no,
        full_name: String(full_name).trim(),
        father_name: String(father_name).trim(),
        dob: dob || '2010-01-01',
        gender: gender === 'Female' ? 'Female' : gender === 'Other' ? 'Other' : 'Male',
        class_name: String(class_name).trim(),
        section: section || 'A',
        contact_no: phone ? String(phone).trim() : '',
        address: address ? String(address).trim() : 'Paharpur, Dera Ismail Khan',
        emergency_contact: phone ? String(phone).trim() : '',
        admission_date: new Date().toISOString().split('T')[0],
        academic_status: 'Active',
        roll_no: String(studentCountBeforeCreate + 101),
        user_id: String(mongoUserDoc._id),
      });

      try { projectStudentToLegacy(studentProfile); } catch (projectionError) {
        console.warn('[Student Legacy Projection] Registration projection failed:', projectionError);
      }

      await AuditLogModel.create({
        user_id: String(mongoUserDoc._id),
        user_name: String(full_name).trim(),
        user_role: 'student',
        action: 'Student Account Registered',
        target_type: 'Student',
        target_id: studentId,
        details: `Class: ${class_name}`,
      });

      const userForToken: User = {
        id: String(mongoUserDoc._id),
        email: mongoUserDoc.email,
        password_hash,
        name: mongoUserDoc.name,
        role: 'student',
        phone: mongoUserDoc.phone,
        linked_id: studentId,
        linked_student_ids: [],
        created_at: mongoUserDoc.created_at.toISOString(),
      };
      const token = generateToken(userForToken);

      return res.status(201).json({
        message: 'Student account successfully created',
        token,
        user: {
          id: userForToken.id,
          email: userForToken.email,
          name: userForToken.name,
          role: userForToken.role,
          phone: userForToken.phone,
          linked_id: userForToken.linked_id,
        },
        studentProfile,
      });
    } catch (error) {
      if (mongoUserDoc?._id) {
        await UserModel.deleteOne({ _id: mongoUserDoc._id });
      }
      throw error;
    }
  } catch (err: any) {
    console.error('[Student Registration] failed:', err);
    return res.status(500).json({ error: err?.message || 'Unable to create student account' });
  }
});

// Parent self-signup — MongoDB User + Parent are authoritative.
router.post('/auth/register-parent', authRateLimiter, async (req: Request, res: Response) => {
  try {
    const { full_name, email, password, confirm_password, phone, address, child_admission_no, child_dob } = req.body;

    if (!full_name || !email || !password) {
      return res.status(400).json({ error: 'Full name, email, and password are required' });
    }
    if (password !== confirm_password) {
      return res.status(400).json({ error: 'Passwords do not match' });
    }
    const passCheck = validatePassword(password);
    if (!passCheck.valid) return res.status(400).json({ error: passCheck.message });

    const cleanEmail = String(email).trim().toLowerCase();
    if (!validateEmail(cleanEmail)) return res.status(400).json({ error: 'Please provide a valid email address' });

    const [mongoUser, legacyData] = await Promise.all([
      UserModel.findOne({ email: cleanEmail }).lean(),
      Promise.resolve(db.getData()),
    ]);
    if (mongoUser || legacyData.users.some(u => u.email.toLowerCase() === cleanEmail)) {
      return res.status(409).json({ error: 'An account with this email address already exists' });
    }

    const parentId = `usr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const password_hash = await bcrypt.hash(String(password), 12);
    let linkedStudentIds: string[] = [];
    let linkedStudent: any = null;

    if (child_admission_no) {
      const cleanAdm = String(child_admission_no).trim().toUpperCase();
      linkedStudent = await StudentModel.findOne({ admission_no: cleanAdm });
      if (linkedStudent) {
        if (child_dob && linkedStudent.dob !== String(child_dob).trim()) {
          linkedStudent = null;
        } else if (linkedStudent.parent_user_id && linkedStudent.parent_user_id !== parentId) {
          return res.status(409).json({ error: 'This student is already linked to another parent account.' });
        }
        if (linkedStudent) linkedStudentIds = [String(linkedStudent.id)];
      }
    }

    let mongoUserDoc: any = null;
    let parent: any = null;
    try {
      mongoUserDoc = await UserModel.create({
        id: parentId,
        email: cleanEmail,
        password_hash,
        name: String(full_name).trim(),
        role: 'parent',
        phone: phone ? String(phone).trim() : '',
        linked_id: linkedStudentIds[0] || '',
        linked_student_ids: linkedStudentIds,
        status: 'active',
      });

      parent = await createParent({
        id: parentId,
        user_id: String(mongoUserDoc._id),
        name: String(full_name).trim(),
        father_name: String(full_name).trim(),
        phone: phone ? String(phone).trim() : '',
        email: cleanEmail,
        address: address ? String(address).trim() : '',
        linked_students: linkedStudentIds,
        status: 'active',
      });

      if (linkedStudent) {
        await StudentModel.findOneAndUpdate(
          { id: String(linkedStudent.id) },
          { parent_user_id: parentId },
          { new: true, runValidators: true }
        );
      }

      const linkedStudents = await getMongoLinkedStudents(parent);
      const userForToken: User = {
        id: parentId,
        email: cleanEmail,
        password_hash,
        name: String(full_name).trim(),
        role: 'parent',
        phone: phone ? String(phone).trim() : '',
        linked_id: linkedStudentIds[0] || undefined,
        linked_student_ids: linkedStudentIds,
        created_at: mongoUserDoc.created_at.toISOString(),
      };

      await AuditLogModel.create({
        user_id: parentId,
        user_name: userForToken.name,
        user_role: 'parent',
        action: 'Parent Account Registered',
        target_type: 'Parent',
        target_id: parentId,
        details: `Linked students: ${linkedStudentIds.length}`,
      });

      try { projectParentToLegacy(parent, { ...userForToken, created_at: mongoUserDoc.created_at }); }
      catch (projectionError) { console.warn('[Parent Legacy Projection] Registration projection failed:', projectionError); }

      const token = generateToken(userForToken);
      return res.status(201).json({
        message: 'Parent account successfully created',
        token,
        user: {
          id: userForToken.id,
          email: userForToken.email,
          name: userForToken.name,
          role: userForToken.role,
          phone: userForToken.phone,
          linked_id: userForToken.linked_id,
          linked_student_ids: userForToken.linked_student_ids,
        },
        linked_students: linkedStudents,
      });
    } catch (error) {
      if (parent?.id) await ParentModel.deleteOne({ id: parent.id });
      if (mongoUserDoc?._id) await UserModel.deleteOne({ _id: mongoUserDoc._id });
      throw error;
    }
  } catch (err: any) {
    console.error('[Parent Registration] failed:', err);
    return res.status(500).json({ error: err?.message || 'Unable to create parent account' });
  }
});

// Parent link student endpoint (secure verification by Admission No and Date of Birth)
router.post('/parents/link-student', authenticateToken, requireRole(['parent']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { admission_no, dob } = req.body;
    if (!admission_no || !dob) {
      return res.status(400).json({ error: 'Child admission number and date of birth are required for verification' });
    }

    const context = await getMongoParentContext(req);
    if (!context) return res.status(404).json({ error: 'Parent user account not found' });

    const cleanAdm = String(admission_no).trim().toUpperCase();
    const cleanDob = String(dob).trim();
    const student = await StudentModel.findOne({ admission_no: cleanAdm }).lean();
    if (!student || student.dob !== cleanDob) {
      return res.status(404).json({ error: 'No student found matching both the provided admission number and date of birth. Please verify institutional records.' });
    }

    if (student.parent_user_id && student.parent_user_id !== context.parent.id) {
      return res.status(409).json({ error: 'This student is already linked to another parent account.' });
    }

    const updatedParent = await linkParentStudent(context.parent.id, String(student.id));
    if (!updatedParent) return res.status(404).json({ error: 'Parent account not found' });

    const linkedStudentIds = updatedParent.linked_students;
    await UserModel.findOneAndUpdate(
      { _id: context.mongoUser._id },
      { linked_id: String(student.id), linked_student_ids: linkedStudentIds },
      { runValidators: true }
    );
    await StudentModel.findOneAndUpdate(
      { id: String(student.id) },
      { parent_user_id: context.parent.id },
      { runValidators: true }
    );

    await AuditLogModel.create({
      user_id: context.parent.id,
      user_name: context.parent.name,
      user_role: 'parent',
      action: 'Linked Student to Parent',
      target_type: 'Student',
      target_id: String(student.id),
      details: `Admission No: ${student.admission_no}`,
    });

    const linkedStudents = await getMongoLinkedStudents(updatedParent);
    try {
      projectParentToLegacy(updatedParent, {
        id: context.parent.id,
        email: context.mongoUser.email,
        password_hash: context.mongoUser.password_hash,
        name: context.mongoUser.name,
        phone: context.mongoUser.phone,
        linked_id: String(student.id),
        linked_student_ids: linkedStudentIds,
        created_at: context.mongoUser.created_at,
      });
    } catch (projectionError) {
      console.warn('[Parent Legacy Projection] Link projection failed:', projectionError);
    }

    return res.json({
      message: `Successfully linked ${student.full_name} (${student.admission_no}) to parent account`,
      student: { ...student, parent_user_id: context.parent.id },
      linked_students: linkedStudents,
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Unable to link student to parent account' });
  }
});

function isStudentNameMatch(studentName: string, inputName: string): boolean {
  const s = String(studentName || '').toLowerCase().trim();
  const inp = String(inputName || '').toLowerCase().trim();
  if (!s || !inp) return false;
  if (s === inp || s.includes(inp) || inp.includes(s)) return true;
  const sWords = s.split(/\s+/).filter(w => w.length > 1);
  const inpWords = inp.split(/\s+/).filter(w => w.length > 1);
  return inpWords.length > 0 && inpWords.every(w => sWords.some(sw => sw.includes(w) || w.includes(sw)));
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
  return !!(sDigits && inpDigits && sDigits[0] === inpDigits[0]);
}

function isStudentRollMatch(studentRoll: string, inputRoll: string): boolean {
  const s = String(studentRoll || '').trim().toLowerCase();
  const inp = String(inputRoll || '').trim().toLowerCase();
  if (!s || !inp) return false;
  if (s === inp) return true;
  const sNum = parseInt(s.replace(/\D/g, ''), 10);
  const inpNum = parseInt(inp.replace(/\D/g, ''), 10);
  return !isNaN(sNum) && !isNaN(inpNum) && sNum === inpNum;
}

function isFatherNameMatch(studentFather: string, inputFather: string): boolean {
  const s = String(studentFather || '').toLowerCase().trim();
  const inp = String(inputFather || '').toLowerCase().trim();
  if (!s || !inp) return false;
  if (s === inp || s.includes(inp) || inp.includes(s)) return true;
  const sWords = s.split(/\s+/).filter(w => w.length > 1);
  const inpWords = inp.split(/\s+/).filter(w => w.length > 1);
  return inpWords.some(w => sWords.some(sw => sw.includes(w) || w.includes(sw)));
}

// Find Child for Parent Linking (MongoDB Student is authoritative).
router.post('/parents/find-child', authenticateToken, requireRole(['parent']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { father_name, student_name, class_name, roll_no } = req.body;
    if (!father_name || !student_name || !class_name || !roll_no) {
      return res.status(400).json({ error: 'Please fill all required verification fields: Father/Guardian Name, Child Name, Class, and Roll Number.' });
    }

    const context = await getMongoParentContext(req);
    if (!context) return res.status(404).json({ error: 'Parent account not found' });

    const cleanFather = String(father_name).toLowerCase().trim();
    const cleanStudent = String(student_name).toLowerCase().trim();
    const cleanClass = String(class_name).toLowerCase().trim();
    const cleanRoll = String(roll_no).toLowerCase().trim();
    const students = await listStudents();

    const matches = students.filter(s =>
      isStudentNameMatch(s.full_name, cleanStudent) &&
      isStudentClassMatch(s.class_name, cleanClass) &&
      isStudentRollMatch(s.roll_no, cleanRoll) &&
      (isFatherNameMatch(s.father_name, cleanFather) || isFatherNameMatch(s.father_name, context.parent.name))
    );

    const alreadyLinkedIds = new Set(context.parent.linked_students);
    students.forEach(s => {
      if (s.parent_user_id === context.parent.id) alreadyLinkedIds.add(s.id);
    });
    const unlinkedMatches = matches.filter(s => !alreadyLinkedIds.has(s.id));
    if (unlinkedMatches.length === 0) {
      return res.status(400).json({ error: 'This child is already linked to your guardian account.' });
    }

    return res.json({
      count: unlinkedMatches.length,
      matches: unlinkedMatches.map(s => ({ id: s.id, full_name: s.full_name, class_name: s.class_name, section: s.section, roll_no: s.roll_no })),
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Unable to find child' });
  }
});

// Confirm & Link Verified Child to Guardian Account.
router.post('/parents/confirm-link-child', authenticateToken, requireRole(['parent']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { student_id, father_name } = req.body;
    if (!student_id) return res.status(400).json({ error: 'Student ID is required for confirmation' });

    const context = await getMongoParentContext(req);
    if (!context) return res.status(404).json({ error: 'Parent account not found' });

    const student = await StudentModel.findOne({ id: String(student_id) }).lean();
    if (!student) return res.status(404).json({ error: 'Student record could not be found' });

    if (father_name) {
      const fatherMatches = isFatherNameMatch(student.father_name, father_name) || isFatherNameMatch(student.father_name, context.parent.name);
      if (!fatherMatches) return res.status(403).json({ error: 'Student could not be verified. Please check the information or contact school administration.' });
    }

    if (student.parent_user_id && student.parent_user_id !== context.parent.id) {
      return res.status(409).json({ error: 'This student is already linked to another parent account.' });
    }

    const updatedParent = await linkParentStudent(context.parent.id, String(student.id));
    if (!updatedParent) return res.status(404).json({ error: 'Parent account not found' });
    const linkedStudentIds = updatedParent.linked_students;
    const activeChildId = String(student.id);

    await UserModel.findOneAndUpdate(
      { _id: context.mongoUser._id },
      { linked_id: activeChildId, linked_student_ids: linkedStudentIds },
      { runValidators: true }
    );
    await StudentModel.findOneAndUpdate(
      { id: activeChildId },
      { parent_user_id: context.parent.id },
      { runValidators: true }
    );

    await AuditLogModel.create({
      user_id: context.parent.id,
      user_name: context.parent.name,
      user_role: 'parent',
      action: 'Linked Student to Guardian Account',
      target_type: 'Student',
      target_id: activeChildId,
      details: `Name: ${student.full_name}, Class: ${student.class_name}, Roll: ${student.roll_no}`,
    });

    const linkedStudents = await getMongoLinkedStudents(updatedParent);
    try {
      projectParentToLegacy(updatedParent, {
        id: context.parent.id,
        email: context.mongoUser.email,
        password_hash: context.mongoUser.password_hash,
        name: context.mongoUser.name,
        phone: context.mongoUser.phone,
        linked_id: activeChildId,
        linked_student_ids: linkedStudentIds,
        created_at: context.mongoUser.created_at,
      });
    } catch (projectionError) {
      console.warn('[Parent Legacy Projection] Confirm link projection failed:', projectionError);
    }

    return res.json({
      success: true,
      message: `Successfully linked ${student.full_name} to your parent account!`,
      student: { ...student, parent_user_id: context.parent.id },
      linked_students: linkedStudents,
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Unable to link child' });
  }
});

// Unlink Child from Guardian Account.
router.post('/parents/unlink-child', authenticateToken, requireRole(['parent']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { student_id } = req.body;
    if (!student_id) return res.status(400).json({ error: 'Student ID is required to unlink' });

    const context = await getMongoParentContext(req);
    if (!context) return res.status(404).json({ error: 'Parent account not found' });

    const student = await StudentModel.findOne({ id: String(student_id) }).lean();
    if (!student) return res.status(404).json({ error: 'Student record not found' });

    const isLinked = student.parent_user_id === context.parent.id || context.parent.linked_students.includes(String(student.id));
    if (!isLinked) return res.status(403).json({ error: 'Access denied: This child is not linked to your guardian account.' });

    const updatedParent = await unlinkParentStudent(context.parent.id, String(student.id));
    if (!updatedParent) return res.status(404).json({ error: 'Parent account not found' });
    const nextActiveChild = updatedParent.linked_students[0];

    await UserModel.findOneAndUpdate(
      { _id: context.mongoUser._id },
      { linked_id: nextActiveChild || '', linked_student_ids: updatedParent.linked_students },
      { runValidators: true }
    );
    if (student.parent_user_id === context.parent.id) {
      await StudentModel.findOneAndUpdate({ id: String(student.id) }, { $unset: { parent_user_id: '' } });
    }

    await AuditLogModel.create({
      user_id: context.parent.id,
      user_name: context.parent.name,
      user_role: 'parent',
      action: 'Unlinked Student from Guardian Account',
      target_type: 'Student',
      target_id: String(student.id),
      details: `Student: ${student.full_name}`,
    });

    const linkedStudents = await getMongoLinkedStudents(updatedParent);
    try {
      projectParentToLegacy(updatedParent, {
        id: context.parent.id,
        email: context.mongoUser.email,
        password_hash: context.mongoUser.password_hash,
        name: context.mongoUser.name,
        phone: context.mongoUser.phone,
        linked_id: nextActiveChild,
        linked_student_ids: updatedParent.linked_students,
        created_at: context.mongoUser.created_at,
      });
    } catch (projectionError) {
      console.warn('[Parent Legacy Projection] Unlink projection failed:', projectionError);
    }

    return res.json({
      success: true,
      message: `Successfully unlinked ${student.full_name} from your account.`,
      linked_students: linkedStudents,
      active_child_id: nextActiveChild,
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Unable to unlink child' });
  }
});

// Admin View Parent-Child Relationships.
router.get('/admin/parent-links', authenticateToken, requireRole(['super_admin', 'admin']), async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const parents = await listParents({ status: { $ne: 'inactive' } });
    const students = await listStudents();
    const parentRows = parents.map(p => {
      const ids = new Set(p.linked_students);
      students.forEach(s => { if (s.parent_user_id === p.id) ids.add(s.id); });
      return {
        id: p.id,
        name: p.name,
        email: p.email,
        phone: p.phone,
        linked_students: students.filter(s => ids.has(s.id)),
      };
    });
    return res.json({
      parents: parentRows,
      all_students: students.map(s => ({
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
    return res.status(500).json({ error: err?.message || 'Unable to load parent links' });
  }
});

// Admin Manually Link Student to Parent.
router.post('/admin/parent-links/link', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { parent_id, student_id } = req.body;
    if (!parent_id || !student_id) return res.status(400).json({ error: 'Both parent ID and student ID are required' });

    const parent = await findParentById(parent_id);
    if (!parent) return res.status(404).json({ error: 'Parent account not found' });
    const student = await StudentModel.findOne({ id: String(student_id) }).lean();
    if (!student) return res.status(404).json({ error: 'Student record not found' });
    if (student.parent_user_id && student.parent_user_id !== parent.id) {
      return res.status(409).json({ error: 'This student is already linked to another parent account.' });
    }

    const updatedParent = await linkParentStudent(parent.id, String(student.id));
    if (!updatedParent) return res.status(404).json({ error: 'Parent account not found' });
    const nextActive = updatedParent.linked_students[0];
    await UserModel.findOneAndUpdate(
      { id: parent.id, role: 'parent' },
      { linked_id: nextActive, linked_student_ids: updatedParent.linked_students },
      { runValidators: true }
    );
    await StudentModel.findOneAndUpdate({ id: String(student.id) }, { parent_user_id: parent.id }, { runValidators: true });

    await AuditLogModel.create({
      user_id: req.user!.id,
      user_name: req.user!.name,
      user_role: req.user!.role,
      action: 'Admin Linked Student to Parent',
      target_type: 'ParentLink',
      target_id: String(student.id),
      details: `Parent: ${parent.name}, Student: ${student.full_name}`,
    });

    try {
      const mongoUser = await UserModel.findOne({ id: parent.id, role: 'parent' }).lean();
      if (mongoUser?.id) await projectParentToLegacy(updatedParent, { ...mongoUser, id: mongoUser.id });
    } catch (projectionError) {
      console.warn('[Parent Legacy Projection] Admin link projection failed:', projectionError);
    }
    return res.json({ success: true, message: `Linked student ${student.full_name} to parent ${parent.name}` });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Unable to link student to parent' });
  }
});

// Admin Unlink Student from Parent.
router.post('/admin/parent-links/unlink', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { parent_id, student_id } = req.body;
    if (!parent_id || !student_id) return res.status(400).json({ error: 'Both parent ID and student ID are required' });

    const parent = await findParentById(parent_id);
    const student = await StudentModel.findOne({ id: String(student_id) }).lean();
    if (!parent) return res.status(404).json({ error: 'Parent account not found' });
    if (!student) return res.status(404).json({ error: 'Student record not found' });

    const updatedParent = await unlinkParentStudent(parent.id, String(student.id));
    if (!updatedParent) return res.status(404).json({ error: 'Parent account not found' });
    const nextActive = updatedParent.linked_students[0];
    await UserModel.findOneAndUpdate(
      { id: parent.id, role: 'parent' },
      { linked_id: nextActive || '', linked_student_ids: updatedParent.linked_students },
      { runValidators: true }
    );
    if (student.parent_user_id === parent.id) {
      await StudentModel.findOneAndUpdate({ id: String(student.id) }, { $unset: { parent_user_id: '' } });
    }

    await AuditLogModel.create({
      user_id: req.user!.id,
      user_name: req.user!.name,
      user_role: req.user!.role,
      action: 'Admin Unlinked Student from Parent',
      target_type: 'ParentLink',
      target_id: String(student.id),
      details: `Parent: ${parent.name}`,
    });

    try {
      const mongoUser = await UserModel.findOne({ id: parent.id, role: 'parent' }).lean();
      if (mongoUser?.id) await projectParentToLegacy(updatedParent, { ...mongoUser, id: mongoUser.id });
    } catch (projectionError) {
      console.warn('[Parent Legacy Projection] Admin unlink projection failed:', projectionError);
    }
    return res.json({ success: true, message: 'Relationship successfully removed' });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Unable to unlink student from parent' });
  }
});

// Admin/management parent directory.
router.get('/parents', authenticateToken, requireRole(['super_admin', 'admin']), async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const parents = await listParents({ status: { $ne: 'inactive' } });
    return res.json(parents.map(p => ({
      id: p.id,
      name: p.name,
      email: p.email,
      phone: p.phone,
      linked_id: p.linked_students[0],
      linked_student_ids: p.linked_students,
    })));
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to load parents' });
  }
});

// Get all linked students for current parent.
router.get('/parents/my-students', authenticateToken, requireRole(['parent']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const context = await getMongoParentContext(req);
    if (!context) return res.status(404).json({ error: 'User not found' });
    return res.json(await getMongoLinkedStudents(context.parent));
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Unable to load linked students' });
  }
});

router.get('/auth/me', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  if (req.user?.role === 'student') {
    const studentProfile = req.user.linked_id ? await findStudentById(req.user.linked_id) : null;
    if (!studentProfile) return res.status(404).json({ error: 'Student profile not linked to user account.' });
    return res.json({
      user: {
        id: req.user.id,
        email: req.user.email,
        name: req.user.name,
        role: req.user.role,
        phone: req.user.phone,
        linked_id: req.user.linked_id,
        linked_student_ids: req.user.linked_student_ids || [],
      },
      studentProfile,
      teacherProfile: null,
      linkedStudents: [],
    });
  }

  if (req.user?.role === 'parent') {
    const parentContext = await getMongoParentContext(req);
    if (!parentContext) return res.status(404).json({ error: 'Parent profile not found' });
    const linkedStudents = await getMongoLinkedStudents(parentContext.parent);
    return res.json({
      user: {
        id: parentContext.parent.id,
        email: parentContext.parent.email,
        name: parentContext.parent.name,
        role: 'parent',
        phone: parentContext.parent.phone,
        linked_id: parentContext.parent.linked_students[0],
        linked_student_ids: parentContext.parent.linked_students,
      },
      studentProfile: linkedStudents[0] || null,
      teacherProfile: null,
      linkedStudents,
    });
  }

  // Admin accounts are provisioned in MongoDB during secure startup bootstrap.
  // Do not look for these accounts in the legacy db.json projection.
  if (req.user?.role === 'super_admin' || req.user?.role === 'admin') {
    const mongoUser = mongoose.Types.ObjectId.isValid(req.user.id)
      ? await UserModel.findById(req.user.id).lean()
      : null;

    if (mongoUser) {
      const tokenMatchesAccount =
        String(mongoUser.email || '').toLowerCase() === req.user.email.toLowerCase() &&
        mongoUser.role === req.user.role;
      if (!tokenMatchesAccount || mongoUser.status !== 'active') {
        return res.status(401).json({ error: 'Your administrator session is no longer valid. Please sign in again.' });
      }

      return res.json({
        user: {
          id: String(mongoUser._id),
          email: String(mongoUser.email || '').toLowerCase(),
          name: String(mongoUser.name || ''),
          role: mongoUser.role,
          phone: mongoUser.phone || '',
          avatar: mongoUser.avatar || '',
          linked_id: mongoUser.linked_id || '',
          linked_student_ids: mongoUser.linked_student_ids || [],
        },
        studentProfile: null,
        teacherProfile: null,
        linkedStudents: [],
      });
    }
  }

  const data = db.getData();
  const user = data.users.find(u => u.id === req.user?.id);
  if (!user) return res.status(404).json({ error: 'User not found' });

  let studentProfile = null;
  let teacherProfile = null;
  if (user.role === 'teacher' && user.linked_id) {
    teacherProfile = data.teachers.find(t => t.id === user.linked_id) || null;
  }

  res.json({
    user: {
      id: user.id, email: user.email, name: user.name, role: user.role, phone: user.phone,
      avatar: user.avatar, linked_id: user.linked_id, linked_student_ids: user.linked_student_ids || [],
    },
    studentProfile, teacherProfile, linkedStudents: [],
  });
});

// ==========================================
// 2. DASHBOARD METRICS
// ==========================================

router.get('/dashboard/stats', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();

  const totalStudents = data.students.length;
  const totalTeachers = data.teachers.length;
  const totalParents = await ParentModel.countDocuments({ status: { $ne: 'inactive' } });
  const totalClasses = data.classes.length;
  const totalSections = (data.sections && data.sections.length > 0) ? data.sections.length : 4;
  const mongoAdmissions = await AdmissionModel.find().sort({ created_at: -1 }).lean();
  const pendingAdmissions = mongoAdmissions.filter(a => ['Submitted', 'Under Review', 'Documents Incomplete'].includes(a.status)).length;
  const approvedAdmissions = mongoAdmissions.filter(a => a.status === 'Approved').length;

  const today = new Date().toISOString().split('T')[0];
  const todayAttendance = data.attendance.filter(a => a.date === today);
  const totalMarkedToday = todayAttendance.length;
  const presentToday = todayAttendance.filter(a => a.status === 'Present').length;
  const absentStudentsToday = todayAttendance.filter(a => a.status === 'Absent').length;
  const attendanceRate = totalMarkedToday > 0 ? Math.round((presentToday / totalMarkedToday) * 100) : 100;

  const totalPendingFee = data.fees.reduce((acc, f) => acc + (f.pending_amount || 0), 0);
  const totalCollectedFee = data.fees.reduce((acc, f) => acc + (f.paid_amount || 0), 0);

  const upcomingEvents = data.events.filter(e => e.status === 'Upcoming').length;
  const totalAnnouncements = data.announcements.length;
  const activeAnnouncements = data.announcements.length;
  const unreadMessages = data.contact_messages.filter(m => !m.read).length;

  res.json({
    totalStudents,
    totalTeachers,
    totalParents,
    totalClasses,
    totalSections,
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
    recentAnnouncements: data.announcements.slice(0, 4),
    recentAdmissions: mongoAdmissions.slice(0, 5).map(serializeAdmission),
    recentFees: data.fees.slice(0, 5),
  });
});

// ==========================================
// 3. SETTINGS & CMS (PUBLIC & ADMIN)
// ==========================================

router.get('/settings', (req: Request, res: Response) => {
  const data = db.getData();
  res.json(data.settings);
});

router.put('/settings', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  data.settings = {
    ...data.settings,
    ...req.body,
  };
  db.save();
  res.json({ message: 'Settings and website content updated successfully', settings: data.settings });
});

// ==========================================
// 4. STUDENTS MANAGEMENT
// ==========================================

router.get('/students', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { search, class_name, section, status } = req.query;
    const filters: Record<string, any> = {};

    if (search) {
      const q = escapeRegex(String(search).trim());
      filters.$or = [
        { full_name: { $regex: q, $options: 'i' } },
        { admission_no: { $regex: q, $options: 'i' } },
        { father_name: { $regex: q, $options: 'i' } },
        { roll_no: { $regex: q, $options: 'i' } },
        { class_name: { $regex: q, $options: 'i' } },
        { section: { $regex: q, $options: 'i' } },
      ];
    }
    if (class_name) filters.class_name = String(class_name);
    if (section) filters.section = String(section);
    if (status) filters.academic_status = String(status);

    if (req.user?.role === 'student') {
      const ownId = req.user.linked_id;
      if (!ownId) return res.json([]);
      filters.id = ownId;
      return res.json(await listStudents(filters));
    }

    if (req.user?.role === 'parent') {
      const parentContext = await getMongoParentContext(req);
      if (!parentContext) return res.status(404).json({ error: 'Parent profile not found' });
      const parentStudentIds = new Set(parentContext.parent.linked_students);
      filters.id = { $in: Array.from(parentStudentIds) };
      const linkedByParent = await listStudents(filters);
      return res.json(linkedByParent.filter(s => s.parent_user_id === parentContext.parent.id || parentStudentIds.has(s.id)));
    }

    if (req.user?.role === 'teacher') {
      const data = db.getData(); // compatibility boundary: teacher assignments remain legacy.
      const dbUser = data.users.find(u => u.id === req.user?.id);
      const teacher = data.teachers.find(t =>
        t.id === req.user?.linked_id || t.id === dbUser?.linked_id ||
        (t.email && t.email.toLowerCase() === req.user?.email.toLowerCase())
      );
      const assignedClasses = teacher?.classes || [];
      if (class_name) {
        const isAssigned = assignedClasses.some(c => c.toLowerCase() === String(class_name).toLowerCase());
        if (!isAssigned) return res.status(403).json({ error: 'Access denied: You may only view students in your assigned classes.' });
      }
      const allStudents = await listStudents(filters);
      return res.json(allStudents.filter(s => assignedClasses.some(c =>
        c.toLowerCase() === s.class_name.toLowerCase() ||
        s.class_name.toLowerCase().includes(c.toLowerCase()) ||
        c.toLowerCase().includes(s.class_name.toLowerCase())
      )));
    }

    return res.json(await listStudents(filters));
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Unable to load students' });
  }
});

router.get('/students/:id', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const student = await findStudentById(req.params.id);
    if (!student) return res.status(404).json({ error: 'Student record not found' });

    const data = db.getData(); // compatibility boundary for non-student modules only.
    const dbUser = data.users.find(u => u.id === req.user?.id);

    if (req.user?.role === 'student') {
      const isStudentSelf = req.user.linked_id === student.id;
      if (!isStudentSelf) return res.status(403).json({ error: 'Access denied: You may only view your own student record.' });
    }

    if (req.user?.role === 'parent') {
      const parentContext = await getMongoParentContext(req);
      if (!parentContext) return res.status(404).json({ error: 'Parent profile not found' });
      const isLinked = student.parent_user_id === parentContext.parent.id || parentContext.parent.linked_students.includes(student.id);
      if (!isLinked) return res.status(403).json({ error: 'Access denied: You may only view records for your linked child.' });
    }

    if (req.user?.role === 'teacher') {
      const teacher = data.teachers.find(t => t.id === req.user?.linked_id || t.id === dbUser?.linked_id || (t.email && t.email.toLowerCase() === req.user?.email.toLowerCase()));
      const assignedClasses = teacher?.classes || [];
      const isClassAssigned = assignedClasses.some(c => c.toLowerCase() === student.class_name.toLowerCase() || student.class_name.toLowerCase().includes(c.toLowerCase()) || c.toLowerCase().includes(student.class_name.toLowerCase()));
      if (!isClassAssigned) return res.status(403).json({ error: 'Access denied: You may only view records for students in your assigned classes.' });
    }

    // These associated modules remain on db.json during this checkpoint.
    const attendance = data.attendance.filter(a => a.student_id === student.id);
    const totalAtt = attendance.length;
    const presentCount = attendance.filter(a => a.status === 'Present').length;
    const absentCount = attendance.filter(a => a.status === 'Absent').length;
    const lateCount = attendance.filter(a => a.status === 'Late').length;
    const leaveCount = attendance.filter(a => a.status === 'Leave').length;
    const attPercentage = totalAtt > 0 ? Math.round((presentCount / totalAtt) * 100) : 100;
    const attendanceSummary = { total: totalAtt, present: presentCount, absent: absentCount, late: lateCount, leave: leaveCount, percentage: attPercentage };
    const fees = req.user?.role === 'teacher' ? [] : data.fees.filter(f => f.student_id === student.id);
    const totalFeeAmt = fees.reduce((sum, f) => sum + (f.total_amount || 0), 0);
    const paidFeeAmt = fees.reduce((sum, f) => sum + (f.paid_amount || 0), 0);
    const pendingFeeAmt = fees.reduce((sum, f) => sum + (f.pending_amount || 0), 0);
    const feeSummary = req.user?.role === 'teacher' ? null : { total_amount: totalFeeAmt, paid_amount: paidFeeAmt, pending_amount: pendingFeeAmt, status: pendingFeeAmt === 0 ? 'Cleared' : 'Pending' };
    const results = data.results.filter(r => r.student_id === student.id && (req.user?.role === 'super_admin' || req.user?.role === 'admin' || req.user?.role === 'teacher' || r.published));
    const avgResultPercentage = results.length > 0 ? Math.round(results.reduce((sum, r) => sum + (r.percentage || 0), 0) / results.length) : 0;
    const resultsSummary = { total_exams: results.length, average_percentage: avgResultPercentage, latest_grade: results.length > 0 ? results[0].overall_grade : 'N/A' };
    const enrollmentHistory = (data.enrollments || []).filter(e => e.student_id === student.id);
    const guardian = { father_name: student.father_name, contact_no: student.contact_no, emergency_contact: student.emergency_contact, address: student.address };
    const timetable = data.timetable.filter(t => t.class_name === student.class_name);

    return res.json({ student, guardian, attendance, attendanceSummary, fees, feeSummary, results, resultsSummary, enrollmentHistory, timetable });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Unable to load student record' });
  }
});

router.post('/students', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { full_name, father_name, dob, gender, class_name, section, contact_no, address, emergency_contact, academic_status, roll_no, email, password } = req.body;
    if (!full_name || !father_name || !class_name) return res.status(400).json({ error: 'Full name, Father name and Class are required' });

    const randomNum = Math.floor(1000 + Math.random() * 9000);
    const admission_no = String(req.body.admission_no || `SSC-${new Date().getFullYear()}-${randomNum}`).trim();
    const studentId = `std_${Date.now()}`;
    const cleanEmail = email ? String(email).trim().toLowerCase() : '';

    if (cleanEmail) {
      if (!validateEmail(cleanEmail)) return res.status(400).json({ error: 'Please provide a valid email address' });
      const [mongoUser, legacyUser] = await Promise.all([
        UserModel.findOne({ email: cleanEmail }).lean(),
        Promise.resolve(db.getData().users.find(u => u.email.toLowerCase() === cleanEmail)),
      ]);
      if (mongoUser || legacyUser) return res.status(409).json({ error: 'A user account with this email address already exists' });
    }

    const studentCountBeforeCreate = await countStudents();
    const student = await createStudent({
      id: studentId,
      admission_no,
      full_name: String(full_name).trim(),
      father_name: String(father_name).trim(),
      dob: dob || '2010-01-01',
      gender: gender === 'Female' ? 'Female' : gender === 'Other' ? 'Other' : 'Male',
      class_name: String(class_name).trim(),
      section: section || 'A',
      contact_no: contact_no || '',
      address: address || '',
      emergency_contact: emergency_contact || '',
      admission_date: new Date().toISOString().split('T')[0],
      academic_status: academic_status || 'Active',
      roll_no: roll_no || String(studentCountBeforeCreate + 101),
    });

    if (cleanEmail) {
      if (!password || String(password).trim().length < 6) {
        await permanentlyDeleteStudent(student.id);
        return res.status(400).json({ error: 'A password of at least 6 characters is required when creating a student login.' });
      }
      try {
        const rawPass = String(password).trim();
        const mongoUser = await UserModel.create({
          email: cleanEmail,
          password_hash: await bcrypt.hash(rawPass, 12),
          name: student.full_name,
          role: 'student',
          phone: student.contact_no,
          linked_id: student.id,
          status: 'active',
        });
        await updateStudent(student.id, { user_id: String(mongoUser._id) });
      } catch (userError) {
        await permanentlyDeleteStudent(student.id);
        throw userError;
      }
    }

    try { projectStudentToLegacy(student); } catch (projectionError) {
      console.warn('[Student Legacy Projection] Create projection failed:', projectionError);
    }

    await AuditLogModel.create({
      user_id: req.user!.id,
      user_name: req.user!.name,
      user_role: req.user!.role,
      action: 'Created Student Record',
      target_type: 'Student',
      target_id: student.id,
      details: `Name: ${student.full_name} (${student.admission_no})`,
    });

    return res.status(201).json(student);
  } catch (err: any) {
    if (err?.code === 11000) return res.status(409).json({ error: 'A student with the same ID or admission number already exists' });
    return res.status(500).json({ error: err?.message || 'Unable to create student' });
  }
});

router.put('/students/:id', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const student = await updateStudent(req.params.id, req.body);
    if (!student) return res.status(404).json({ error: 'Student not found' });
    try { projectStudentToLegacy(student); } catch (projectionError) {
      console.warn('[Student Legacy Projection] Update projection failed:', projectionError);
    }
    await AuditLogModel.create({ user_id: req.user!.id, user_name: req.user!.name, user_role: req.user!.role, action: 'Updated Student Record', target_type: 'Student', target_id: student.id, details: `Name: ${student.full_name}` });
    return res.json(student);
  } catch (err: any) {
    if (err?.code === 11000) return res.status(409).json({ error: 'A student with the same admission number already exists' });
    return res.status(500).json({ error: err?.message || 'Unable to update student' });
  }
});

router.delete('/students/:id', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const student = await findStudentById(req.params.id);
    if (!student) return res.status(404).json({ error: 'Student not found' });
    const isPermanent = req.query.permanent === 'true';
    if (isPermanent) {
      const removed = await permanentlyDeleteStudent(req.params.id);
      try { removeStudentFromLegacyProjection(req.params.id); } catch (projectionError) {
        console.warn('[Student Legacy Projection] Delete projection failed:', projectionError);
      }
      await AuditLogModel.create({ user_id: req.user!.id, user_name: req.user!.name, user_role: req.user!.role, action: 'Permanently Deleted Student Record', target_type: 'Student', target_id: req.params.id, details: `Name: ${student.full_name}` });
      return res.json({ message: 'Student permanently deleted from database', student: removed });
    }
    const updated = await updateStudent(req.params.id, { academic_status: 'Inactive' });
    if (updated) {
      try { projectStudentToLegacy(updated); } catch (projectionError) {
        console.warn('[Student Legacy Projection] Deactivate projection failed:', projectionError);
      }
    }
    await AuditLogModel.create({ user_id: req.user!.id, user_name: req.user!.name, user_role: req.user!.role, action: 'Deactivated Student Record', target_type: 'Student', target_id: req.params.id, details: 'Status set to Inactive' });
    return res.json({ message: 'Student deactivated and archived safely', student: updated });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Unable to update student status' });
  }
});

// ==========================================
// 5. TEACHERS MANAGEMENT
// ==========================================

router.get('/teachers', (req: Request, res: Response) => {
  const data = db.getData();
  res.json(data.teachers);
});

router.get('/teachers/:id', authenticateToken, (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const dbUser = data.users.find(u => u.id === req.user?.id);
  const teacher = data.teachers.find(t => t.id === req.params.id);
  if (!teacher) {
    return res.status(404).json({ error: 'Teacher not found' });
  }

  // Object-level authorization: Teacher can only view their own full profile
  if (req.user?.role === 'teacher') {
    const isSelf = req.user.linked_id === teacher.id ||
      dbUser?.linked_id === teacher.id ||
      (teacher.email && teacher.email.toLowerCase() === req.user.email.toLowerCase());
    if (!isSelf) {
      return res.status(403).json({ error: 'Access denied: You may only view your own teacher profile.' });
    }
  } else if (req.user?.role === 'student' || req.user?.role === 'parent') {
    return res.status(403).json({ error: 'Access denied: Personnel staff profiles are restricted.' });
  }

  res.json(teacher);
});

router.post('/teachers', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const { name, qualification, subject, classes, contact_no, email, password, experience, bio, profile_photo } = req.body;

  if (!name || !qualification || !subject) {
    return res.status(400).json({ error: 'Name, qualification and subject are required' });
  }

  const cleanEmail = email ? String(email).trim().toLowerCase() : '';
  if (cleanEmail && !validateEmail(cleanEmail)) {
    return res.status(400).json({ error: 'Please provide a valid email address' });
  }

  if (cleanEmail && data.users.some(u => u.email.toLowerCase() === cleanEmail)) {
    return res.status(409).json({ error: 'A user account with this email address already exists' });
  }

  const newTeacherId = `tch_${Date.now()}`;
  const newTeacher: Teacher = {
    id: newTeacherId,
    name: name.trim(),
    qualification: qualification.trim(),
    subject: subject.trim(),
    classes: Array.isArray(classes) ? classes : [classes].filter(Boolean),
    contact_no: contact_no ? String(contact_no).trim() : '',
    email: cleanEmail,
    joining_date: req.body.joining_date || new Date().toISOString().split('T')[0],
    experience: experience || '3+ Years',
    status: req.body.status || 'Active',
    bio: bio || '',
    profile_photo: profile_photo || '',
  };

  data.teachers.unshift(newTeacher);

  // Create linked user login account for teacher if email provided
  let generatedPassword = '';
  if (cleanEmail) {
    const rawPass = password && String(password).trim().length >= 6
      ? String(password).trim()
      : `Teacher${Math.floor(1000 + Math.random() * 9000)}!`;
    generatedPassword = rawPass;
    const salt = bcrypt.genSaltSync(10);
    const password_hash = bcrypt.hashSync(rawPass, salt);

    const newUser: User = {
      id: `usr_${Date.now()}`,
      email: cleanEmail,
      password_hash,
      name: name.trim(),
      role: 'teacher',
      phone: contact_no ? String(contact_no).trim() : '',
      linked_id: newTeacherId,
      created_at: new Date().toISOString(),
    };
    data.users.push(newUser);

    // Persist directly to MongoDB Atlas Collections
    UserModel.create({
      email: cleanEmail,
      password_hash,
      name: name.trim(),
      role: 'teacher',
      phone: contact_no ? String(contact_no).trim() : '',
      linked_id: newTeacherId,
      status: 'active',
    }).catch(e => console.warn('[MongoDB Teacher User Notice]:', e.message));

    TeacherModel.create({
      user_id: newUser.id,
      name: name.trim(),
      profile_photo: profile_photo || '',
      qualification: qualification.trim(),
      subject: subject.trim(),
      classes: Array.isArray(classes) ? classes : [classes].filter(Boolean),
      contact_no: contact_no ? String(contact_no).trim() : '',
      email: cleanEmail,
      joining_date: newTeacher.joining_date || new Date().toISOString().split('T')[0],
      experience: experience || '3+ Years',
      status: req.body.status || 'Active',
      bio: bio || '',
    }).catch(e => console.warn('[MongoDB Teacher Doc Notice]:', e.message));
  }

  db.logAudit(req.user!, 'Created Teacher Profile', 'Teacher', newTeacherId, `Name: ${newTeacher.name} (${cleanEmail || 'No email'})`);
  db.save();

  res.status(201).json({
    teacher: newTeacher,
    account_created: !!cleanEmail,
    temporary_password: generatedPassword || undefined,
  });
});

router.put('/teachers/:id', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const idx = data.teachers.findIndex(t => t.id === req.params.id);
  if (idx === -1) {
    return res.status(404).json({ error: 'Teacher not found' });
  }

  data.teachers[idx] = {
    ...data.teachers[idx],
    ...req.body,
    id: req.params.id,
  };

  // Sync user record name if exists
  const user = data.users.find(u => u.linked_id === req.params.id);
  if (user && req.body.name) {
    user.name = req.body.name;
  }

  db.logAudit(req.user!, 'Updated Teacher Record', 'Teacher', req.params.id, `Name: ${data.teachers[idx].name}`);
  db.save();
  res.json(data.teachers[idx]);
});

router.delete('/teachers/:id', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const idx = data.teachers.findIndex(t => t.id === req.params.id);
  if (idx === -1) {
    return res.status(404).json({ error: 'Teacher not found' });
  }

  const isPermanent = req.query.permanent === 'true';
  const teacherName = data.teachers[idx].name;

  if (isPermanent) {
    const removed = data.teachers.splice(idx, 1)[0];
    const userIdx = data.users.findIndex(u => u.linked_id === req.params.id);
    if (userIdx !== -1) {
      data.users.splice(userIdx, 1);
    }
    db.logAudit(req.user!, 'Permanently Deleted Teacher', 'Teacher', req.params.id, `Name: ${teacherName}`);
    db.save();
    return res.json({ message: 'Teacher permanently deleted', teacher: removed });
  } else {
    data.teachers[idx].status = 'Resigned';
    db.logAudit(req.user!, 'Deactivated Teacher', 'Teacher', req.params.id, `Status set to Resigned`);
    db.save();
    return res.json({ message: 'Teacher status set to Resigned', teacher: data.teachers[idx] });
  }
});

// ==========================================
// 6. CLASSES & SUBJECTS
// ==========================================

router.get('/classes', (req: Request, res: Response) => {
  const data = db.getData();
  res.json(data.classes);
});

router.post('/classes', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const { name, grade_level, stream, monthly_tuition_fee, capacity, class_teacher } = req.body;

  if (!name) {
    return res.status(400).json({ error: 'Class name is required' });
  }

  // Prevent duplicate class names
  if (data.classes.some(c => c.name.trim().toLowerCase() === name.trim().toLowerCase())) {
    return res.status(409).json({ error: 'A class with this name already exists' });
  }

  const newClass: ClassItem = {
    id: `cls_${Date.now()}`,
    name: name.trim(),
    grade_level: grade_level || 'General',
    stream: stream || 'General',
    monthly_tuition_fee: Number(monthly_tuition_fee) || 2500,
    capacity: Number(capacity) || 40,
    class_teacher: class_teacher || 'To be assigned',
  };

  data.classes.push(newClass);
  db.logAudit(req.user!, 'Created Class', 'Class', newClass.id, `Name: ${newClass.name}`);
  db.save();
  res.status(201).json(newClass);
});

router.put('/classes/:id', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const idx = data.classes.findIndex(c => c.id === req.params.id);
  if (idx === -1) {
    return res.status(404).json({ error: 'Class not found' });
  }

  data.classes[idx] = { ...data.classes[idx], ...req.body, id: req.params.id };
  db.logAudit(req.user!, 'Updated Class', 'Class', req.params.id, `Name: ${data.classes[idx].name}`);
  db.save();
  res.json(data.classes[idx]);
});

router.delete('/classes/:id', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const idx = data.classes.findIndex(c => c.id === req.params.id);
  if (idx === -1) {
    return res.status(404).json({ error: 'Class not found' });
  }

  const removed = data.classes.splice(idx, 1)[0];
  db.logAudit(req.user!, 'Deleted Class', 'Class', req.params.id, `Name: ${removed.name}`);
  db.save();
  res.json({ message: 'Class removed successfully', item: removed });
});

// ==========================================
// 6b. SECTIONS MANAGEMENT
// ==========================================

router.get('/sections', (req: Request, res: Response) => {
  const data = db.getData();
  if (!data.sections) data.sections = [];
  const { class_name } = req.query;
  if (class_name) {
    return res.json(data.sections.filter(s => s.class_name.toLowerCase() === String(class_name).toLowerCase()));
  }
  res.json(data.sections);
});

router.post('/sections', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const { name, class_name, capacity, room, teacher_name } = req.body;

  if (!name || !class_name) {
    return res.status(400).json({ error: 'Section name and Class name are required' });
  }

  if (!data.sections) data.sections = [];

  // Prevent duplicate section in same class
  const duplicate = data.sections.some(
    s => s.class_name.trim().toLowerCase() === class_name.trim().toLowerCase() &&
         s.name.trim().toLowerCase() === name.trim().toLowerCase()
  );
  if (duplicate) {
    return res.status(409).json({ error: 'A section with this name already exists for this class' });
  }

  const newSection: SectionItem = {
    id: `sec_${Date.now()}`,
    name: name.trim(),
    class_name: class_name.trim(),
    capacity: Number(capacity) || 40,
    room: room || '',
    teacher_name: teacher_name || '',
  };

  data.sections.push(newSection);
  db.logAudit(req.user!, 'Created Section', 'Section', newSection.id, `${newSection.class_name} - Section ${newSection.name}`);
  db.save();
  res.status(201).json(newSection);
});

router.put('/sections/:id', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  if (!data.sections) data.sections = [];
  const idx = data.sections.findIndex(s => s.id === req.params.id);
  if (idx === -1) {
    return res.status(404).json({ error: 'Section not found' });
  }

  data.sections[idx] = { ...data.sections[idx], ...req.body, id: req.params.id };
  db.logAudit(req.user!, 'Updated Section', 'Section', req.params.id, `${data.sections[idx].class_name} - ${data.sections[idx].name}`);
  db.save();
  res.json(data.sections[idx]);
});

router.delete('/sections/:id', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  if (!data.sections) data.sections = [];
  const idx = data.sections.findIndex(s => s.id === req.params.id);
  if (idx === -1) {
    return res.status(404).json({ error: 'Section not found' });
  }

  const removed = data.sections.splice(idx, 1)[0];
  db.logAudit(req.user!, 'Deleted Section', 'Section', req.params.id, `${removed.class_name} - ${removed.name}`);
  db.save();
  res.json({ message: 'Section removed successfully', item: removed });
});

// ==========================================
// 6c. SUBJECTS MANAGEMENT
// ==========================================

router.get('/subjects', (req: Request, res: Response) => {
  const data = db.getData();
  const { class_name } = req.query;
  if (class_name) {
    return res.json(data.subjects.filter(s => s.class_name === class_name));
  }
  res.json(data.subjects);
});

router.post('/subjects', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const { class_name, name, code, teacher_name, weekly_periods } = req.body;

  if (!class_name || !name) {
    return res.status(400).json({ error: 'Class name and Subject name are required' });
  }

  // Prevent duplicate subject in same class
  const duplicate = data.subjects.some(
    s => s.class_name.trim().toLowerCase() === class_name.trim().toLowerCase() &&
         s.name.trim().toLowerCase() === name.trim().toLowerCase()
  );
  if (duplicate) {
    return res.status(409).json({ error: 'A subject with this name already exists in this class' });
  }

  const newSubject: SubjectItem = {
    id: `sb_${Date.now()}`,
    class_name: class_name.trim(),
    name: name.trim(),
    code: code ? code.trim() : name.trim().slice(0, 3).toUpperCase(),
    teacher_name: teacher_name || 'Staff Teacher',
    weekly_periods: Number(weekly_periods) || 6,
    status: 'Active',
  };

  data.subjects.push(newSubject);
  db.logAudit(req.user!, 'Created Subject', 'Subject', newSubject.id, `${newSubject.name} (${newSubject.class_name})`);
  db.save();
  res.status(201).json(newSubject);
});

router.put('/subjects/:id', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const idx = data.subjects.findIndex(s => s.id === req.params.id);
  if (idx === -1) {
    return res.status(404).json({ error: 'Subject not found' });
  }

  data.subjects[idx] = { ...data.subjects[idx], ...req.body, id: req.params.id };
  db.logAudit(req.user!, 'Updated Subject', 'Subject', req.params.id, `${data.subjects[idx].name} (${data.subjects[idx].class_name})`);
  db.save();
  res.json(data.subjects[idx]);
});

router.delete('/subjects/:id', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const idx = data.subjects.findIndex(s => s.id === req.params.id);
  if (idx === -1) {
    return res.status(404).json({ error: 'Subject not found' });
  }

  const removed = data.subjects.splice(idx, 1)[0];
  db.logAudit(req.user!, 'Deleted Subject', 'Subject', req.params.id, `${removed.name} (${removed.class_name})`);
  db.save();
  res.json({ message: 'Subject removed successfully', item: removed });
});

// ==========================================
// 6d. TEACHER ASSIGNMENTS MANAGEMENT
// ==========================================

router.get('/admin/teacher-assignments', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  if (!data.teacher_assignments) data.teacher_assignments = [];
  const { teacher_id, class_name, section, subject } = req.query;

  let result = [...data.teacher_assignments];
  if (teacher_id) result = result.filter(a => a.teacher_id === teacher_id);
  if (class_name) result = result.filter(a => a.class_name.toLowerCase() === String(class_name).toLowerCase());
  if (section) result = result.filter(a => a.section.toLowerCase() === String(section).toLowerCase());
  if (subject) result = result.filter(a => a.subject.toLowerCase() === String(subject).toLowerCase());

  res.json(result);
});

router.post('/admin/teacher-assignments', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const { teacher_id, class_name, section, subject, academic_session } = req.body;

  if (!teacher_id || !class_name || !section || !subject) {
    return res.status(400).json({ error: 'Teacher, class, section, and subject are required' });
  }

  const teacher = data.teachers.find(t => t.id === teacher_id);
  if (!teacher) {
    return res.status(404).json({ error: 'Teacher not found' });
  }

  if (!data.teacher_assignments) data.teacher_assignments = [];
  const session = academic_session || '2026-2027';

  // Prevent duplicate assignments
  const isDuplicate = data.teacher_assignments.some(
    a => a.teacher_id === teacher_id &&
         a.class_name.trim().toLowerCase() === class_name.trim().toLowerCase() &&
         a.section.trim().toLowerCase() === section.trim().toLowerCase() &&
         a.subject.trim().toLowerCase() === subject.trim().toLowerCase() &&
         a.academic_session === session
  );
  if (isDuplicate) {
    return res.status(409).json({ error: 'Duplicate assignment: This teacher is already assigned to this class, section, and subject in this session' });
  }

  const newAssignment: TeacherAssignmentItem = {
    id: `asg_${Date.now()}`,
    teacher_id,
    teacher_name: teacher.name,
    class_name: class_name.trim(),
    section: section.trim(),
    subject: subject.trim(),
    academic_session: session,
    assigned_date: new Date().toISOString().split('T')[0],
  };

  data.teacher_assignments.unshift(newAssignment);

  // Ensure class is present in teacher.classes array
  if (!teacher.classes) teacher.classes = [];
  if (!teacher.classes.some(c => c.toLowerCase() === class_name.trim().toLowerCase())) {
    teacher.classes.push(class_name.trim());
  }

  db.logAudit(req.user!, 'Created Teacher Assignment', 'TeacherAssignment', newAssignment.id, `${teacher.name} -> ${class_name} (${section}) ${subject}`);
  db.save();
  res.status(201).json(newAssignment);
});

router.delete('/admin/teacher-assignments/:id', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  if (!data.teacher_assignments) data.teacher_assignments = [];
  const idx = data.teacher_assignments.findIndex(a => a.id === req.params.id);
  if (idx === -1) {
    return res.status(404).json({ error: 'Teacher assignment not found' });
  }

  const removed = data.teacher_assignments.splice(idx, 1)[0];
  db.logAudit(req.user!, 'Deleted Teacher Assignment', 'TeacherAssignment', req.params.id, `${removed.teacher_name} -> ${removed.class_name}`);
  db.save();
  res.json({ message: 'Teacher assignment removed successfully', assignment: removed });
});

// ==========================================
// 6e. ENROLLMENT MANAGEMENT
// ==========================================

router.get('/admin/enrollments', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  if (!data.enrollments) data.enrollments = [];
  const { student_id, class_name, section, academic_year, status } = req.query;

  let result = [...data.enrollments];
  if (student_id) result = result.filter(e => e.student_id === student_id);
  if (class_name) result = result.filter(e => e.class_name.toLowerCase() === String(class_name).toLowerCase());
  if (section) result = result.filter(e => e.section.toLowerCase() === String(section).toLowerCase());
  if (academic_year) result = result.filter(e => e.academic_year === academic_year);
  if (status) result = result.filter(e => e.status.toLowerCase() === String(status).toLowerCase());

  res.json(result);
});

router.get('/admin/enrollments/history/:studentId', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  if (!data.enrollments) data.enrollments = [];
  const history = data.enrollments.filter(e => e.student_id === req.params.studentId);
  res.json(history);
});

router.post('/admin/enrollments', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const { student_id, class_name, section, academic_year, roll_no } = req.body;

  if (!student_id || !class_name) {
    return res.status(400).json({ error: 'Student ID and class name are required' });
  }

  const student = data.students.find(s => s.id === student_id);
  if (!student) {
    return res.status(404).json({ error: 'Student not found' });
  }

  const year = academic_year || '2026-2027';
  if (!data.enrollments) data.enrollments = [];

  // Check for existing active enrollment in same year
  const existingActive = data.enrollments.find(e => e.student_id === student_id && e.academic_year === year && e.status === 'Active');
  if (existingActive) {
    return res.status(409).json({ error: 'Student already has an active enrollment for this academic year. Use controlled transfer workflow to change class.' });
  }

  const newEnrollment: EnrollmentItem = {
    id: `enr_${Date.now()}`,
    student_id,
    student_name: student.full_name,
    class_name: class_name.trim(),
    section: section ? section.trim() : (student.section || 'A'),
    academic_year: year,
    roll_no: roll_no || student.roll_no || '',
    enrollment_date: new Date().toISOString().split('T')[0],
    status: 'Active',
  };

  data.enrollments.unshift(newEnrollment);
  student.class_name = newEnrollment.class_name;
  student.section = newEnrollment.section;

  db.logAudit(req.user!, 'Enrolled Student', 'Enrollment', newEnrollment.id, `${student.full_name} into ${newEnrollment.class_name} (${newEnrollment.section})`);
  db.save();
  res.status(201).json(newEnrollment);
});

router.post('/admin/enrollments/transfer', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const { student_id, new_class_name, new_section, reason, academic_year } = req.body;

  if (!student_id || !new_class_name) {
    return res.status(400).json({ error: 'Student ID and new class name are required' });
  }

  const student = data.students.find(s => s.id === student_id);
  if (!student) {
    return res.status(404).json({ error: 'Student not found' });
  }

  const prevClass = student.class_name;
  const prevSection = student.section;
  const year = academic_year || '2026-2027';
  if (!data.enrollments) data.enrollments = [];

  // Find previous active enrollment and mark Transferred
  const prevEnrollment = data.enrollments.find(e => e.student_id === student_id && e.status === 'Active');
  if (prevEnrollment) {
    prevEnrollment.status = 'Transferred';
  }

  const nextSection = new_section ? new_section.trim() : (prevSection || 'A');

  // Create new active enrollment
  const transferEnrollment: EnrollmentItem = {
    id: `enr_${Date.now()}`,
    student_id,
    student_name: student.full_name,
    class_name: new_class_name.trim(),
    section: nextSection,
    academic_year: year,
    roll_no: student.roll_no || '',
    enrollment_date: new Date().toISOString().split('T')[0],
    status: 'Active',
  };

  data.enrollments.unshift(transferEnrollment);

  // Update current student profile
  student.class_name = new_class_name.trim();
  student.section = nextSection;

  db.logAudit(
    req.user!,
    'Transferred Student Class',
    'Enrollment',
    transferEnrollment.id,
    `${student.full_name}: From ${prevClass} (${prevSection}) to ${new_class_name} (${nextSection}). Reason: ${reason || 'Administrative re-allocation'}`
  );
  db.save();

  res.json({
    message: 'Student class transition successfully executed without loss of historical records',
    previous_class: prevClass,
    previous_section: prevSection,
    new_class: student.class_name,
    new_section: student.section,
    enrollment: transferEnrollment,
  });
});

// ==========================================
// 7. ADMISSIONS SYSTEM
// ==========================================

const ADMISSION_TRANSITIONS: Record<string, string[]> = {
  Submitted: ['Under Review'],
  'Under Review': ['Documents Incomplete', 'Approved', 'Rejected'],
  'Documents Incomplete': ['Under Review'],
  Approved: ['Enrolled'],
  Rejected: [],
  Enrolled: [],
};

function serializeAdmission(app: any) {
  return {
    ...app,
    id: String(app._id || app.id || ''),
    _id: undefined,
    created_at: app.created_at instanceof Date ? app.created_at.toISOString() : app.created_at,
    updated_at: app.updated_at instanceof Date ? app.updated_at.toISOString() : app.updated_at,
  };
}

router.post('/admissions/apply', async (req: Request, res: Response) => {
  try {
    const {
      student_name, father_name, dob, gender, class_applying, previous_school,
      previous_class, previous_academic_session, previous_examination_result,
      student_contact, emergency_contact, parent_phone, parent_email,
      guardian_name, guardian_relation, guardian_phone, guardian_email,
      guardian_address, address, city_district, documents,
    } = req.body;

    if (!student_name || !father_name || !dob || !class_applying || !parent_phone || !emergency_contact || !guardian_name || !guardian_relation || !guardian_phone) {
      return res.status(400).json({ error: 'Student name, father name, date of birth, applying class, parent phone, emergency contact and complete guardian information are required.' });
    }

    if (parent_email && !validateEmail(String(parent_email))) {
      return res.status(400).json({ error: 'Please provide a valid parent email address.' });
    }
    if (guardian_email && !validateEmail(String(guardian_email))) {
      return res.status(400).json({ error: 'Please provide a valid guardian email address.' });
    }

    const year = new Date().getFullYear();
    let application_no = '';
    for (let i = 0; i < 10; i++) {
      const candidate = `ADM-${year}-${Math.floor(1000 + Math.random() * 9000)}`;
      if (!(await AdmissionModel.exists({ application_no: candidate }))) {
        application_no = candidate;
        break;
      }
    }
    if (!application_no) return res.status(503).json({ error: 'Could not generate a unique application reference. Please try again.' });

    const application = await AdmissionModel.create({
      application_no,
      student_name: String(student_name).trim(),
      father_name: String(father_name).trim(),
      dob: String(dob),
      gender: ['Male', 'Female', 'Other'].includes(gender) ? gender : 'Other',
      class_applying: String(class_applying).trim(),
      previous_school: String(previous_school || '').trim(),
      previous_class: String(previous_class || '').trim(),
      previous_academic_session: String(previous_academic_session || '').trim(),
      previous_examination_result: String(previous_examination_result || '').trim(),
      student_contact: String(student_contact || '').trim(),
      emergency_contact: String(emergency_contact).trim(),
      parent_phone: String(parent_phone).trim(),
      parent_email: String(parent_email || '').trim().toLowerCase(),
      guardian_name: String(guardian_name).trim(),
      guardian_relation: String(guardian_relation).trim(),
      guardian_phone: String(guardian_phone).trim(),
      guardian_email: String(guardian_email || '').trim().toLowerCase(),
      guardian_address: String(guardian_address || '').trim(),
      address: String(address || '').trim(),
      city_district: String(city_district || '').trim(),
      documents: Array.isArray(documents) ? documents : [],
      status: 'Submitted',
      remarks: 'Online application submitted. Awaiting review.',
    });

    await AdmissionHistoryModel.create({
      admission_id: String(application._id),
      to_status: 'Submitted',
      remarks: 'Online application submitted.',
      changed_by_id: 'public',
      changed_by_name: 'Online Admission',
      changed_by_role: 'public',
    });

    res.status(201).json({
      message: 'Application submitted successfully',
      application_no,
      application: serializeAdmission(application.toObject()),
    });
  } catch (err: any) {
    console.error('[Admissions] create failed:', err);
    res.status(500).json({ error: 'Unable to submit admission application. Please try again.' });
  }
});

router.get('/admissions/track/:applicationNo', async (req: Request, res: Response) => {
  try {
    const application = await AdmissionModel.findOne({ application_no: req.params.applicationNo.trim().toUpperCase() }).lean();
    if (!application) return res.status(404).json({ error: 'Application reference number not found' });

    // Public tracking deliberately exposes only non-sensitive progress information.
    res.json({
      id: String(application._id),
      application_no: application.application_no,
      student_name: application.student_name,
      class_applying: application.class_applying,
      created_at: application.created_at,
      updated_at: application.updated_at,
      status: application.status,
      document_status: application.documents?.length
        ? (application.documents.every((d: any) => d.verified) ? 'Verified' : 'Under Review')
        : 'Pending',
      remarks: application.remarks || '',
    });
  } catch (err: any) {
    res.status(500).json({ error: 'Unable to track application right now.' });
  }
});

router.get('/admissions', authenticateToken, requireRole(['super_admin', 'admin', 'teacher']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const filter: Record<string, any> = {};
    if (req.query.status) filter.status = req.query.status;
    if (req.query.class_applying) filter.class_applying = req.query.class_applying;
    const result = await AdmissionModel.find(filter).sort({ created_at: -1 }).lean();
    res.json(result.map(serializeAdmission));
  } catch (err: any) {
    res.status(500).json({ error: 'Unable to load admissions.' });
  }
});

router.put('/admissions/:id/status', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { status, remarks, createStudentRecord } = req.body;
    const allowedStatuses = ['Submitted', 'Under Review', 'Documents Incomplete', 'Approved', 'Rejected', 'Enrolled'];
    if (!allowedStatuses.includes(status)) return res.status(400).json({ error: 'Invalid admission status.' });

    const app = await AdmissionModel.findById(req.params.id);
    if (!app) return res.status(404).json({ error: 'Application not found' });

    const nextAllowed = ADMISSION_TRANSITIONS[app.status] || [];
    if (app.status !== status && !nextAllowed.includes(status)) {
      return res.status(409).json({ error: `Invalid status transition: ${app.status} → ${status}` });
    }

    const previousStatus = app.status;
    if (remarks !== undefined) app.remarks = String(remarks).trim();

    if (status === 'Enrolled') {
      if (app.status !== 'Approved') return res.status(409).json({ error: 'Only approved applications can be enrolled.' });

      let student: any = null;
      if (app.enrolled_student_id) {
        student = await StudentModel.findById(app.enrolled_student_id);
      }
      if (!student) {
        const admissionNo = `SSC-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;
        const rollNo = String((await StudentModel.countDocuments()) + 101);
        student = await StudentModel.create({
          admission_no: admissionNo,
          roll_no: rollNo,
          full_name: app.student_name,
          father_name: app.father_name,
          dob: app.dob,
          gender: app.gender,
          class_name: app.class_applying,
          section: 'A',
          contact_no: app.student_contact || app.parent_phone,
          address: app.address,
          emergency_contact: app.emergency_contact,
          previous_school: app.previous_school,
          previous_class: app.previous_class,
          previous_academic_session: app.previous_academic_session,
          previous_examination_result: app.previous_examination_result,
          city_district: app.city_district,
          admission_id: String(app._id),
          academic_status: 'Active',
        });

        const parentEmail = (app.guardian_email || app.parent_email || '').trim().toLowerCase();
        let parent = parentEmail ? await findParentByEmail(parentEmail) : null;
        if (!parent) {
          parent = await createParent({
            id: `usr_parent_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            name: app.guardian_name,
            phone: app.guardian_phone || app.parent_phone,
            email: parentEmail || `guardian-${String(app._id)}@invalid.local`,
            address: app.guardian_address || app.address,
            linked_students: [student.id],
          });
        } else if (!parent.linked_students.includes(student.id)) {
          parent = await linkParentStudent(parent.id, student.id);
          if (!parent) throw new Error('Unable to link enrolled student to parent.');
        }
        const parentMongo = await ParentModel.findOne({ id: parent.id }).select('_id').lean();
        if (!parentMongo) throw new Error('Unable to resolve the enrolled parent Mongo record.');
        student.parent_user_id = parent.id;
        student.parent_ids = [String(parentMongo._id)];
        await student.save();
        app.parent_id = String(parentMongo._id);
        app.enrolled_student_id = String(student._id);
      }
    }

    app.status = status;
    await app.save();
    await AdmissionHistoryModel.create({
      admission_id: String(app._id),
      from_status: previousStatus,
      to_status: status,
      remarks: app.remarks,
      changed_by_id: req.user?.id,
      changed_by_name: req.user?.name,
      changed_by_role: req.user?.role,
    });

    res.json({ message: 'Application status updated', application: serializeAdmission(app.toObject()) });
  } catch (err: any) {
    console.error('[Admissions] status update failed:', err);
    res.status(500).json({ error: err.message || 'Unable to update admission status.' });
  }
});

router.delete('/admissions/:id', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const app = await AdmissionModel.findById(req.params.id).lean();
    if (!app) return res.status(404).json({ error: 'Application not found' });
    if (app.status === 'Enrolled') return res.status(409).json({ error: 'Enrolled applications cannot be deleted.' });
    await AdmissionModel.deleteOne({ _id: req.params.id });
    await AdmissionHistoryModel.deleteMany({ admission_id: req.params.id });
    res.json({ message: 'Application deleted', application: serializeAdmission(app) });
  } catch (err: any) {
    res.status(500).json({ error: 'Unable to delete application.' });
  }
});

// ==========================================
// 8. ATTENDANCE SYSTEM
// ==========================================

router.get('/attendance', authenticateToken, (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const dbUser = data.users.find(u => u.id === req.user?.id);
  const { date, class_name, section, student_id } = req.query;

  // Student object-level isolation: only own attendance
  if (req.user?.role === 'student') {
    const ownId = req.user.linked_id || dbUser?.linked_id;
    if (student_id && student_id !== ownId) {
      return res.status(403).json({ error: 'Access denied: You may only view your own attendance.' });
    }
    const result = data.attendance.filter(a => a.student_id === ownId);
    return res.json(result);
  }

  // Parent object-level isolation: only linked children
  if (req.user?.role === 'parent') {
    const parentStudentIds = new Set<string>();
    if (req.user.linked_id) parentStudentIds.add(req.user.linked_id);
    if (req.user.linked_student_ids) req.user.linked_student_ids.forEach(id => parentStudentIds.add(id));
    if (dbUser?.linked_id) parentStudentIds.add(dbUser.linked_id);
    if (dbUser?.linked_student_ids) dbUser.linked_student_ids.forEach(id => parentStudentIds.add(id));
    data.students.forEach(s => {
      if (s.parent_user_id === req.user?.id || s.parent_user_id === dbUser?.id) parentStudentIds.add(s.id);
    });

    if (student_id && !parentStudentIds.has(String(student_id))) {
      return res.status(403).json({ error: 'Access denied: You may only view attendance for your linked child.' });
    }

    const result = data.attendance.filter(a => parentStudentIds.has(a.student_id));
    return res.json(result);
  }

  // Teacher object-level isolation: only assigned classes
  if (req.user?.role === 'teacher') {
    const teacher = data.teachers.find(t =>
      t.id === req.user?.linked_id ||
      t.id === dbUser?.linked_id ||
      (t.email && t.email.toLowerCase() === req.user?.email.toLowerCase())
    );
    const assignedClasses = teacher?.classes || [];

    if (class_name) {
      const isAssigned = assignedClasses.some(c => c.toLowerCase() === String(class_name).toLowerCase());
      if (!isAssigned) {
        return res.status(403).json({ error: 'Access denied: You may only view attendance for your assigned classes.' });
      }
    }

    if (student_id) {
      const st = data.students.find(s => s.id === student_id);
      if (!st || !assignedClasses.some(c => c.toLowerCase() === st.class_name.toLowerCase())) {
        return res.status(403).json({ error: 'Access denied: You may only view attendance for students in your assigned classes.' });
      }
    }

    let result = data.attendance.filter(a =>
      assignedClasses.some(c => c.toLowerCase() === a.class_name.toLowerCase())
    );
    if (date) result = result.filter(a => a.date === date);
    if (class_name) result = result.filter(a => a.class_name === class_name);
    if (section) result = result.filter(a => a.section === section);
    if (student_id) result = result.filter(a => a.student_id === student_id);
    return res.json(result);
  }

  let result = [...data.attendance];
  if (date) result = result.filter(a => a.date === date);
  if (class_name) result = result.filter(a => a.class_name.toLowerCase() === String(class_name).toLowerCase());
  if (section) result = result.filter(a => a.section.toLowerCase() === String(section).toLowerCase());
  if (student_id) result = result.filter(a => a.student_id === student_id);
  if (req.query.teacher || req.query.marked_by) {
    const t = String(req.query.teacher || req.query.marked_by).toLowerCase();
    result = result.filter(a => (a.marked_by || '').toLowerCase().includes(t));
  }
  if (req.query.status) {
    result = result.filter(a => a.status.toLowerCase() === String(req.query.status).toLowerCase());
  }

  res.json(result);
});

router.post('/attendance/batch', authenticateToken, requireRole(['super_admin', 'admin', 'teacher']), (req: AuthenticatedRequest, res: Response) => {
  const { date, records } = req.body;
  if (!date || !Array.isArray(records) || records.length === 0) {
    return res.status(400).json({ error: 'Date and records array are required' });
  }

  const data = db.getData();
  const dbUser = data.users.find(u => u.id === req.user?.id);
  const user = req.user;

  // Teacher object-level validation: can only mark attendance for assigned classes
  if (req.user?.role === 'teacher') {
    const teacher = data.teachers.find(t =>
      t.id === req.user?.linked_id ||
      t.id === dbUser?.linked_id ||
      (t.email && t.email.toLowerCase() === req.user?.email.toLowerCase())
    );
    const assignedClasses = teacher?.classes || [];
    for (const rec of records) {
      const isAssigned = assignedClasses.some(c =>
        c.toLowerCase() === rec.class_name?.toLowerCase()
      );
      if (!isAssigned) {
        return res.status(403).json({
          error: `Access denied: You are not assigned to class "${rec.class_name}".`,
        });
      }
    }
  }

  // Upsert attendance records for that day and student
  records.forEach((rec: { student_id: string; student_name: string; class_name: string; section: string; status: 'Present' | 'Absent' | 'Late' | 'Leave'; remarks?: string }) => {
    const existingIndex = data.attendance.findIndex(a => a.student_id === rec.student_id && a.date === date);

    if (existingIndex >= 0) {
      data.attendance[existingIndex] = {
        ...data.attendance[existingIndex],
        status: rec.status,
        remarks: rec.remarks || data.attendance[existingIndex].remarks,
        marked_by: user?.name || 'Staff',
      };
    } else {
      data.attendance.push({
        id: `att_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
        student_id: rec.student_id,
        student_name: rec.student_name,
        class_name: rec.class_name,
        section: rec.section,
        date,
        status: rec.status,
        remarks: rec.remarks,
        marked_by: user?.name || 'Staff',
      });
    }
  });

  db.logAudit(user!, 'Marked Class Attendance', 'Attendance', undefined, `Date: ${date}, Records: ${records.length}`);
  db.save();
  res.json({ message: `Saved attendance for ${records.length} students on ${date}` });
});

router.get('/attendance/student/:studentId', authenticateToken, (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const targetId = req.params.studentId;
  const dbUser = data.users.find(u => u.id === req.user?.id);
  const targetStudent = data.students.find(s => s.id === targetId);

  // Object-level authorization check: Student
  if (req.user?.role === 'student') {
    const isStudentSelf = req.user.linked_id === targetId || dbUser?.linked_id === targetId;
    if (!isStudentSelf) {
      return res.status(403).json({ error: 'Access denied: You may only view your own attendance.' });
    }
  }

  // Object-level authorization check: Parent
  if (req.user?.role === 'parent') {
    const parentPhone = (dbUser?.phone || req.user?.phone || '').replace(/\D/g, '');
    const stdPhone = (targetStudent?.contact_no || '').replace(/\D/g, '');
    const stdEmerg = (targetStudent?.emergency_contact || '').replace(/\D/g, '');
    const phoneMatches = parentPhone && parentPhone.length >= 7 && (parentPhone === stdPhone || parentPhone === stdEmerg);

    const isLinked = targetStudent && (
      targetStudent.parent_user_id === req.user.id ||
      req.user.linked_id === targetId ||
      (req.user.linked_student_ids && req.user.linked_student_ids.includes(targetId)) ||
      (dbUser && (
        dbUser.linked_id === targetId ||
        (dbUser.linked_student_ids && dbUser.linked_student_ids.includes(targetId)) ||
        targetStudent.parent_user_id === dbUser.id ||
        phoneMatches
      ))
    );
    if (!isLinked) {
      return res.status(403).json({ error: 'Access denied: You may only view attendance for your linked child.' });
    }
  }

  // Object-level authorization check: Teacher (assigned classes only)
  if (req.user?.role === 'teacher') {
    const teacher = data.teachers.find(t =>
      t.id === req.user?.linked_id ||
      t.id === dbUser?.linked_id ||
      (t.email && t.email.toLowerCase() === req.user?.email.toLowerCase())
    );
    const assignedClasses = teacher?.classes || [];
    const isClassAssigned = targetStudent && assignedClasses.some(c =>
      c.toLowerCase() === targetStudent.class_name.toLowerCase() ||
      targetStudent.class_name.toLowerCase().includes(c.toLowerCase()) ||
      c.toLowerCase().includes(targetStudent.class_name.toLowerCase())
    );
    if (!isClassAssigned) {
      return res.status(403).json({ error: 'Access denied: You may only view attendance for students in your assigned classes.' });
    }
  }

  const records = data.attendance.filter(a => a.student_id === targetId);

  const total = records.length;
  const present = records.filter(r => r.status === 'Present').length;
  const absent = records.filter(r => r.status === 'Absent').length;
  const late = records.filter(r => r.status === 'Late').length;
  const leave = records.filter(r => r.status === 'Leave').length;
  const percentage = total > 0 ? Math.round(((present + late * 0.8) / total) * 100) : 100;

  res.json({
    summary: { total, present, absent, late, leave, percentage },
    records: records.sort((a, b) => b.date.localeCompare(a.date)),
  });
});

// ==========================================
// 9. FEE MANAGEMENT
// ==========================================

router.get('/fees', authenticateToken, (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const dbUser = data.users.find(u => u.id === req.user?.id);
  const { student_id, class_name, status, month } = req.query;

  // Teachers do not have access to financial/fee records
  if (req.user?.role === 'teacher') {
    return res.status(403).json({ error: 'Access denied: Teachers do not have access to fee records.' });
  }

  // Object-level isolation: students only see their own fees
  if (req.user?.role === 'student') {
    const ownId = req.user.linked_id || dbUser?.linked_id;
    if (student_id && student_id !== ownId) {
      return res.status(403).json({ error: 'Access denied: You may only view your own fee records.' });
    }
    const result = data.fees.filter(f => f.student_id === ownId);
    return res.json(result);
  }

  // Object-level isolation: parents only see their linked children's fees
  if (req.user?.role === 'parent') {
    const parentStudentIds = new Set<string>();
    if (req.user.linked_id) parentStudentIds.add(req.user.linked_id);
    if (req.user.linked_student_ids) req.user.linked_student_ids.forEach(id => parentStudentIds.add(id));
    if (dbUser?.linked_id) parentStudentIds.add(dbUser.linked_id);
    if (dbUser?.linked_student_ids) dbUser.linked_student_ids.forEach(id => parentStudentIds.add(id));
    data.students.forEach(s => {
      if (s.parent_user_id === req.user?.id || s.parent_user_id === dbUser?.id) parentStudentIds.add(s.id);
    });

    if (student_id && !parentStudentIds.has(String(student_id))) {
      return res.status(403).json({ error: 'Access denied: You may only view fee records for your linked child.' });
    }

    const result = data.fees.filter(f => parentStudentIds.has(f.student_id));
    return res.json(result);
  }

  let result = [...data.fees];
  if (student_id) {
    result = result.filter(f => f.student_id === student_id);
  }
  if (class_name) {
    result = result.filter(f => f.class_name === class_name);
  }
  if (status) {
    result = result.filter(f => f.status === status);
  }
  if (month) {
    result = result.filter(f => f.fee_month === month);
  }

  res.json(result);
});

router.post('/fees', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const { student_id, fee_month, year, tuition_fee, admission_fee, other_charges, due_date } = req.body;

  if (!student_id || !fee_month) {
    return res.status(400).json({ error: 'Student ID and fee month are required' });
  }

  const data = db.getData();
  const student = data.students.find(s => s.id === student_id);
  if (!student) {
    return res.status(404).json({ error: 'Student not found' });
  }

  const tf = Number(tuition_fee) || 3000;
  const af = Number(admission_fee) || 0;
  const oc = Number(other_charges) || 0;
  const total = tf + af + oc;

  const newFee: FeeRecord = {
    id: `fee_${Date.now()}`,
    student_id,
    student_name: student.full_name,
    class_name: student.class_name,
    fee_month,
    year: Number(year) || new Date().getFullYear(),
    tuition_fee: tf,
    admission_fee: af,
    other_charges: oc,
    total_amount: total,
    paid_amount: 0,
    pending_amount: total,
    due_date: due_date || `${year || new Date().getFullYear()}-10-15`,
    status: 'Unpaid',
    payment_history: [],
  };

  data.fees.unshift(newFee);
  db.logAudit(req.user!, 'Issued Fee Voucher', 'Fee', newFee.id, `Student: ${student.full_name}, Month: ${fee_month}`);
  db.save();
  res.status(201).json(newFee);
});

router.put('/fees/:id/pay', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const { amount, method, notes } = req.body;
  const paymentAmount = Number(amount);

  if (!paymentAmount || paymentAmount <= 0) {
    return res.status(400).json({ error: 'Valid payment amount is required' });
  }

  const data = db.getData();
  const fee = data.fees.find(f => f.id === req.params.id);
  if (!fee) {
    return res.status(404).json({ error: 'Fee voucher not found' });
  }

  const receipt_no = `REC-${Math.floor(10000 + Math.random() * 90000)}`;
  fee.paid_amount += paymentAmount;
  fee.pending_amount = Math.max(0, fee.total_amount - fee.paid_amount);

  if (fee.pending_amount === 0) {
    fee.status = 'Paid';
  } else if (fee.paid_amount > 0) {
    fee.status = 'Partial';
  }

  fee.payment_history.push({
    receipt_no,
    date: new Date().toISOString().split('T')[0],
    amount: paymentAmount,
    method: method || 'Cash',
    notes: notes || 'Counter collection at Shawan College Office',
  });

  db.logAudit(req.user!, 'Recorded Fee Payment', 'Fee', fee.id, `Amount: PKR ${paymentAmount}, Receipt: ${receipt_no}`);
  db.save();
  res.json({ message: 'Payment recorded successfully', fee, receipt_no });
});

router.delete('/fees/:id', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const idx = data.fees.findIndex(f => f.id === req.params.id);
  if (idx === -1) {
    return res.status(404).json({ error: 'Fee record not found' });
  }

  const removed = data.fees.splice(idx, 1)[0];
  db.save();
  res.json({ message: 'Fee record removed', item: removed });
});

// ==========================================
// 10. TIMETABLE
// ==========================================

router.get('/timetable', (req: Request, res: Response) => {
  const data = db.getData();
  const { class_name, section, day } = req.query;

  let result = [...data.timetable];
  if (class_name) {
    result = result.filter(t => t.class_name === class_name);
  }
  if (section) {
    result = result.filter(t => t.section === section);
  }
  if (day) {
    result = result.filter(t => t.day === day);
  }

  res.json(result);
});

router.post('/timetable', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const { class_name, section, subject, teacher_name, day, start_time, end_time, room } = req.body;

  if (!class_name || !subject || !day || !start_time || !end_time) {
    return res.status(400).json({ error: 'Class, subject, day, start time and end time are required' });
  }

  const data = db.getData();
  const newEntry: TimetableEntry = {
    id: `tt_${Date.now()}`,
    class_name,
    section: section || 'A',
    subject,
    teacher_name: teacher_name || 'Assigned Faculty',
    day,
    start_time,
    end_time,
    room: room || 'Main Hall',
  };

  data.timetable.push(newEntry);
  db.save();
  res.status(201).json(newEntry);
});

router.put('/timetable/:id', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const idx = data.timetable.findIndex(t => t.id === req.params.id);
  if (idx === -1) {
    return res.status(404).json({ error: 'Timetable entry not found' });
  }

  const existing = data.timetable[idx];
  const updated: TimetableEntry = {
    ...existing,
    class_name: req.body.class_name || existing.class_name,
    section: req.body.section !== undefined ? req.body.section : existing.section,
    subject: req.body.subject || existing.subject,
    teacher_name: req.body.teacher_name || existing.teacher_name,
    day: req.body.day || existing.day,
    start_time: req.body.start_time || existing.start_time,
    end_time: req.body.end_time || existing.end_time,
    room: req.body.room || existing.room,
  };

  data.timetable[idx] = updated;
  db.save();
  res.json(updated);
});

router.delete('/timetable/:id', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const idx = data.timetable.findIndex(t => t.id === req.params.id);
  if (idx === -1) {
    return res.status(404).json({ error: 'Timetable entry not found' });
  }

  const removed = data.timetable.splice(idx, 1)[0];
  db.save();
  res.json({ message: 'Timetable entry deleted', item: removed });
});

// ==========================================
// 11. EXAMS & RESULTS
// ==========================================

router.get('/exams', (req: Request, res: Response) => {
  const data = db.getData();
  res.json(data.exams);
});

router.post('/exams', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const { title, term, academic_year, start_date, end_date, classes } = req.body;

  if (!title || !term) {
    return res.status(400).json({ error: 'Title and term are required' });
  }

  const data = db.getData();
  const newExam: Exam = {
    id: `ex_${Date.now()}`,
    title,
    term,
    academic_year: academic_year || '2026-2027',
    start_date: start_date || new Date().toISOString().split('T')[0],
    end_date: end_date || '',
    classes: Array.isArray(classes) ? classes : ['All Classes'],
  };

  data.exams.push(newExam);
  db.save();
  res.status(201).json(newExam);
});

router.put('/exams/:id', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const idx = data.exams.findIndex(e => e.id === req.params.id);
  if (idx === -1) {
    return res.status(404).json({ error: 'Exam not found' });
  }

  const existing = data.exams[idx];
  const updated: Exam = {
    ...existing,
    title: req.body.title || existing.title,
    term: req.body.term || existing.term,
    academic_year: req.body.academic_year || existing.academic_year,
    start_date: req.body.start_date || existing.start_date,
    end_date: req.body.end_date !== undefined ? req.body.end_date : existing.end_date,
    classes: Array.isArray(req.body.classes) ? req.body.classes : existing.classes,
  };

  data.exams[idx] = updated;
  db.save();
  res.json(updated);
});

router.delete('/exams/:id', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const idx = data.exams.findIndex(e => e.id === req.params.id);
  if (idx === -1) {
    return res.status(404).json({ error: 'Exam not found' });
  }

  const removed = data.exams.splice(idx, 1)[0];
  db.save();
  res.json({ message: 'Exam deleted', item: removed });
});

router.get('/results', authenticateToken, (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const dbUser = data.users.find(u => u.id === req.user?.id);
  const { exam_id, student_id, class_name } = req.query;

  // Object-level isolation: students only see their own published results
  if (req.user?.role === 'student') {
    const ownId = req.user.linked_id || dbUser?.linked_id;
    if (student_id && student_id !== ownId) {
      return res.status(403).json({ error: 'Access denied: You may only view your own results.' });
    }
    const result = data.results.filter(r => r.student_id === ownId && r.published !== false);
    return res.json(result);
  }

  // Object-level isolation: parents only see their linked children's published results
  if (req.user?.role === 'parent') {
    const parentStudentIds = new Set<string>();
    if (req.user.linked_id) parentStudentIds.add(req.user.linked_id);
    if (req.user.linked_student_ids) req.user.linked_student_ids.forEach(id => parentStudentIds.add(id));
    if (dbUser?.linked_id) parentStudentIds.add(dbUser.linked_id);
    if (dbUser?.linked_student_ids) dbUser.linked_student_ids.forEach(id => parentStudentIds.add(id));
    data.students.forEach(s => {
      if (s.parent_user_id === req.user?.id || s.parent_user_id === dbUser?.id) parentStudentIds.add(s.id);
    });

    if (student_id && !parentStudentIds.has(String(student_id))) {
      return res.status(403).json({ error: 'Access denied: You may only view results for your linked child.' });
    }

    const result = data.results.filter(r => parentStudentIds.has(r.student_id) && r.published !== false);
    return res.json(result);
  }

  // Object-level isolation: teachers only see results for their assigned classes
  if (req.user?.role === 'teacher') {
    const teacher = data.teachers.find(t =>
      t.id === req.user?.linked_id ||
      t.id === dbUser?.linked_id ||
      (t.email && t.email.toLowerCase() === req.user?.email.toLowerCase())
    );
    const assignedClasses = teacher?.classes || [];

    if (class_name) {
      const isAssigned = assignedClasses.some(c => c.toLowerCase() === String(class_name).toLowerCase());
      if (!isAssigned) {
        return res.status(403).json({ error: 'Access denied: You may only view results for your assigned classes.' });
      }
    }

    if (student_id) {
      const targetStudent = data.students.find(s => s.id === student_id);
      if (!targetStudent || !assignedClasses.some(c => c.toLowerCase() === targetStudent.class_name.toLowerCase())) {
        return res.status(403).json({ error: 'Access denied: You may only view results for students in your assigned classes.' });
      }
    }

    let result = data.results.filter(r =>
      assignedClasses.some(c => c.toLowerCase() === r.class_name.toLowerCase())
    );
    if (exam_id) result = result.filter(r => r.exam_id === exam_id);
    if (student_id) result = result.filter(r => r.student_id === student_id);
    if (class_name) result = result.filter(r => r.class_name === class_name);
    return res.json(result);
  }

  let result = [...data.results];
  if (exam_id) {
    result = result.filter(r => r.exam_id === exam_id);
  }
  if (student_id) {
    result = result.filter(r => r.student_id === student_id);
  }
  if (class_name) {
    result = result.filter(r => r.class_name === class_name);
  }

  res.json(result);
});

router.post('/results', authenticateToken, requireRole(['super_admin', 'admin', 'teacher']), (req: AuthenticatedRequest, res: Response) => {
  const { exam_id, exam_title, student_id, subjects, remarks, published } = req.body;

  if (!exam_id || !student_id || !Array.isArray(subjects) || subjects.length === 0) {
    return res.status(400).json({ error: 'Exam ID, Student ID, and non-empty subjects array are required' });
  }

  const data = db.getData();
  const dbUser = data.users.find(u => u.id === req.user?.id);
  const student = data.students.find(s => s.id === student_id);
  if (!student) {
    return res.status(404).json({ error: 'Student not found' });
  }

  // Teacher object-level validation: can only record results for students in assigned classes
  if (req.user?.role === 'teacher') {
    const teacher = data.teachers.find(t =>
      t.id === req.user?.linked_id ||
      t.id === dbUser?.linked_id ||
      (t.email && t.email.toLowerCase() === req.user?.email.toLowerCase())
    );
    const assignedClasses = teacher?.classes || [];
    const isAssigned = assignedClasses.some(c =>
      c.toLowerCase() === student.class_name.toLowerCase()
    );
    if (!isAssigned) {
      return res.status(403).json({
        error: `Access denied: You are not assigned to class "${student.class_name}".`,
      });
    }
  }

  // Server-side mark validation
  for (const s of subjects) {
    const tm = Number(s.total_marks);
    const rawOm = s.obtained_marks !== undefined ? s.obtained_marks : s.marks_obtained;
    const om = Number(rawOm);
    s.subject_name = s.subject_name || s.subject || 'Subject';
    s.total_marks = tm;
    s.obtained_marks = om;
    if (isNaN(tm) || tm <= 0) {
      return res.status(400).json({ error: `Invalid total marks for subject ${s.subject_name}` });
    }
    if (isNaN(om) || om < 0 || om > tm) {
      return res.status(400).json({ error: `Obtained marks (${om}) cannot exceed total marks (${tm}) for subject ${s.subject_name}` });
    }
    const subjPct = (om / tm) * 100;
    if (subjPct >= 80) s.grade = 'A1';
    else if (subjPct >= 70) s.grade = 'A';
    else if (subjPct >= 60) s.grade = 'B';
    else if (subjPct >= 50) s.grade = 'C';
    else if (subjPct >= 40) s.grade = 'D';
    else s.grade = 'F';
  }

  const total_marks = subjects.reduce((sum, s) => sum + (Number(s.total_marks) || 0), 0);
  const obtained_marks = subjects.reduce((sum, s) => sum + (Number(s.obtained_marks) || 0), 0);
  const percentage = total_marks > 0 ? parseFloat(((obtained_marks / total_marks) * 100).toFixed(1)) : 0;

  let overall_grade = 'F';
  if (percentage >= 80) overall_grade = 'A1 (Distinction)';
  else if (percentage >= 70) overall_grade = 'A (Excellent)';
  else if (percentage >= 60) overall_grade = 'B (Good)';
  else if (percentage >= 50) overall_grade = 'C (Satisfactory)';
  else if (percentage >= 40) overall_grade = 'D (Pass)';

  const existingIdx = data.results.findIndex(r => r.exam_id === exam_id && r.student_id === student_id);

  const resultRecord: ResultRecord = {
    id: existingIdx >= 0 ? data.results[existingIdx].id : `res_${Date.now()}`,
    exam_id,
    exam_title: exam_title || 'Annual Assessment',
    student_id,
    student_name: student.full_name,
    class_name: student.class_name,
    section: student.section,
    subjects,
    total_marks,
    obtained_marks,
    percentage,
    overall_grade,
    remarks: remarks || 'Good progress. Continue dedicated studies.',
    published: published !== undefined ? published : true,
  };

  if (existingIdx >= 0) {
    data.results[existingIdx] = resultRecord;
  } else {
    data.results.unshift(resultRecord);
  }

  db.logAudit(req.user!, 'Recorded Exam Result', 'Result', resultRecord.id, `Student: ${student.full_name}, Grade: ${overall_grade}`);
  db.save();
  res.status(201).json(resultRecord);
});

router.delete('/results/:id', authenticateToken, requireRole(['super_admin', 'admin', 'teacher']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const idx = data.results.findIndex(r => r.id === req.params.id);
  if (idx === -1) {
    return res.status(404).json({ error: 'Result not found' });
  }

  const removed = data.results.splice(idx, 1)[0];
  db.logAudit(req.user!, 'Deleted Exam Result', 'Result', removed.id, `Student: ${removed.student_name}, Exam: ${removed.exam_title}`);
  db.save();
  res.json({ message: 'Result record deleted', item: removed });
});

router.patch('/results/:id/publish', authenticateToken, requireRole(['super_admin', 'admin', 'teacher']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const result = data.results.find(r => r.id === req.params.id);
  if (!result) {
    return res.status(404).json({ error: 'Result not found' });
  }

  result.published = req.body.published !== undefined ? Boolean(req.body.published) : !result.published;
  db.save();
  res.json(result);
});

// ==========================================
// 12. ANNOUNCEMENTS & EVENTS
// ==========================================

router.get('/announcements', (req: Request, res: Response) => {
  const data = db.getData();
  const { category, audience } = req.query;

  let result = [...data.announcements];
  if (category) {
    result = result.filter(a => a.category === category);
  }
  if (audience) {
    result = result.filter(a => a.audience === 'All' || a.audience === audience);
  }

  res.json(result);
});

router.post('/announcements', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const { title, content, category, audience, priority } = req.body;

  if (!title || !content) {
    return res.status(400).json({ error: 'Title and content are required' });
  }

  const data = db.getData();
  const newAnn: Announcement = {
    id: `ann_${Date.now()}`,
    title,
    content,
    category: category || 'General',
    audience: audience || 'All',
    date: new Date().toISOString().split('T')[0],
    priority: priority || 'Normal',
    author: req.user?.name || 'Administration',
  };

  data.announcements.unshift(newAnn);
  db.save();
  res.status(201).json(newAnn);
});

router.delete('/announcements/:id', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const idx = data.announcements.findIndex(a => a.id === req.params.id);
  if (idx === -1) {
    return res.status(404).json({ error: 'Announcement not found' });
  }

  const removed = data.announcements.splice(idx, 1)[0];
  db.save();
  res.json({ message: 'Announcement deleted', item: removed });
});

router.get('/events', (req: Request, res: Response) => {
  const data = db.getData();
  res.json(data.events);
});

router.post('/events', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const { title, description, date, time, location, cover_image, status } = req.body;

  if (!title || !date) {
    return res.status(400).json({ error: 'Title and date are required' });
  }

  const data = db.getData();
  const newEvent: SchoolEvent = {
    id: `ev_${Date.now()}`,
    title,
    description: description || '',
    date,
    time: time || '09:00 AM',
    location: location || 'Campus Grounds, Paharpur',
    cover_image: cover_image || '/src/assets/images/hero_school_campus_1790606578302.jpg',
    status: status || 'Upcoming',
  };

  data.events.push(newEvent);
  db.save();
  res.status(201).json(newEvent);
});

router.delete('/events/:id', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const idx = data.events.findIndex(e => e.id === req.params.id);
  if (idx === -1) {
    return res.status(404).json({ error: 'Event not found' });
  }

  const removed = data.events.splice(idx, 1)[0];
  db.save();
  res.json({ message: 'Event deleted', item: removed });
});

router.put('/events/:id', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const idx = data.events.findIndex(e => e.id === req.params.id);
  if (idx === -1) {
    return res.status(404).json({ error: 'Event not found' });
  }

  const existing = data.events[idx];
  const updated: SchoolEvent = {
    ...existing,
    title: req.body.title || existing.title,
    description: req.body.description !== undefined ? req.body.description : existing.description,
    date: req.body.date || existing.date,
    time: req.body.time || existing.time,
    location: req.body.location || existing.location,
    cover_image: req.body.cover_image || existing.cover_image,
    status: req.body.status || existing.status,
  };

  data.events[idx] = updated;
  db.save();
  res.json(updated);
});

// ==========================================
// 13. GALLERY
// ==========================================

router.get('/gallery', (req: Request, res: Response) => {
  const data = db.getData();
  const { category } = req.query;

  if (category && category !== 'All') {
    return res.json(data.gallery.filter(g => g.category === category));
  }
  res.json(data.gallery);
});

router.post('/gallery', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const { title, caption, category, image_url } = req.body;

  if (!title || !image_url) {
    return res.status(400).json({ error: 'Title and image URL are required' });
  }

  const data = db.getData();
  const newImage: GalleryItem = {
    id: `gal_${Date.now()}`,
    title,
    caption: caption || '',
    category: category || 'Campus',
    image_url,
    date: new Date().toISOString().split('T')[0],
  };

  data.gallery.unshift(newImage);
  db.save();
  res.status(201).json(newImage);
});

router.put('/gallery/:id', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const idx = data.gallery.findIndex(g => g.id === req.params.id);
  if (idx === -1) {
    return res.status(404).json({ error: 'Gallery item not found' });
  }

  const existing = data.gallery[idx];
  const updated: GalleryItem = {
    ...existing,
    title: req.body.title || existing.title,
    caption: req.body.caption !== undefined ? req.body.caption : existing.caption,
    category: req.body.category || existing.category,
    image_url: req.body.image_url || existing.image_url,
    date: req.body.date || existing.date,
  };

  data.gallery[idx] = updated;
  db.save();
  res.json(updated);
});

router.delete('/gallery/:id', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const idx = data.gallery.findIndex(g => g.id === req.params.id);
  if (idx === -1) {
    return res.status(404).json({ error: 'Image not found' });
  }

  const removed = data.gallery.splice(idx, 1)[0];
  db.save();
  res.json({ message: 'Gallery item deleted', item: removed });
});

// ==========================================
// 14. CONTACT MESSAGES
// ==========================================

router.post('/contact', contactRateLimiter, (req: Request, res: Response) => {
  const { name, email, phone, subject, message } = req.body;

  if (!name || !message) {
    return res.status(400).json({ error: 'Name and message are required' });
  }

  const data = db.getData();
  const msg: ContactMessage = {
    id: `msg_${Date.now()}`,
    name: String(name).trim(),
    email: email ? String(email).trim().toLowerCase() : '',
    phone: phone ? String(phone).trim() : '',
    subject: subject ? String(subject).trim() : 'General Inquiry',
    message: String(message).trim(),
    created_at: new Date().toISOString(),
    read: false,
  };

  data.contact_messages.unshift(msg);
  db.save();
  res.status(201).json({ message: 'Message sent successfully to school administration.', inquiry: msg });
});

router.get('/contact', authenticateToken, requireRole(['super_admin', 'admin', 'teacher']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  res.json(data.contact_messages);
});

router.put('/contact/:id/read', authenticateToken, requireRole(['super_admin', 'admin', 'teacher']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const msg = data.contact_messages.find(m => m.id === req.params.id);
  if (!msg) {
    return res.status(404).json({ error: 'Message not found' });
  }

  msg.read = true;
  db.save();
  res.json(msg);
});

// ==========================================
// 14b. NOTIFICATIONS SYSTEM (MONGODB PERSISTED)
// ==========================================

router.get('/notifications', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const data = db.getData();
    const dbUser = data.users.find(u => u.id === req.user?.id);
    const userId = req.user!.id;
    const userRole = req.user!.role;
    const userPhone = (req.user!.phone || dbUser?.phone || '').trim();
    const linkedId = req.user!.linked_id || dbUser?.linked_id;
    const linkedStudentIds = req.user!.linked_student_ids || dbUser?.linked_student_ids || [];

    const allowedUserIds = [userId, linkedId, userPhone, ...linkedStudentIds].filter(Boolean);

    const notifs = await NotificationModel.find({
      $or: [
        { user_id: { $in: allowedUserIds } },
        { role: userRole },
        { role: 'all' },
      ],
    })
      .sort({ created_at: -1 })
      .limit(50)
      .lean();

    const formattedNotifs = notifs.map((n: any) => ({
      ...n,
      id: (n._id ? n._id.toString() : n.id || '').toString(),
    }));

    res.json(formattedNotifs);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/notifications/unread-count', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const data = db.getData();
    const dbUser = data.users.find(u => u.id === req.user?.id);
    const userId = req.user!.id;
    const userRole = req.user!.role;
    const userPhone = (req.user!.phone || dbUser?.phone || '').trim();
    const linkedId = req.user!.linked_id || dbUser?.linked_id;
    const linkedStudentIds = req.user!.linked_student_ids || dbUser?.linked_student_ids || [];

    const allowedUserIds = [userId, linkedId, userPhone, ...linkedStudentIds].filter(Boolean);

    const count = await NotificationModel.countDocuments({
      read: false,
      $or: [
        { user_id: { $in: allowedUserIds } },
        { role: userRole },
        { role: 'all' },
      ],
    });

    res.json({ unreadCount: count });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/notifications/:id/read', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const notif = await NotificationModel.findById(req.params.id);
    if (!notif) {
      return res.status(404).json({ error: 'Notification not found' });
    }
    notif.read = true;
    await notif.save();
    res.json(notif);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/notifications/mark-all-read', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const data = db.getData();
    const dbUser = data.users.find(u => u.id === req.user?.id);
    const userId = req.user!.id;
    const userRole = req.user!.role;
    const userPhone = (req.user!.phone || dbUser?.phone || '').trim();
    const linkedId = req.user!.linked_id || dbUser?.linked_id;
    const linkedStudentIds = req.user!.linked_student_ids || dbUser?.linked_student_ids || [];

    const allowedUserIds = [userId, linkedId, userPhone, ...linkedStudentIds].filter(Boolean);

    await NotificationModel.updateMany(
      {
        read: false,
        $or: [
          { user_id: { $in: allowedUserIds } },
          { role: userRole },
          { role: 'all' },
        ],
      },
      { $set: { read: true } }
    );

    res.json({ message: 'All notifications marked as read' });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 15. USER MANAGEMENT (ADMIN)
// ==========================================

router.get('/users', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const sanitized = data.users.map(({ password_hash, ...u }) => u);
  res.json(sanitized);
});

router.post('/users', authenticateToken, requireRole(['super_admin']), (req: AuthenticatedRequest, res: Response) => {
  const { email, password, name, role, phone, linked_id } = req.body;

  if (!email || !password || !name || !role) {
    return res.status(400).json({ error: 'Email, password, name and role are required' });
  }

  const cleanEmail = email.trim().toLowerCase();
  if (!validateEmail(cleanEmail)) {
    return res.status(400).json({ error: 'Valid email is required' });
  }

  const passCheck = validatePassword(password);
  if (!passCheck.valid) {
    return res.status(400).json({ error: passCheck.message });
  }

  const data = db.getData();
  if (data.users.some(u => u.email.toLowerCase() === cleanEmail)) {
    return res.status(400).json({ error: 'Email is already registered' });
  }

  const salt = bcrypt.genSaltSync(10);
  const password_hash = bcrypt.hashSync(password, salt);

  const newUser: User = {
    id: `usr_${Date.now()}`,
    email: cleanEmail,
    password_hash,
    name: name.trim(),
    role,
    phone: phone || '',
    linked_id: linked_id || undefined,
    created_at: new Date().toISOString(),
  };

  data.users.push(newUser);
  db.logAudit(req.user!, 'Created User Account', 'User', newUser.id, `Role: ${role}, Email: ${cleanEmail}`);
  db.save();

  const { password_hash: _, ...safe } = newUser;
  res.status(201).json(safe);
});

// ==========================================
// 16. SECURE FILE & DOCUMENT UPLOADS
// ==========================================

router.post('/upload', authenticateToken, (req: AuthenticatedRequest, res: Response) => {
  const { dataUrl, filename } = req.body;
  if (!dataUrl || !filename) {
    return res.status(400).json({ error: 'File data URL and filename are required' });
  }

  const matches = dataUrl.match(/^data:([A-Za-z-+\/]+);base64,(.+)$/);
  if (!matches || matches.length !== 3) {
    return res.status(400).json({ error: 'Invalid file format. Base64 data URL required.' });
  }

  const mimeType = matches[1].toLowerCase();
  const allowedMimes = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
  if (!allowedMimes.includes(mimeType)) {
    return res.status(400).json({ error: 'Unsupported file type. Allowed: JPEG, PNG, WebP, PDF.' });
  }

  const buffer = Buffer.from(matches[2], 'base64');
  if (buffer.length > 5 * 1024 * 1024) {
    return res.status(400).json({ error: 'File size exceeds maximum 5MB limit.' });
  }

  const routeDir = path.dirname(fileURLToPath(import.meta.url));
  const UPLOADS_DIR = process.env.UPLOAD_STORAGE_DIR?.trim()
    ? path.resolve(process.env.UPLOAD_STORAGE_DIR)
    : path.resolve(routeDir, '../data/uploads');
  if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  }

  const ext = path.extname(filename) || (mimeType === 'application/pdf' ? '.pdf' : '.jpg');
  const safeBaseName = path.basename(filename, ext).replace(/[^a-zA-Z0-9_-]/g, '_').substring(0, 40);
  const uniqueName = `${safeBaseName}_${Date.now()}${ext}`;
  const targetPath = path.resolve(UPLOADS_DIR, uniqueName);

  fs.writeFileSync(targetPath, buffer);
  const backendPublicUrl = (process.env.BACKEND_PUBLIC_URL || '').trim().replace(/\/+$/, '');
  res.status(201).json({
    url: backendPublicUrl ? `${backendPublicUrl}/uploads/${uniqueName}` : `/uploads/${uniqueName}`,
    filename: uniqueName,
    size: buffer.length,
    mimeType,
  });
});

// ==========================================
// 17. AUDIT LOGS (ADMIN)
// ==========================================

router.get('/audit-logs', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const logs = await AuditLogModel.find().sort({ created_at: -1 }).limit(100).lean();
    res.json(logs);
  } catch (err: any) {
    const data = db.getData();
    res.json(data.audit_logs || []);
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
router.post('/admin/ai/query', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { prompt } = req.body;
    if (!prompt || typeof prompt !== 'string') {
      return res.status(400).json({ error: 'Prompt query string is required.' });
    }

    const context: AdminAiQueryContext = {
      userId: req.user?.id || 'admin',
      userName: req.user?.name || req.user?.email || 'Administrator',
      userRole: req.user?.role || 'admin',
      ipAddress: req.ip,
    };

    const geminiResult = await processGeminiAdminQuery(prompt, context);
    const result = geminiResult || await processAdminAiQuery(prompt, context);
    res.json(result);
  } catch (err: any) {
    console.error('[Admin AI Query Error]', err);
    res.status(500).json({
      error: 'An internal error occurred while processing the AI query.',
    });
  }
});

/**
 * AI Sensitive Action Execution Endpoint
 * Mandatory rule: sensitive actions (e.g. sending SMS) require explicit admin confirmation.
 */
router.post('/admin/ai/execute-action', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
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
    res.status(500).json({
      error: err.message || 'Failed to execute administrative action.',
    });
  }
});

/**
 * SMS provider configuration status. Does not expose provider secrets.
 */
router.get('/admin/sms/status', authenticateToken, requireRole(['super_admin', 'admin']), (req: AuthenticatedRequest, res: Response) => {
  const status = getSmsConfigStatus();
  res.json({ success: true, ...status });
});


/**
 * AI Audit Logs Endpoint
 * Returns logs of queries and actions executed by the AI Assistant.
 */
router.get('/admin/ai/audit-logs', authenticateToken, requireRole(['super_admin', 'admin']), async (req: AuthenticatedRequest, res: Response) => {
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
    res.status(500).json({ error: 'Failed to retrieve AI audit logs.' });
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
router.post('/portal/ai/query', authenticateToken, requireRole(['student', 'parent']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { prompt } = req.body;
    if (!prompt || typeof prompt !== 'string') {
      return res.status(400).json({ error: 'Prompt is required.' });
    }

    const data = db.getData();
    const dbUser = data.users.find(u => u.id === req.user?.id);
    const userRole = req.user!.role;
    const lower = prompt.toLowerCase().trim();

    // STRICT SECURITY GATE: Block any administrative, salary, password, or system internals inquiries
    const forbiddenTerms = ['salary', 'salaries', 'staff pay', 'password', 'passwords', 'jwt', 'secret', 'admin', 'database', 'mongodb', 'uri', 'audit_logs', 'all families', 'all teachers'];
    if (forbiddenTerms.some(term => lower.includes(term))) {
      return res.status(403).json({ error: 'Access denied: You may only query your own authorized academic records.' });
    }

    // ====================================================
    // STUDENT PORTAL AI
    // ====================================================
    if (userRole === 'student') {
      const studentId = req.user!.linked_id || dbUser?.linked_id;
      const student = studentId ? await findStudentById(studentId) : null;
      if (!student) {
        return res.status(404).json({ error: 'Student profile not linked to user account.' });
      }

      // Prevent querying other students by name or roll number (using word boundary check)
      const otherStudents = await listStudents({ id: { $ne: student.id } });
      for (const other of otherStudents) {
        const otherFirst = other.full_name.split(' ')[0].toLowerCase();
        const otherWordRegex = new RegExp(`\\b${escapeRegex(otherFirst)}\\b`, 'i');
        if (otherFirst.length > 2 && otherWordRegex.test(lower) && !student.full_name.toLowerCase().includes(otherFirst)) {
          return res.status(403).json({ error: 'Access denied: You may only query your own student records.' });
        }
      }

      db.logAudit(req.user!, 'Queried Student Portal AI', 'Student', student.id, `Query: "${prompt.substring(0, 60)}"`);

      // 1. Attendance & Absences
      if (lower.includes('attendance') || lower.includes('absent') || lower.includes('present') || lower.includes('leave')) {
        const attendance = data.attendance.filter(a => a.student_id === student.id).sort((a, b) => b.date.localeCompare(a.date));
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
        const results = data.results.filter(r => r.student_id === student.id && r.published !== false);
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
        const fees = data.fees.filter(f => f.student_id === student.id);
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
        const timetable = data.timetable.filter(t => t.class_name === student.class_name);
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
        const anns = data.announcements.filter(a => a.audience === 'All' || a.audience === 'Students');
        let reply = `### 📢 Official School Circulars & Announcements\n`;
        anns.slice(0, 3).forEach(a => {
          reply += `* **${a.title}** (${a.date}) - *${a.content}*\n`;
        });
        return res.json({ text: reply, toolUsed: 'studentAnnouncementsRecord' });
      }

      // Default comprehensive dossier
      const attendance = data.attendance.filter(a => a.student_id === student.id);
      const total = attendance.length;
      const presents = attendance.filter(a => a.status === 'Present').length;
      const rate = total > 0 ? Math.round((presents / total) * 100) : 100;
      const fees = data.fees.filter(f => f.student_id === student.id);
      const pendingFees = fees.filter(f => f.status !== 'Paid');
      const results = data.results.filter(r => r.student_id === student.id && r.published !== false);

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
      const parentContext = await getMongoParentContext(req);
      if (!parentContext) return res.status(404).json({ error: 'Parent profile not found' });

      const parentStudentIds = new Set(parentContext.parent.linked_students);
      const allMongoStudents = await listStudents();
      allMongoStudents.forEach(s => {
        if (s.parent_user_id === parentContext.parent.id) parentStudentIds.add(s.id);
      });

      // Parent identity and relationship come from MongoDB; academic datasets below
      // remain legacy as required by this checkpoint.
      const linkedStudents = allMongoStudents.filter(s => parentStudentIds.has(s.id));
      if (linkedStudents.length === 0) {
        return res.status(404).json({ error: 'No linked children found for this parent account.' });
      }

      // Check if user is inquiring about an unrelated student by name (word boundary check)
      const unlinkedStudents = allMongoStudents.filter(s => !parentStudentIds.has(s.id));
      for (const unlinked of unlinkedStudents) {
        const unlinkedFirst = unlinked.full_name.split(' ')[0].toLowerCase();
        const unlinkedWordRegex = new RegExp(`\\b${escapeRegex(unlinkedFirst)}\\b`, 'i');
        if (unlinkedFirst.length > 2 && unlinkedWordRegex.test(lower)) {
          const isAlsoLinkedName = linkedStudents.some(ls => ls.full_name.toLowerCase().includes(unlinkedFirst));
          if (!isAlsoLinkedName) {
            return res.status(403).json({ error: 'Access denied: You may only query records for your linked child.' });
          }
        }
      }

      await AuditLogModel.create({ user_id: parentContext.parent.id, user_name: parentContext.parent.name, user_role: 'parent', action: 'Queried Parent Portal AI', target_type: 'Parent', target_id: parentContext.parent.id, details: `Query: "${prompt.substring(0, 60)}"` });

      // Special Multi-Child Aggregation 1: "Which of my children have low attendance?"
      if (lower.includes('low attendance') || (lower.includes('below') && lower.includes('75'))) {
        let reply = `### ⚠️ Attendance Review Across Your Children\n`;
        let lowFound = 0;
        for (const child of linkedStudents) {
          const att = data.attendance.filter(a => a.student_id === child.id);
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
          const childFees = data.fees.filter(f => f.student_id === child.id && f.status !== 'Paid');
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
      // If prompt asks for child-specific detail ("attendance", "result", "timetable", "fees")
      // without specifying which child by name, and there are multiple children:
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

      // Single Child Attendance
      if (lower.includes('attendance') || lower.includes('absent')) {
        const att = data.attendance.filter(a => a.student_id === targetChild.id);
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
        const results = data.results.filter(r => r.student_id === targetChild.id && r.published !== false);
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
        const timetable = data.timetable.filter(t => t.class_name === targetChild.class_name);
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
        const att = data.attendance.filter(a => a.student_id === child.id);
        const total = att.length;
        const presents = att.filter(a => a.status === 'Present').length;
        const rate = total > 0 ? Math.round((presents / total) * 100) : 100;
        const childFees = data.fees.filter(f => f.student_id === child.id && f.status !== 'Paid');
        const due = childFees.reduce((sum, f) => sum + f.pending_amount, 0);

        reply += `#### 👦 ${child.full_name} (${child.class_name} - Roll #${child.roll_no})\n`;
        reply += `* **Attendance:** **${rate}%** (${presents}/${total} days)\n`;
        reply += `* **Pending Fees:** PKR ${due.toLocaleString()}\n`;
      }
      return res.json({ text: reply, toolUsed: 'parentPortalOverview' });
    }
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 15. TEACHER PORTAL & ACADEMIC MANAGEMENT (PHASE 5)
// ==========================================

function getAuthenticatedTeacher(req: AuthenticatedRequest, data: any): Teacher | null {
  const dbUser = data.users.find((u: any) => u.id === req.user?.id);
  const teacher = data.teachers.find((t: any) =>
    t.id === req.user?.linked_id ||
    t.id === dbUser?.linked_id ||
    (t.email && req.user?.email && t.email.toLowerCase() === req.user.email.toLowerCase()) ||
    (t.email && dbUser?.email && t.email.toLowerCase() === dbUser.email.toLowerCase())
  );
  return teacher || null;
}

// 15.1 Teacher Dashboard
router.get('/teacher/dashboard', authenticateToken, requireExactRole(['teacher']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const teacher = getAuthenticatedTeacher(req, data);
  if (!teacher) {
    return res.status(404).json({ error: 'Teacher profile not linked to user account.' });
  }

  const assignedClasses = teacher.classes || [];
  const assignedStudents = data.students.filter(s =>
    assignedClasses.some(c => c.toLowerCase() === s.class_name.toLowerCase())
  );

  const daysOfWeek = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const todayDay = daysOfWeek[new Date().getDay()];
  const todayDate = new Date().toISOString().split('T')[0];

  // Timetable
  const teacherTimetable = data.timetable.filter(t =>
    t.teacher_name.toLowerCase().includes(teacher.name.toLowerCase()) ||
    teacher.name.toLowerCase().includes(t.teacher_name.toLowerCase())
  );
  const todayTimetable = teacherTimetable.filter(t => t.day.toLowerCase() === todayDay.toLowerCase());

  // Attendance status for assigned classes today
  const markedClasses: string[] = [];
  const pendingClasses: string[] = [];
  for (const c of assignedClasses) {
    const isMarked = data.attendance.some(a => a.date === todayDate && a.class_name.toLowerCase() === c.toLowerCase());
    if (isMarked) markedClasses.push(c);
    else pendingClasses.push(c);
  }

  // Announcements for Teachers or All
  const recentAnnouncements = data.announcements
    .filter(a => a.audience === 'Teachers' || a.audience === 'All')
    .slice(0, 5);

  // Recent activity: last 5 attendance entries or results for teacher's classes
  const recentAttendance = data.attendance
    .filter(a => assignedClasses.some(c => c.toLowerCase() === a.class_name.toLowerCase()))
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 5);

  const recentResults = data.results
    .filter(r => assignedClasses.some(c => c.toLowerCase() === r.class_name.toLowerCase()))
    .slice(0, 5);

  res.json({
    teacher: {
      id: teacher.id,
      name: teacher.name,
      email: teacher.email,
      qualification: teacher.qualification,
      subject: teacher.subject,
      classes: teacher.classes,
      status: teacher.status,
      experience: teacher.experience,
      joining_date: teacher.joining_date,
      bio: teacher.bio,
      contact_no: teacher.contact_no,
      profile_photo: teacher.profile_photo,
    },
    assignedClasses,
    totalClasses: assignedClasses.length,
    totalStudents: assignedStudents.length,
    todayTimetable,
    timetableCount: teacherTimetable.length,
    attendanceStatus: {
      date: todayDate,
      markedToday: pendingClasses.length === 0,
      markedClasses,
      pendingClasses,
    },
    recentAnnouncements,
    recentActivity: {
      attendance: recentAttendance,
      results: recentResults,
    },
  });
});

// 15.2 Teacher Profile
router.get('/teacher/profile', authenticateToken, requireExactRole(['teacher']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const teacher = getAuthenticatedTeacher(req, data);
  if (!teacher) {
    return res.status(404).json({ error: 'Teacher profile not linked to user account.' });
  }

  res.json({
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
});

router.put('/teacher/profile', authenticateToken, requireExactRole(['teacher']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const teacher = getAuthenticatedTeacher(req, data);
  if (!teacher) {
    return res.status(404).json({ error: 'Teacher profile not linked to user account.' });
  }

  const { bio, contact_no, profile_photo } = req.body;
  if (bio !== undefined) teacher.bio = String(bio).trim();
  if (contact_no !== undefined) teacher.contact_no = String(contact_no).trim();
  if (profile_photo !== undefined) teacher.profile_photo = String(profile_photo).trim();

  db.logAudit(req.user!, 'Updated Teacher Profile', 'Teacher', teacher.id, 'Self-service profile update');
  db.save();

  res.json({
    message: 'Teacher profile updated successfully',
    teacher: {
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
    },
  });
});

// 15.3 Assigned Classes
router.get('/teacher/classes', authenticateToken, requireExactRole(['teacher']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const teacher = getAuthenticatedTeacher(req, data);
  if (!teacher) {
    return res.status(404).json({ error: 'Teacher profile not linked.' });
  }

  const todayDate = new Date().toISOString().split('T')[0];
  const assignedClasses = teacher.classes || [];

  const classList = assignedClasses.map(className => {
    const classInfo = data.classes.find(c => c.name.toLowerCase() === className.toLowerCase());
    const studentsInClass = data.students.filter(s => s.class_name.toLowerCase() === className.toLowerCase());
    const sections = Array.from(new Set(studentsInClass.map(s => s.section).filter(Boolean)));
    const todayAttendanceMarked = data.attendance.some(
      a => a.date === todayDate && a.class_name.toLowerCase() === className.toLowerCase()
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

  res.json(classList);
});

// 15.4 Student Roster (Strictly Assigned Classes Only)
router.get('/teacher/students', authenticateToken, requireExactRole(['teacher']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const teacher = getAuthenticatedTeacher(req, data);
  if (!teacher) {
    return res.status(404).json({ error: 'Teacher profile not linked.' });
  }

  const { class_name, section, search } = req.query;
  const assignedClasses = teacher.classes || [];

  if (class_name) {
    const isAssigned = assignedClasses.some(c => c.toLowerCase() === String(class_name).toLowerCase());
    if (!isAssigned) {
      return res.status(403).json({ error: `Access denied: You are not assigned to class "${class_name}".` });
    }
  }

  let students = data.students.filter(s =>
    assignedClasses.some(c => c.toLowerCase() === s.class_name.toLowerCase())
  );

  if (class_name) {
    students = students.filter(s => s.class_name.toLowerCase() === String(class_name).toLowerCase());
  }
  if (section) {
    students = students.filter(s => s.section.toLowerCase() === String(section).toLowerCase());
  }
  if (search) {
    const q = String(search).toLowerCase();
    students = students.filter(s =>
      s.full_name.toLowerCase().includes(q) ||
      s.admission_no.toLowerCase().includes(q) ||
      s.roll_no.toLowerCase().includes(q)
    );
  }

  // Calculate attendance metrics for each authorized student
  const result = students.map(s => {
    const studentAtt = data.attendance.filter(a => a.student_id === s.id);
    const total = studentAtt.length;
    const presents = studentAtt.filter(a => a.status === 'Present').length;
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

  res.json(result);
});

// 15.5 Attendance Management & History
router.get('/teacher/attendance', authenticateToken, requireExactRole(['teacher']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const teacher = getAuthenticatedTeacher(req, data);
  if (!teacher) {
    return res.status(404).json({ error: 'Teacher profile not linked.' });
  }

  const { class_name, section, date, filter, start_date, end_date } = req.query;
  const assignedClasses = teacher.classes || [];

  if (class_name) {
    const isAssigned = assignedClasses.some(c => c.toLowerCase() === String(class_name).toLowerCase());
    if (!isAssigned) {
      return res.status(403).json({ error: `Access denied: You are not assigned to class "${class_name}".` });
    }
  }

  let records = data.attendance.filter(a =>
    assignedClasses.some(c => c.toLowerCase() === a.class_name.toLowerCase())
  );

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

  res.json({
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
});

router.post('/teacher/attendance', authenticateToken, requireExactRole(['teacher']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const teacher = getAuthenticatedTeacher(req, data);
  if (!teacher) {
    return res.status(404).json({ error: 'Teacher profile not linked.' });
  }

  const { date, class_name, section, records } = req.body;
  if (!date || !class_name || !Array.isArray(records) || records.length === 0) {
    return res.status(400).json({ error: 'Date, class_name, and records array are required.' });
  }

  const assignedClasses = teacher.classes || [];
  const isAssigned = assignedClasses.some(c => c.toLowerCase() === String(class_name).toLowerCase());
  if (!isAssigned) {
    return res.status(403).json({ error: `Access denied: You are not assigned to class "${class_name}".` });
  }

  // Validate that all students belong to this assigned class
  for (const rec of records) {
    const student = data.students.find(s => s.id === rec.student_id);
    if (!student || student.class_name.toLowerCase() !== String(class_name).toLowerCase()) {
      return res.status(403).json({
        error: `Access denied: Student "${rec.student_name || rec.student_id}" does not belong to assigned class "${class_name}".`,
      });
    }
    if (!['Present', 'Absent', 'Late', 'Leave'].includes(rec.status)) {
      return res.status(400).json({ error: `Invalid attendance status "${rec.status}".` });
    }
  }

  // Upsert records to prevent duplicates
  records.forEach((rec: any) => {
    const existingIndex = data.attendance.findIndex(a => a.student_id === rec.student_id && a.date === date);
    if (existingIndex >= 0) {
      data.attendance[existingIndex] = {
        ...data.attendance[existingIndex],
        status: rec.status,
        remarks: rec.remarks !== undefined ? rec.remarks : data.attendance[existingIndex].remarks,
        marked_by: teacher.name,
      };
    } else {
      data.attendance.push({
        id: `att_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
        student_id: rec.student_id,
        student_name: rec.student_name || 'Student',
        class_name,
        section: section || 'A',
        date,
        status: rec.status,
        remarks: rec.remarks || '',
        marked_by: teacher.name,
      });
    }
  });

  db.logAudit(req.user!, 'Marked Class Attendance', 'Attendance', undefined, `Class: ${class_name}, Date: ${date}, Records: ${records.length}`);
  db.save();

  res.json({
    success: true,
    message: `Successfully saved attendance for ${records.length} students on ${date}.`,
    count: records.length,
  });
});

// 15.6 Exam Results & Marks Management
router.get('/teacher/exams', authenticateToken, requireExactRole(['teacher']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const teacher = getAuthenticatedTeacher(req, data);
  if (!teacher) {
    return res.status(404).json({ error: 'Teacher profile not linked.' });
  }

  const assignedClasses = teacher.classes || [];
  const teacherExams = data.exams.filter(ex =>
    !ex.classes ||
    ex.classes.includes('All Classes') ||
    ex.classes.some((c: string) => assignedClasses.some(ac => ac.toLowerCase() === c.toLowerCase()))
  );

  res.json(teacherExams);
});

router.get('/teacher/results', authenticateToken, requireExactRole(['teacher']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const teacher = getAuthenticatedTeacher(req, data);
  if (!teacher) {
    return res.status(404).json({ error: 'Teacher profile not linked.' });
  }

  const { exam_id, class_name, subject } = req.query;
  const assignedClasses = teacher.classes || [];

  if (class_name) {
    const isAssigned = assignedClasses.some(c => c.toLowerCase() === String(class_name).toLowerCase());
    if (!isAssigned) {
      return res.status(403).json({ error: `Access denied: You are not assigned to class "${class_name}".` });
    }
  }

  let results = data.results.filter(r =>
    assignedClasses.some(c => c.toLowerCase() === r.class_name.toLowerCase())
  );

  if (exam_id) results = results.filter(r => r.exam_id === String(exam_id));
  if (class_name) results = results.filter(r => r.class_name.toLowerCase() === String(class_name).toLowerCase());

  if (subject) {
    results = results.filter(r => r.subjects.some(s => s.subject_name.toLowerCase().includes(String(subject).toLowerCase())));
  }

  // Compute class-level summaries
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

  const averagePercentage = results.length > 0 && totalPossible > 0
    ? Math.round((totalScore / totalPossible) * 100)
    : 0;

  res.json({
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
});

router.post('/teacher/results', authenticateToken, requireExactRole(['teacher']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const teacher = getAuthenticatedTeacher(req, data);
  if (!teacher) {
    return res.status(404).json({ error: 'Teacher profile not linked.' });
  }

  const { exam_id, exam_title, student_id, subject_name, total_marks, obtained_marks, remarks } = req.body;
  if (!exam_id || !student_id || !subject_name) {
    return res.status(400).json({ error: 'Exam ID, Student ID, and subject_name are required.' });
  }

  const student = data.students.find(s => s.id === student_id);
  if (!student) {
    return res.status(404).json({ error: 'Student not found in database.' });
  }

  const assignedClasses = teacher.classes || [];
  const isAssigned = assignedClasses.some(c => c.toLowerCase() === student.class_name.toLowerCase());
  if (!isAssigned) {
    return res.status(403).json({ error: `Access denied: You are not assigned to class "${student.class_name}".` });
  }

  // Subject authorization check
  const teacherSubjLower = teacher.subject.toLowerCase();
  const reqSubjLower = String(subject_name).toLowerCase();
  const isSubjectAllowed = teacherSubjLower.includes(reqSubjLower) ||
    reqSubjLower.includes(teacherSubjLower) ||
    teacherSubjLower.split('&').some(part => part.trim().length > 2 && reqSubjLower.includes(part.trim())) ||
    reqSubjLower.split(' ').some(word => word.length > 3 && teacherSubjLower.includes(word));

  if (!isSubjectAllowed) {
    return res.status(403).json({
      error: `Access denied: You are not authorized to record marks for "${subject_name}". Assigned subject: "${teacher.subject}".`,
    });
  }

  const tm = Number(total_marks !== undefined ? total_marks : 100);
  const om = Number(obtained_marks);

  if (isNaN(tm) || tm <= 0) {
    return res.status(400).json({ error: 'Total marks must be greater than zero.' });
  }
  if (isNaN(om) || om < 0) {
    return res.status(400).json({ error: 'Obtained marks cannot be negative.' });
  }
  if (om > tm) {
    return res.status(400).json({ error: `Obtained marks (${om}) cannot exceed maximum marks (${tm}).` });
  }

  // Calculate grade
  const pct = (om / tm) * 100;
  let grade = 'F';
  if (pct >= 80) grade = 'A1';
  else if (pct >= 70) grade = 'A';
  else if (pct >= 60) grade = 'B';
  else if (pct >= 50) grade = 'C';
  else if (pct >= 40) grade = 'D';

  let existingResult = data.results.find(r => r.student_id === student_id && r.exam_id === exam_id);
  if (existingResult) {
    const subIdx = existingResult.subjects.findIndex(s => s.subject_name.toLowerCase() === reqSubjLower);
    if (subIdx >= 0) {
      existingResult.subjects[subIdx] = {
        subject_name: req.body.subject_name,
        total_marks: tm,
        obtained_marks: om,
        grade,
      };
    } else {
      existingResult.subjects.push({
        subject_name: req.body.subject_name,
        total_marks: tm,
        obtained_marks: om,
        grade,
      });
    }

    existingResult.total_marks = existingResult.subjects.reduce((sum, s) => sum + s.total_marks, 0);
    existingResult.obtained_marks = existingResult.subjects.reduce((sum, s) => sum + s.obtained_marks, 0);
    existingResult.percentage = existingResult.total_marks > 0
      ? parseFloat(((existingResult.obtained_marks / existingResult.total_marks) * 100).toFixed(1))
      : 0;

    if (existingResult.percentage >= 80) existingResult.overall_grade = 'A1';
    else if (existingResult.percentage >= 70) existingResult.overall_grade = 'A';
    else if (existingResult.percentage >= 60) existingResult.overall_grade = 'B';
    else if (existingResult.percentage >= 50) existingResult.overall_grade = 'C';
    else if (existingResult.percentage >= 40) existingResult.overall_grade = 'D';
    else existingResult.overall_grade = 'F';

    if (remarks) existingResult.remarks = remarks;
  } else {
    existingResult = {
      id: `res_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
      exam_id,
      exam_title: exam_title || 'Term Assessment',
      student_id,
      student_name: student.full_name,
      class_name: student.class_name,
      section: student.section || 'A',
      subjects: [
        {
          subject_name: req.body.subject_name,
          total_marks: tm,
          obtained_marks: om,
          grade,
        },
      ],
      total_marks: tm,
      obtained_marks: om,
      percentage: parseFloat(pct.toFixed(1)),
      overall_grade: grade,
      remarks: remarks || `Evaluated by ${teacher.name}`,
      published: true,
    };
    data.results.push(existingResult);
  }

  db.logAudit(req.user!, 'Recorded Student Marks', 'Result', existingResult.id, `Student: ${student.full_name}, Subject: ${req.body.subject_name}, Marks: ${om}/${tm}`);
  db.save();

  res.json({
    success: true,
    message: `Marks recorded successfully for ${student.full_name} in ${req.body.subject_name}.`,
    result: existingResult,
  });
});

// 15.7 Teacher Timetable
router.get('/teacher/timetable', authenticateToken, requireExactRole(['teacher']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const teacher = getAuthenticatedTeacher(req, data);
  if (!teacher) {
    return res.status(404).json({ error: 'Teacher profile not linked.' });
  }

  const timetable = data.timetable.filter(t =>
    t.teacher_name.toLowerCase().includes(teacher.name.toLowerCase()) ||
    teacher.name.toLowerCase().includes(t.teacher_name.toLowerCase())
  );

  const daysOfWeek = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const todayDay = daysOfWeek[new Date().getDay()];

  res.json({
    today: todayDay,
    timetable,
  });
});

// 15.8 Teacher AI Assistant Query
router.post('/teacher/ai/query', authenticateToken, requireExactRole(['teacher']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { prompt } = req.body;
    if (!prompt || typeof prompt !== 'string') {
      return res.status(400).json({ error: 'Prompt is required.' });
    }

    const data = db.getData();
    const teacher = getAuthenticatedTeacher(req, data);
    if (!teacher) {
      return res.status(404).json({ error: 'Teacher profile not linked to user account.' });
    }

    const lower = prompt.toLowerCase().trim();
    const assignedClasses = teacher.classes || [];

    // STRICT SECURITY GATE: Block any administrative, salary, password, or system internals inquiries
    const forbiddenTerms = [
      'salary', 'salaries', 'staff pay', 'password', 'passwords', 'jwt', 'secret',
      'admin', 'database', 'mongodb', 'uri', 'audit_logs', 'other teacher', 'another teacher'
    ];
    if (forbiddenTerms.some(term => lower.includes(term))) {
      return res.status(403).json({
        error: 'Access denied: Teachers may only query authorized academic and classroom intelligence.'
      });
    }

    // Check if inquiring about an unrelated student outside teacher's classes
    const otherStudents = data.students.filter(s =>
      !assignedClasses.some(c => c.toLowerCase() === s.class_name.toLowerCase())
    );
    for (const other of otherStudents) {
      const otherFirst = other.full_name.split(' ')[0].toLowerCase();
      const otherWordRegex = new RegExp(`\\b${escapeRegex(otherFirst)}\\b`, 'i');
      if (otherFirst.length > 2 && otherWordRegex.test(lower)) {
        const inTeacherClass = data.students.some(s =>
          assignedClasses.some(c => c.toLowerCase() === s.class_name.toLowerCase()) &&
          s.full_name.toLowerCase().includes(otherFirst)
        );
        if (!inTeacherClass) {
          return res.status(403).json({
            error: 'Access denied: You may only query records for students enrolled in your assigned classes.'
          });
        }
      }
    }

    db.logAudit(req.user!, 'Queried Teacher AI', 'TeacherAI', teacher.id, `Query: "${prompt.substring(0, 60)}"`);

    // SENSITIVE ACTION GATES: Mark attendance or Record marks
    if (lower.startsWith('mark ') || (lower.includes('mark') && (lower.includes('absent') || lower.includes('present') || lower.includes('leave')))) {
      const teacherStudents = data.students.filter(s =>
        assignedClasses.some(c => c.toLowerCase() === s.class_name.toLowerCase())
      );
      const matched = teacherStudents.filter(s => lower.includes(s.full_name.toLowerCase()) || lower.includes(s.full_name.split(' ')[0].toLowerCase()));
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
      const teacherStudents = data.students.filter(s =>
        assignedClasses.some(c => c.toLowerCase() === s.class_name.toLowerCase())
      );
      const matched = teacherStudents.filter(s => lower.includes(s.full_name.toLowerCase()) || lower.includes(s.full_name.split(' ')[0].toLowerCase()));
      if (matched.length === 1) {
        const targetStudent = matched[0];
        const numMatch = lower.match(/\b\d{1,3}\b/);
        const marks = numMatch ? parseInt(numMatch[0]) : 75;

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

    // MULTI-RECORD DISAMBIGUATION:
    const teacherStudents = data.students.filter(s =>
      assignedClasses.some(c => c.toLowerCase() === s.class_name.toLowerCase())
    );
    // Find if the query matches multiple candidate students by any first name or keyword
    const words = lower.replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(w => w.length >= 3 && !['what', 'show', 'attendance', 'result', 'marks', 'about', 'student', 'class'].includes(w));
    let candidates: any[] = [];
    for (const w of words) {
      const matches = teacherStudents.filter(s => s.full_name.toLowerCase().includes(w));
      if (matches.length > 1) {
        candidates = matches;
        break;
      }
    }
    if (candidates.length > 1) {
      const exactFullMatches = candidates.filter(c => lower.includes(c.full_name.toLowerCase()));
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

    // 1. "What classes do I teach?" or Assigned Classes
    if (lower.includes('what class') || lower.includes('classes do i teach') || lower.includes('my classes') || lower.includes('assigned classes')) {
      let reply = `### 📚 Assigned Teaching Classes: ${teacher.name}\n`;
      reply += `* **Primary Subject:** **${teacher.subject}**\n`;
      reply += `* **Academic Status:** ${teacher.status} (${teacher.experience} experience)\n\n`;
      reply += `**Class Breakdown:**\n`;
      for (const className of assignedClasses) {
        const count = data.students.filter(s => s.class_name.toLowerCase() === className.toLowerCase()).length;
        reply += `* **${className}:** ${count} enrolled students\n`;
      }
      return res.json({ text: reply, toolUsed: 'getMyAssignedClasses' });
    }

    // 2. "Show my timetable today" or Timetable
    if (lower.includes('timetable') || lower.includes('schedule') || lower.includes('period') || lower.includes('next class')) {
      const teacherTimetable = data.timetable.filter(t =>
        t.teacher_name.toLowerCase().includes(teacher.name.toLowerCase()) ||
        teacher.name.toLowerCase().includes(t.teacher_name.toLowerCase())
      );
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

    // 3. Class count / Student list: "How many students are in my Grade 9 class?"
    if (lower.includes('how many student') || lower.includes('student count') || lower.includes('enrolled')) {
      let reply = `### 👥 Student Enrollment in Your Assigned Classes\n`;
      let totalAssigned = 0;
      for (const c of assignedClasses) {
        const count = data.students.filter(s => s.class_name.toLowerCase() === c.toLowerCase()).length;
        totalAssigned += count;
        reply += `* **${c}:** **${count}** students\n`;
      }
      reply += `\n* **Total Students Across Your Classes:** **${totalAssigned}**`;
      return res.json({ text: reply, toolUsed: 'getMyStudents' });
    }

    // 4. Low attendance in assigned classes: "Show students with attendance below 75%"
    if ((lower.includes('below') && lower.includes('75')) || lower.includes('low attendance') || lower.includes('warning attendance')) {
      let reply = `### ⚠️ Low Attendance Warning in Your Classes (<75%)\n`;
      let lowCount = 0;
      for (const c of assignedClasses) {
        const classStudents = data.students.filter(s => s.class_name.toLowerCase() === c.toLowerCase());
        for (const s of classStudents) {
          const studentAtt = data.attendance.filter(a => a.student_id === s.id);
          const total = studentAtt.length;
          const presents = studentAtt.filter(a => a.status === 'Present').length;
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

    // 5. Attendance status today: "Which students were absent today"
    if (lower.includes('absent') || lower.includes('attendance today') || lower.includes('attendance percentage')) {
      const today = new Date().toISOString().split('T')[0];
      const todayAtt = data.attendance.filter(a =>
        a.date === today &&
        assignedClasses.some(c => c.toLowerCase() === a.class_name.toLowerCase())
      );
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

    // 6. Exam / Marks performance: "Show my students' latest Physics results" or "below 50%"
    if (lower.includes('result') || lower.includes('mark') || lower.includes('score') || lower.includes('performance') || lower.includes('below 50')) {
      const classResults = data.results.filter(r =>
        assignedClasses.some(c => c.toLowerCase() === r.class_name.toLowerCase())
      );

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

    // 7. Pending attendance tasks: "Show my pending attendance tasks"
    if (lower.includes('pending') || lower.includes('task') || lower.includes('attendance task')) {
      const today = new Date().toISOString().split('T')[0];
      const pending: string[] = [];
      const marked: string[] = [];
      for (const c of assignedClasses) {
        const isMarked = data.attendance.some(a => a.date === today && a.class_name.toLowerCase() === c.toLowerCase());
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

    // 8. Default Teacher AI profile dossier
    let reply = `### 👨‍🏫 Teacher Intelligence Dossier: ${teacher.name}\n`;
    reply += `* **Subject:** ${teacher.subject}\n`;
    reply += `* **Qualification:** ${teacher.qualification}\n`;
    reply += `* **Assigned Classes:** ${assignedClasses.join(', ')}\n`;
    reply += `* **Total Students Enrolled:** ${teacherStudents.length}\n`;
    return res.json({ text: reply, toolUsed: 'getMyTeacherProfile' });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// 15.9 Execute Sensitive Teacher Action
router.post('/teacher/ai/execute-action', authenticateToken, requireExactRole(['teacher']), (req: AuthenticatedRequest, res: Response) => {
  const data = db.getData();
  const teacher = getAuthenticatedTeacher(req, data);
  if (!teacher) {
    return res.status(404).json({ error: 'Teacher profile not linked to user account.' });
  }

  const { actionType, payload, confirmed } = req.body;
  if (!confirmed) {
    return res.status(400).json({ error: 'Explicit confirmation required to execute sensitive teacher action.' });
  }

  if (actionType === 'MARK_ATTENDANCE') {
    const { student_id, class_name, section, date, status } = payload;
    const student = data.students.find(s => s.id === student_id);
    if (!student) {
      return res.status(404).json({ error: 'Student not found in database.' });
    }

    const assignedClasses = teacher.classes || [];
    if (!assignedClasses.some(c => c.toLowerCase() === student.class_name.toLowerCase())) {
      return res.status(403).json({ error: `Access denied: You are not assigned to class "${student.class_name}".` });
    }

    const existingIndex = data.attendance.findIndex(a => a.student_id === student_id && a.date === date);
    if (existingIndex >= 0) {
      data.attendance[existingIndex].status = status;
      data.attendance[existingIndex].marked_by = teacher.name;
    } else {
      data.attendance.push({
        id: `att_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
        student_id,
        student_name: student.full_name,
        class_name: student.class_name,
        section: section || student.section || 'A',
        date,
        status,
        marked_by: teacher.name,
      });
    }

    db.logAudit(req.user!, 'Executed AI Attendance Action', 'Attendance', student_id, `Status: ${status} for ${student.full_name}`);
    db.save();

    return res.json({
      success: true,
      message: `Successfully updated attendance to "${status}" for ${student.full_name} on ${date}. Recorded in institutional audit log.`,
    });
  }

  if (actionType === 'RECORD_MARKS') {
    const { student_id, exam_id, exam_title, subject_name, total_marks, obtained_marks } = payload;
    const student = data.students.find(s => s.id === student_id);
    if (!student) {
      return res.status(404).json({ error: 'Student not found in database.' });
    }

    const assignedClasses = teacher.classes || [];
    if (!assignedClasses.some(c => c.toLowerCase() === student.class_name.toLowerCase())) {
      return res.status(403).json({ error: `Access denied: You are not assigned to class "${student.class_name}".` });
    }

    const tm = Number(total_marks || 100);
    const om = Number(obtained_marks);
    const pct = (om / tm) * 100;
    let grade = 'F';
    if (pct >= 80) grade = 'A1';
    else if (pct >= 70) grade = 'A';
    else if (pct >= 60) grade = 'B';
    else if (pct >= 50) grade = 'C';
    else if (pct >= 40) grade = 'D';

    let existingResult = data.results.find(r => r.student_id === student_id && r.exam_id === exam_id);
    if (existingResult) {
      const sIdx = existingResult.subjects.findIndex(s => s.subject_name.toLowerCase() === subject_name.toLowerCase());
      if (sIdx >= 0) {
        existingResult.subjects[sIdx] = { subject_name, total_marks: tm, obtained_marks: om, grade };
      } else {
        existingResult.subjects.push({ subject_name, total_marks: tm, obtained_marks: om, grade });
      }
      existingResult.total_marks = existingResult.subjects.reduce((sum, s) => sum + s.total_marks, 0);
      existingResult.obtained_marks = existingResult.subjects.reduce((sum, s) => sum + s.obtained_marks, 0);
      existingResult.percentage = parseFloat(((existingResult.obtained_marks / existingResult.total_marks) * 100).toFixed(1));
    } else {
      existingResult = {
        id: `res_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
        exam_id,
        exam_title: exam_title || 'First Term Assessment',
        student_id,
        student_name: student.full_name,
        class_name: student.class_name,
        section: student.section || 'A',
        subjects: [{ subject_name, total_marks: tm, obtained_marks: om, grade }],
        total_marks: tm,
        obtained_marks: om,
        percentage: parseFloat(pct.toFixed(1)),
        overall_grade: grade,
        remarks: `Recorded via Teacher AI Action by ${teacher.name}`,
        published: true,
      };
      data.results.push(existingResult);
    }

    db.logAudit(req.user!, 'Executed AI Marks Action', 'Result', student_id, `Subject: ${subject_name}, Marks: ${om}/${tm}`);
    db.save();

    return res.json({
      success: true,
      message: `Successfully recorded ${om}/${tm} in ${subject_name} for ${student.full_name}. Recorded in institutional audit log.`,
    });
  }

  res.status(400).json({ error: `Unknown actionType: ${actionType}` });
});

