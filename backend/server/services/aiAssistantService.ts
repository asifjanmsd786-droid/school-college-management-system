import { sendSms, getSmsConfigStatus } from './smsService';

import {
  StudentModel,
  TeacherModel,
  ParentModel,
  ClassModel,
  SubjectModel,
  AttendanceModel,
  FeeModel,
  AdmissionModel,
  AuditLogModel,
  NotificationModel,
  ResultModel,
  ExamModel,
  SchoolSettingsModel,
} from '../models';


/** Escape user/database text before placing it into a RegExp. */
function escapeRegex(value: string): string {
  return String(value ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function safeRegex(value: string, flags = 'i'): RegExp {
  return new RegExp(escapeRegex(value), flags);
}

/** Returns the current calendar date in Pakistan Standard Time (Asia/Karachi). */
export function getPakistanToday(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Karachi',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export interface AdminAiQueryContext {
  userId: string;
  userName: string;
  userRole: string;
  ipAddress?: string;
}

export interface AiResponseResult {
  text: string;
  toolUsed?: string;
  data?: any;
  disambiguationRequired?: boolean;
  candidates?: any[];
  requiresConfirmation?: boolean;
  pendingAction?: {
    actionType: string;
    title: string;
    description: string;
    payload: any;
    recipientCount?: number;
    previewText?: string;
  };
  auditLogId?: string;
}

/**
 * Audit Logger Helper: Persists all AI queries and actions to MongoDB Atlas AuditLog collection
 */
export async function recordAuditLog(
  context: AdminAiQueryContext,
  action: string,
  targetType: string,
  details: string,
  targetId?: string
) {
  try {
    const log = await AuditLogModel.create({
      user_id: context.userId || 'admin',
      user_name: context.userName || 'Administrator',
      user_role: context.userRole || 'admin',
      action,
      target_type: targetType,
      target_id: targetId || '',
      details,
      timestamp: new Date().toISOString(),
    });
    return log._id.toString();
  } catch (err: any) {
    console.error('[AuditLog Error]', err.message);
    return undefined;
  }
}

/**
 * Natural Date Range Parser (Pakistan Standard Time UTC+5)
 */
export function parseNaturalDateRange(text: string): {
  label: string;
  dateStr?: string;
  startDate?: Date;
  endDate?: Date;
} {
  const p = (text || '').toLowerCase();
  const now = new Date();

  // Helper for formatting YYYY-MM-DD
  const toDateStr = (d: Date) => d.toISOString().split('T')[0];

  if (p.includes('yesterday')) {
    const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    return {
      label: 'Yesterday',
      dateStr: toDateStr(yesterday),
      startDate: yesterday,
      endDate: yesterday,
    };
  }

  if (p.includes('this week')) {
    const dayOfWeek = now.getDay() || 7; // 1 = Monday
    const monday = new Date(now);
    monday.setDate(now.getDate() - dayOfWeek + 1);
    monday.setHours(0, 0, 0, 0);
    return {
      label: 'This Week',
      startDate: monday,
      endDate: now,
    };
  }

  if (p.includes('last month')) {
    const startOfLastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const endOfLastMonth = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59);
    return {
      label: 'Last Month',
      startDate: startOfLastMonth,
      endDate: endOfLastMonth,
    };
  }

  if (p.includes('this month') || p.includes('current month')) {
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    return {
      label: 'This Month',
      startDate: startOfMonth,
      endDate: now,
    };
  }

  if (p.includes('academic year') || p.includes('this year')) {
    const startOfYear = new Date(now.getFullYear(), 0, 1);
    return {
      label: `Academic Year ${now.getFullYear()}`,
      startDate: startOfYear,
      endDate: now,
    };
  }

  // Default to today
  return {
    label: 'Today',
    dateStr: toDateStr(now),
    startDate: now,
    endDate: now,
  };
}

/**
 * Robust Natural Language Student Name Extractor
 * Cleans command verbs, possessives, and noise words.
 */
export function extractStudentTargetName(prompt: string): string {
  let cleaned = (prompt || '')
    .replace(/^(?:can you\s+)?(?:please\s+)?(?:give\s+me|show\s+me|show|display|view|check|get|find|tell\s+me|fetch|lookup)\s+/i, '')
    .replace(/(?:'s|s)?\s+(?:parents?|father|mother|guardian)(?:\s+(?:and|with)\s+(?:their|his|her)?\s*(?:contact\s+information|contact\s+info|contact\s+details|phone|mobile|details|information|info))?/gi, '')
    .replace(/(?:'s|s)?\s+(?:complete\s+student\s+profile|complete\s+profile|complete\s+record|student\s+profile|profile|record|dossier|file)/gi, '')
    .replace(/(?:'s|s)?\s+(?:attendance\s+and\s+fee\s+status|attendance\s+and\s+fees|attendance,\s*fees,\s*results\s+and\s+parents|attendance|fee\s+status|fees|fee|results|contact\s+information|contact\s+info|contact\s+details)/gi, '')
    .replace(/(?:complete\s+record\s+of|complete\s+profile\s+of|profile\s+of|record\s+of|details\s+of|information\s+about|info\s+about|parents\s+of)\s+/gi, '')
    .replace(/\b(?:together|all\s+together|both|and\s+their|and\s+his|and\s+her|contact\s+information|contact\s+info|contact|details|information|info)\b/gi, '')
    .replace(/\b(?:student|pupil|learner)\b/gi, '')
    .replace(/[.?!\s]+$/, '')
    .trim();

  cleaned = cleaned.replace(/['’]s$/i, '').trim();
  return cleaned;
}

/**
 * Robust Natural Language Teacher Name Extractor
 */
export function extractTeacherTargetName(prompt: string): string {
  let cleaned = (prompt || '')
    .replace(/^(?:can you\s+)?(?:please\s+)?(?:give\s+me|show\s+me|show|display|view|check|get|find|tell\s+me|fetch|lookup)\s+/i, '')
    .replace(/(?:complete\s+information\s+about|complete\s+record\s+of|complete\s+profile\s+of|record\s+of|profile\s+of|details\s+of|information\s+about|assigned\s+subjects\s+for|subjects\s+of)\s+/gi, '')
    .replace(/(?:'s|s)?\s+(?:complete\s+record|complete\s+profile|record|profile|dossier|assigned\s+subjects|subjects|classes)/gi, '')
    .replace(/\b(?:teacher|faculty|professor|prof|instructor|sir|mr|mrs|miss|ma['’]am)\b\.?/gi, '')
    .replace(/[.?!\s]+$/, '')
    .trim();

  cleaned = cleaned.replace(/['’]s$/i, '').trim();
  return cleaned;
}

// ==========================================
// CONTROLLED MONGOOSE BACKEND TOOLS
// ==========================================

export const ControlledSchoolTools = {
  /**
   * 1. Teacher Complete Record with Workload & Subject Specialization
   */
  async getTeacherRecord(nameOrQuery: string) {
    const rawClean = (nameOrQuery || '').replace(/[.?!\s]+$/, '').trim();
    if (!rawClean) {
      return { found: false, message: 'Please specify the name of the teacher.' };
    }

    const unprefix = extractTeacherTargetName(rawClean) || rawClean.replace(/^(sir|prof|professor|mr|mrs|miss|ma['’]am)\.?\s+/i, '').trim();
    const regex = safeRegex(unprefix);
    let teachers = await TeacherModel.find({
      $or: [{ name: regex }, { subject: regex }],
    }).lean();

    if (teachers.length === 0) {
      const parts = unprefix.split(/\s+/).filter(p => p.length > 2 && !/^(?:sir|mr|mrs|miss|dr)$/i.test(p));
      if (parts.length > 0) {
        teachers = await TeacherModel.find({
          $or: parts.map(p => ({ name: safeRegex(p) })),
        }).lean();
      }
    }

    if (teachers.length === 0) {
      const allTeachers = await TeacherModel.find({ status: 'Active' }).select('name subject').lean();
      const list = allTeachers.map(t => `${t.name} (${t.subject})`).join(', ');
      return {
        found: false,
        message: `No matching record was found in the school database for teacher "${nameOrQuery}". Active faculty on record: ${list}`,
      };
    }

    if (teachers.length > 1) {
      return {
        found: true,
        disambiguationRequired: true,
        candidates: teachers.map(t => ({
          id: t._id.toString(),
          name: t.name,
          subject: t.subject,
          qualification: t.qualification || 'Not available in the database.',
          classes: t.classes || [],
          email: t.email,
        })),
        message: `Found ${teachers.length} faculty members matching "${unprefix}". Please select which teacher's record you want to inspect:`,
      };
    }

    const teacher = teachers[0];
    const subjects = await SubjectModel.find({ teacher_name: safeRegex(teacher.name) }).lean();
    const totalWeeklyPeriods = subjects.reduce((sum, s) => sum + (s.weekly_periods || 0), 0);

    return {
      found: true,
      teacher: {
        id: teacher._id.toString(),
        name: teacher.name,
        employee_id: teacher.user_id || 'Not available in the database.',
        email: teacher.email || 'Not available in the database.',
        phone: teacher.contact_no || 'Not available in the database.',
        subject: teacher.subject,
        qualification: teacher.qualification || 'Not available in the database.',
        experience: teacher.experience || 'Not available in the database.',
        classes: teacher.classes?.length ? teacher.classes : ['Not available in the database.'],
        assigned_subjects: subjects.map(s => ({
          name: s.name,
          class: s.class_name,
          code: s.code || 'Not available in the database.',
          weekly_periods: s.weekly_periods || 0,
        })),
        workload_periods_per_week: totalWeeklyPeriods || 'Not available in the database.',
        joining_date: teacher.joining_date || 'Not available in the database.',
        status: teacher.status || 'Active',
        bio: teacher.bio || 'Not available in the database.',
      },
    };
  },

  /**
   * 2. Student Complete Profile (Identity, Academic, Attendance, Financials, Results, Parent)
   */
  async getStudentProfile(query: string) {
    let clean = (query || '').replace(/[.?!\s]+$/, '').trim();
    const extracted = extractStudentTargetName(clean);
    if (extracted && extracted.length >= 2) {
      clean = extracted;
    }
    if (!clean) {
      return { found: false, message: 'Please specify student name, admission number, or roll number.' };
    }

    const regex = safeRegex(clean);
    let students = await StudentModel.find({
      $or: [{ full_name: regex }, { roll_no: clean }, { admission_no: regex }],
    }).lean();

    if (students.length === 0) {
      const parts = clean.split(/\s+/).filter(p => p.length > 2 && !/^(?:show|tell|check|profile|record|student)$/i.test(p));
      if (parts.length > 0) {
        students = await StudentModel.find({
          $or: parts.map(p => ({ full_name: safeRegex(p) })),
        }).lean();
      }
    }

    if (students.length === 0) {
      return {
        found: false,
        message: `No matching record was found in the school database for query "${clean}".`,
      };
    }

    if (students.length > 1) {
      return {
        found: true,
        disambiguationRequired: true,
        candidates: students.map(s => ({
          id: s._id.toString(),
          name: s.full_name,
          father_name: s.father_name,
          class_name: s.class_name,
          roll_no: s.roll_no,
          admission_no: s.admission_no,
        })),
        message: `Found ${students.length} students matching "${clean}". Please choose the exact student:`,
      };
    }

    const student = students[0];
    const studentIdStr = student._id.toString();

    // 1. Attendance stats
    const attendances = await AttendanceModel.find({ student_id: studentIdStr }).sort({ date: -1 }).lean();
    const totalMarked = attendances.length;
    const presentCount = attendances.filter(a => a.status === 'Present').length;
    const absentCount = attendances.filter(a => a.status === 'Absent').length;
    const leaveCount = attendances.filter(a => a.status === 'Leave' || a.status === 'Late').length;
    const attendancePercentage = totalMarked > 0 ? Math.round((presentCount / totalMarked) * 100) : 100;
    const recentAbsents = attendances
      .filter(a => a.status === 'Absent')
      .slice(0, 5)
      .map(a => a.date);

    // 2. Fee stats
    const fees = await FeeModel.find({
      $or: [{ student_id: studentIdStr }, { student_name: safeRegex(student.full_name) }],
    }).lean();
    const totalFeeAmount = fees.reduce((acc, f) => acc + (f.total_amount || 0), 0);
    const totalPaidAmount = fees.reduce((acc, f) => acc + (f.paid_amount || 0), 0);
    const pendingFeeAmount = fees.reduce((acc, f) => acc + (f.pending_amount || 0), 0);
    const unpaidRecords = fees.filter(f => f.status !== 'Paid');

    // 3. Parent details (linked by student ID, admission number, name, or phone)
    const parent = await ParentModel.findOne({
      $or: [
        { linked_students: student.id },
        { linked_students: student.admission_no },
        { name: safeRegex(`^${student.father_name || ''}$`) },
        { name: safeRegex(student.father_name || '') },
      ],
    }).lean();

    // 4. Subjects & Exam Results
    const subjects = await SubjectModel.find({ class_name: safeRegex(student.class_name) }).lean();
    const results = await ResultModel.find({
      $or: [{ student_id: studentIdStr }, { student_name: safeRegex(student.full_name) }],
    }).lean();

    return {
      found: true,
      profile: {
        id: studentIdStr,
        admission_no: student.admission_no,
        roll_no: student.roll_no,
        full_name: student.full_name,
        father_name: student.father_name,
        dob: student.dob || 'Not available in the database.',
        gender: student.gender || 'Not available in the database.',
        class_name: student.class_name,
        section: student.section || 'A',
        contact_no: student.contact_no || 'Not available in the database.',
        emergency_contact: student.emergency_contact || 'Not available in the database.',
        address: student.address || 'Not available in the database.',
        admission_date: student.admission_date || 'Not available in the database.',
        academic_status: student.academic_status || 'Active',
        assigned_subjects: subjects.map(s => s.name),
        results: results.map(r => ({
          examTitle: r.exam_title,
          totalMarks: r.total_marks,
          obtainedMarks: r.obtained_marks,
          percentage: r.percentage,
          grade: r.overall_grade,
          remarks: r.remarks || 'Not available in the database.',
          subjects: r.subjects || [],
        })),
        attendance: {
          totalDays: totalMarked,
          presents: presentCount,
          absents: absentCount,
          leaves: leaveCount,
          percentage: attendancePercentage,
          statusLabel: attendancePercentage >= 75 ? 'Satisfactory' : 'Critical (Below 75%)',
          recentAbsentDates: recentAbsents,
        },
        fees: {
          totalBilled: totalFeeAmount,
          totalPaid: totalPaidAmount,
          pendingDue: pendingFeeAmount,
          status: pendingFeeAmount > 0 ? 'Dues Outstanding' : 'Fully Paid',
          unpaidCount: unpaidRecords.length,
          recentVouchers: unpaidRecords.map(u => ({
            month: u.fee_month,
            year: u.year,
            amount: u.pending_amount || u.total_amount,
            dueDate: u.due_date,
          })),
        },
        parent: parent
          ? {
              name: parent.name,
              father_name: parent.father_name || student.father_name,
              phone: parent.phone || 'Not available in the database.',
              email: parent.email || 'Not available in the database.',
              address: parent.address || student.address || 'Not available in the database.',
              occupation: parent.occupation || 'Not available in the database.',
            }
          : {
              name: student.father_name,
              father_name: student.father_name,
              phone: 'Not available in the database.',
              email: 'Not available in the database.',
              address: student.address || 'Not available in the database.',
              occupation: 'Not available in the database.',
            },
      },
    };
  },

  /**
   * 3. Specific Student Attendance
   */
  async getStudentAttendance(query: string) {
    const profileRes: any = await ControlledSchoolTools.getStudentProfile(query);
    if (!profileRes.found || profileRes.disambiguationRequired || !profileRes.profile) {
      return profileRes;
    }
    const p = profileRes.profile;
    return {
      found: true,
      studentId: p.id,
      studentName: p.full_name,
      className: p.class_name,
      rollNo: p.roll_no,
      attendance: p.attendance,
    };
  },

  /**
   * 4. Specific Student Fee Status
   */
  async getStudentFeeStatus(query: string) {
    const profileRes: any = await ControlledSchoolTools.getStudentProfile(query);
    if (!profileRes.found || profileRes.disambiguationRequired || !profileRes.profile) {
      return profileRes;
    }
    const p = profileRes.profile;
    return {
      found: true,
      studentId: p.id,
      studentName: p.full_name,
      className: p.class_name,
      rollNo: p.roll_no,
      fatherName: p.father_name,
      fees: p.fees,
      parentContact: p.parent?.phone || p.contact_no,
    };
  },

  /**
   * 5. Low Attendance Students (< threshold, default 75%, optional targetClass)
   */
  async getLowAttendanceStudents(threshold = 75, targetClass?: string) {
    const filter: any = { academic_status: 'Active' };
    if (targetClass) {
      const numMatch = targetClass.match(/\b(\d+)\b/);
      if (numMatch) {
        filter.class_name = new RegExp(numMatch[1], 'i');
      } else {
        filter.class_name = safeRegex(targetClass.replace(/class/i, '').trim());
      }
    }
    const allStudents = await StudentModel.find(filter).lean();
    const resultList: any[] = [];

    for (const student of allStudents) {
      const studentIdStr = student._id.toString();
      const records = await AttendanceModel.find({ student_id: studentIdStr }).lean();
      const total = records.length;
      if (total === 0) continue;

      const presents = records.filter(r => r.status === 'Present').length;
      const absents = records.filter(r => r.status === 'Absent').length;
      const pct = Math.round((presents / total) * 100);

      if (pct < threshold) {
        resultList.push({
          id: studentIdStr,
          name: student.full_name,
          father_name: student.father_name,
          class_name: student.class_name,
          roll_no: student.roll_no,
          phone: student.contact_no || 'Not available in the database.',
          percentage: pct,
          total_days: total,
          presents,
          absents,
        });
      }
    }

    resultList.sort((a, b) => a.percentage - b.percentage);

    return {
      threshold,
      targetClass: targetClass || undefined,
      count: resultList.length,
      students: resultList,
    };
  },

  /**
   * 6. Teachers Assigned to Class
   */
  async getTeachersByClass(className: string) {
    const cleanClass = (className || '').replace(/[.?!\s]+$/, '').trim();
    const numMatch = cleanClass.match(/\b(\d+)\b/);
    const regex = numMatch
      ? new RegExp(`(class|grade)?\\s*${escapeRegex(numMatch[1])}`, 'i')
      : safeRegex(cleanClass);

    const teachers = await TeacherModel.find({
      $or: [
        { classes: regex },
        { classes: { $elemMatch: { $regex: regex } } },
        { classes: safeRegex(cleanClass) },
      ],
      status: 'Active',
    }).lean();

    const subjects = await SubjectModel.find({
      class_name: regex,
    }).lean();

    return {
      className: cleanClass,
      teacherCount: teachers.length,
      teachers: teachers.map(t => ({
        id: t._id.toString(),
        name: t.name,
        subject: t.subject,
        qualification: t.qualification || 'Not available in the database.',
        phone: t.contact_no || 'Not available in the database.',
        email: t.email,
        assigned_classes: t.classes || [],
      })),
      subjectsTaught: subjects.map(s => ({
        subjectName: s.name,
        teacher: s.teacher_name,
        periodsPerWeek: s.weekly_periods || 0,
      })),
    };
  },

  /**
   * 7. Class Enrollment Count and Breakdown
   */
  async getClassEnrollment(className: string) {
    const cleanClass = (className || '').replace(/[.?!\s]+$/, '').trim();
    const numMatch = cleanClass.match(/\b(\d+)\b/);
    const regex = numMatch
      ? new RegExp(`(class|grade)?\\s*${escapeRegex(numMatch[1])}`, 'i')
      : safeRegex(cleanClass);

    const students = await StudentModel.find({
      class_name: regex,
      academic_status: 'Active',
    }).lean();

    const maleCount = students.filter(s => s.gender === 'Male').length;
    const femaleCount = students.filter(s => s.gender === 'Female').length;

    const sectionBreakdown: Record<string, number> = {};
    students.forEach(s => {
      const sec = s.section || 'A';
      sectionBreakdown[sec] = (sectionBreakdown[sec] || 0) + 1;
    });

    return {
      className: cleanClass,
      totalEnrolled: students.length,
      genderBreakdown: { male: maleCount, female: femaleCount },
      sectionBreakdown,
      students: students.map(s => ({
        id: s._id.toString(),
        roll_no: s.roll_no,
        name: s.full_name,
        father_name: s.father_name,
        section: s.section || 'A',
      })),
    };
  },

  /**
   * 8. Today's / Date-Specific Absent Students
   */
  async getTodayAbsentStudents(targetDate?: string) {
    const date = targetDate || getPakistanToday();

    // Never fall back to an older attendance date: that can falsely label a student
    // as absent today when today's attendance has not yet been entered.
    const records = await AttendanceModel.find({
      date,
      status: 'Absent',
    }).lean();

    const actualDate = date;

    const absentStudents: any[] = [];
    for (const r of records) {
      const student = await StudentModel.findById(r.student_id).lean();
      const parent = await ParentModel.findOne({
        $or: [...(student?.id ? [{ linked_students: student.id }] : []), ...(student?.admission_no ? [{ linked_students: student.admission_no }] : [])],
      }).lean();
      absentStudents.push({
        id: r.student_id,
        name: r.student_name,
        class_name: r.class_name,
        section: r.section || 'A',
        father_name: student?.father_name || 'Not available in the database.',
        phone: parent?.phone || 'Not available in the database.',
        parentUserId: parent?.user_id || '',
        parentName: parent?.name || student?.father_name || 'Parent/Guardian',
        status: r.status,
        remarks: r.remarks || 'No reason provided',
      });
    }

    return {
      date: actualDate,
      count: absentStudents.length,
      absents: absentStudents,
    };
  },

  /**
   * 9. Students with Unpaid Fees
   */
  async getStudentsWithUnpaidFees() {
    const unpaidFees = await FeeModel.find({
      status: { $in: ['Unpaid', 'Partial', 'Overdue'] },
    }).lean();

    const grouped: Record<string, any> = {};
    for (const f of unpaidFees) {
      if (!grouped[f.student_id]) {
        grouped[f.student_id] = {
          studentId: f.student_id,
          studentName: f.student_name,
          className: f.class_name,
          totalDue: 0,
          vouchers: [],
        };
      }
      const due = f.pending_amount > 0 ? f.pending_amount : f.total_amount - (f.paid_amount || 0);
      grouped[f.student_id].totalDue += due;
      grouped[f.student_id].vouchers.push({
        month: f.fee_month,
        year: f.year,
        amount: due,
        dueDate: f.due_date,
      });
    }

    const studentList: any[] = [];
    for (const sid of Object.keys(grouped)) {
      const item = grouped[sid];
      const student = await StudentModel.findById(sid).lean();
      const parent = await ParentModel.findOne({
        $or: [...(student?.id ? [{ linked_students: student.id }] : []), ...(student?.admission_no ? [{ linked_students: student.admission_no }] : [])],
      }).lean();
      studentList.push({
        ...item,
        id: sid,
        fatherName: student?.father_name || 'Not available in the database.',
        phone: parent?.phone || 'Not available in the database.',
        parentUserId: parent?.user_id || '',
        parentName: parent?.name || student?.father_name || 'Parent/Guardian',
        rollNo: student?.roll_no || 'N/A',
      });
    }

    studentList.sort((a, b) => b.totalDue - a.totalDue);
    const grandTotalDue = studentList.reduce((acc, s) => acc + s.totalDue, 0);

    return {
      count: studentList.length,
      grandTotalDue,
      students: studentList,
    };
  },

  /**
   * 10. Student Parents Info
   */
  async getStudentParents(query: string) {
    const profileRes: any = await ControlledSchoolTools.getStudentProfile(query);
    if (!profileRes.found || profileRes.disambiguationRequired || !profileRes.profile) {
      return profileRes;
    }
    const p = profileRes.profile;
    return {
      found: true,
      studentName: p.full_name,
      className: p.class_name,
      rollNo: p.roll_no,
      fatherName: p.father_name,
      parentDetails: p.parent,
    };
  },

  /**
   * 11. Teacher Assigned Subjects
   */
  async getTeacherAssignedSubjects(query: string) {
    const teacherRes: any = await ControlledSchoolTools.getTeacherRecord(query);
    if (!teacherRes.found || teacherRes.disambiguationRequired || !teacherRes.teacher) {
      return teacherRes;
    }
    const t = teacherRes.teacher;
    return {
      found: true,
      teacherName: t.name,
      primarySubject: t.subject,
      classes: t.classes,
      assignedSubjects: t.assigned_subjects,
    };
  },

  /**
   * 12. Recent / Date-Aware Admissions
   */
  async getRecentAdmissions(dateExpr?: string) {
    const dateRange = parseNaturalDateRange(dateExpr || 'this month');
    const query: any = {};
    if (dateRange.startDate && dateRange.endDate) {
      query.created_at = { $gte: dateRange.startDate, $lte: dateRange.endDate };
    }

    let admissions = await AdmissionModel.find(query).sort({ created_at: -1 }).lean();
    if (admissions.length === 0) {
      admissions = await AdmissionModel.find().sort({ created_at: -1 }).limit(10).lean();
    }

    return {
      period: dateRange.label,
      totalCount: admissions.length,
      pendingCount: admissions.filter(a => ['Submitted', 'Under Review', 'Documents Incomplete'].includes(a.status)).length,
      approvedCount: admissions.filter(a => a.status === 'Approved').length,
      admissions: admissions.map(a => ({
        applicationNo: a.application_no,
        studentName: a.student_name,
        fatherName: a.father_name,
        classApplying: a.class_applying,
        status: a.status,
        parentPhone: a.parent_phone,
        appliedDate: a.created_at ? new Date(a.created_at).toISOString().split('T')[0] : 'Recent',
      })),
    };
  },

  // ==========================================
  // MULTI-TOOL COMBINATIONS & AGGREGATIONS
  // ==========================================

  /**
   * MULTI-TOOL: Intersection of Students with Low Attendance (< 75%) AND Unpaid Fees
   * Matches strictly on stable student ObjectId strings.
   */
  async getStudentsWithLowAttendanceAndUnpaidFees(threshold = 75) {
    const lowAtt = await ControlledSchoolTools.getLowAttendanceStudents(threshold);
    const unpaid = await ControlledSchoolTools.getStudentsWithUnpaidFees();

    // Map unpaid students by stable studentId
    const unpaidMap = new Map<string, any>();
    for (const u of unpaid.students) {
      unpaidMap.set(u.studentId, u);
    }

    // Intersect by stable ID
    const combinedList: any[] = [];
    for (const st of lowAtt.students) {
      if (unpaidMap.has(st.id)) {
        const u = unpaidMap.get(st.id);
        const parent = await ParentModel.findOne({
          $or: [{ linked_students: st.id }, { father_name: safeRegex(st.father_name) }],
        }).lean();

        combinedList.push({
          id: st.id,
          name: st.name,
          father_name: st.father_name,
          class_name: st.class_name,
          roll_no: st.roll_no,
          attendance_percentage: st.percentage,
          total_absents: st.absents,
          total_days: st.total_days,
          pending_fee: u.totalDue,
          vouchers_count: u.vouchers?.length || 1,
          parent_phone: parent?.phone || st.phone || 'Not available in the database.',
        });
      }
    }

    return {
      threshold,
      count: combinedList.length,
      students: combinedList,
    };
  },

  /**
   * MULTI-TOOL: Parent Warning List for Low Attendance Students
   * Resolves Student + Attendance + Parent Document Contact
   */
  async getParentWarningList(threshold = 75) {
    const lowAtt = await ControlledSchoolTools.getLowAttendanceStudents(threshold);
    const warningList: any[] = [];

    for (const st of lowAtt.students) {
      const parent = await ParentModel.findOne({
        $or: [{ linked_students: st.id }, { father_name: safeRegex(st.father_name) }],
      }).lean();

      warningList.push({
        id: st.id,
        student_name: st.name,
        father_name: st.father_name,
        class_name: st.class_name,
        roll_no: st.roll_no,
        attendance_percentage: st.percentage,
        absent_days: st.absents,
        parent_name: parent?.name || st.father_name,
        parent_phone: parent?.phone || st.phone || 'Not available in the database.',
        parent_address: parent?.address || 'Not available in the database.',
      });
    }

    return {
      threshold,
      count: warningList.length,
      warningList,
    };
  },

  /**
   * MULTI-TOOL: Parents of all Students with Unpaid Fees
   */
  async getUnpaidFeeParentsList() {
    const feeData = await ControlledSchoolTools.getStudentsWithUnpaidFees();
    const parentList: any[] = [];

    for (const st of feeData.students) {
      const parent = await ParentModel.findOne({
        $or: [{ linked_students: st.id }, { father_name: safeRegex(st.fatherName) }],
      }).lean();

      parentList.push({
        id: st.id,
        student_name: st.studentName,
        father_name: st.fatherName,
        class_name: st.className,
        roll_no: st.rollNo,
        pending_fee: st.totalDue,
        parent_name: parent?.name || st.fatherName,
        parent_phone: parent?.phone || st.phone || 'Not available in the database.',
      });
    }

    return {
      count: parentList.length,
      grandTotalDue: feeData.grandTotalDue,
      parentList,
    };
  },

  /**
   * MULTI-TOOL: Class Absence Rankings (Classes with Highest Number of Absences)
   */
  async getClassAbsenceRankings() {
    const classSummary = await AttendanceModel.aggregate([
      {
        $group: {
          _id: '$class_name',
          totalRecords: { $sum: 1 },
          presents: {
            $sum: { $cond: [{ $eq: ['$status', 'Present'] }, 1, 0] },
          },
          absents: {
            $sum: { $cond: [{ $in: ['$status', ['Absent', 'Leave']] }, 1, 0] },
          },
        },
      },
      {
        $project: {
          className: '$_id',
          totalRecords: 1,
          presents: 1,
          absents: 1,
          attendanceRate: {
            $cond: [
              { $gt: ['$totalRecords', 0] },
              { $round: [{ $multiply: [{ $divide: ['$presents', '$totalRecords'] }, 100] }, 1] },
              100,
            ],
          },
        },
      },
      { $sort: { absents: -1, attendanceRate: 1 } },
    ]);

    return {
      classesCount: classSummary.length,
      rankings: classSummary,
    };
  },

  // ==========================================
  // SCHOOL-WIDE REPORT AGGREGATIONS
  // ==========================================

  /**
   * Report 1: Comprehensive School Overview
   */
  async getSchoolOverview() {
    const totalStudents = await StudentModel.countDocuments({ academic_status: 'Active' });
    const totalTeachers = await TeacherModel.countDocuments({ status: 'Active' });
    const totalClasses = await ClassModel.countDocuments();

    // Today's attendance
    const todayStr = getPakistanToday();
    const attRecords = await AttendanceModel.find({ date: todayStr }).lean();
    const todayTotal = attRecords.length;
    const todayPresent = attRecords.filter(a => a.status === 'Present').length;
    const todayRate = todayTotal > 0 ? Math.round((todayPresent / todayTotal) * 100) : 100;

    // Fee collections
    const feeRecords = await FeeModel.find().lean();
    const totalCollected = feeRecords.reduce((sum, f) => sum + (f.paid_amount || 0), 0);
    const totalPending = feeRecords.reduce((sum, f) => sum + (f.pending_amount || 0), 0);

    // Admissions
    const pendingAdmissions = await AdmissionModel.countDocuments({
      status: { $in: ['Submitted', 'Under Review', 'Documents Incomplete'] },
    });
    const approvedAdmissions = await AdmissionModel.countDocuments({ status: 'Approved' });

    return {
      totalStudents,
      totalTeachers,
      totalClasses,
      attendanceRate: todayRate,
      todayMarked: todayTotal,
      todayPresent,
      totalCollectedFee: totalCollected,
      totalPendingFee: totalPending,
      pendingAdmissions,
      approvedAdmissions,
    };
  },

  /**
   * Report 2: Today Attendance Summary with class-by-class metrics
   */
  async getTodayAttendanceSummary(targetDate?: string) {
    const todayStr = targetDate || getPakistanToday();
    const totalStudents = await StudentModel.countDocuments({ academic_status: 'Active' });
    const todayRecords = await AttendanceModel.find({ date: todayStr }).lean();
    const totalMarked = todayRecords.length;
    const presents = todayRecords.filter(r => r.status === 'Present').length;
    const absents = todayRecords.filter(r => r.status === 'Absent').length;
    const leaves = todayRecords.filter(r => r.status === 'Leave' || r.status === 'Late').length;
    const overallRate = totalMarked > 0 ? Math.round((presents / totalMarked) * 100) : 0;

    const classes = await ClassModel.find().lean();
    const classBreakdown: any[] = [];

    for (const c of classes) {
      const classStudents = await StudentModel.find({
        class_name: safeRegex(c.name),
        academic_status: 'Active',
      }).lean();
      const studentIds = classStudents.map(s => s._id.toString());
      const classAtt = todayRecords.filter(r => studentIds.includes(r.student_id));
      const cPresents = classAtt.filter(r => r.status === 'Present').length;
      const cAbsents = classAtt.filter(r => r.status === 'Absent').length;
      const cLeaves = classAtt.filter(r => r.status === 'Leave' || r.status === 'Late').length;
      const cRate = classAtt.length > 0 ? Math.round((cPresents / classAtt.length) * 100) : 0;

      if (classStudents.length > 0 || classAtt.length > 0) {
        classBreakdown.push({
          className: c.name,
          enrolled: classStudents.length,
          marked: classAtt.length,
          presents: cPresents,
          absents: cAbsents,
          leaves: cLeaves,
          rate: cRate,
        });
      }
    }

    return {
      date: todayStr,
      totalStudents,
      totalMarked,
      presents,
      absents,
      leaves,
      overallRate,
      classBreakdown,
    };
  },

  /**
   * Report 2b: Class Attendance Summary
   */
  async getClassAttendanceSummary() {
    return ControlledSchoolTools.getClassAbsenceRankings();
  },

  /**
   * Report 3: Attendance Trend (Last 7 days)
   */
  async getAttendanceTrend(days = 7) {
    const trend = await AttendanceModel.aggregate([
      {
        $group: {
          _id: '$date',
          total: { $sum: 1 },
          present: { $sum: { $cond: [{ $eq: ['$status', 'Present'] }, 1, 0] } },
          absent: { $sum: { $cond: [{ $in: ['$status', ['Absent', 'Leave']] }, 1, 0] } },
        },
      },
      {
        $project: {
          date: '$_id',
          total: 1,
          present: 1,
          absent: 1,
          rate: {
            $round: [{ $multiply: [{ $divide: ['$present', '$total'] }, 100] }, 1],
          },
        },
      },
      { $sort: { date: -1 } },
      { $limit: days },
    ]);

    return {
      days,
      trend: trend.reverse(),
    };
  },

  /**
   * Report 4: Fee Financial Summary
   */
  async getFeeSummary() {
    const feeData = await FeeModel.aggregate([
      {
        $group: {
          _id: null,
          totalBilled: { $sum: '$total_amount' },
          totalPaid: { $sum: '$paid_amount' },
          totalPending: { $sum: '$pending_amount' },
          voucherCount: { $sum: 1 },
          unpaidCount: { $sum: { $cond: [{ $eq: ['$status', 'Unpaid'] }, 1, 0] } },
          partialCount: { $sum: { $cond: [{ $eq: ['$status', 'Partial'] }, 1, 0] } },
          paidCount: { $sum: { $cond: [{ $eq: ['$status', 'Paid'] }, 1, 0] } },
        },
      },
    ]);

    const result = feeData[0] || {
      totalBilled: 0,
      totalPaid: 0,
      totalPending: 0,
      voucherCount: 0,
      unpaidCount: 0,
      partialCount: 0,
      paidCount: 0,
    };

    const collectionRate = result.totalBilled > 0
      ? Math.round((result.totalPaid / result.totalBilled) * 100)
      : 100;

    return {
      ...result,
      collectionRate,
    };
  },

  /**
   * Report 5: Fee Defaulters by Class
   */
  async getFeeDefaultersByClass() {
    const classDefaulters = await FeeModel.aggregate([
      { $match: { status: { $in: ['Unpaid', 'Partial', 'Overdue'] } } },
      {
        $group: {
          _id: '$class_name',
          totalDue: { $sum: '$pending_amount' },
          defaulterCount: { $sum: 1 },
        },
      },
      {
        $project: {
          className: '$_id',
          totalDue: 1,
          defaulterCount: 1,
        },
      },
      { $sort: { totalDue: -1 } },
    ]);

    return {
      classesCount: classDefaulters.length,
      defaultersByClass: classDefaulters,
    };
  },

  /**
   * Report 6: Student Count by Class
   */
  async getStudentCountByClass() {
    const counts = await StudentModel.aggregate([
      { $match: { academic_status: 'Active' } },
      {
        $group: {
          _id: '$class_name',
          total: { $sum: 1 },
          male: { $sum: { $cond: [{ $eq: ['$gender', 'Male'] }, 1, 0] } },
          female: { $sum: { $cond: [{ $eq: ['$gender', 'Female'] }, 1, 0] } },
        },
      },
      {
        $project: {
          className: '$_id',
          total: 1,
          male: 1,
          female: 1,
        },
      },
      { $sort: { total: -1 } },
    ]);

    const totalStudents = counts.reduce((acc, c) => acc + c.total, 0);

    return {
      totalStudents,
      classes: counts,
    };
  },

  /**
   * Report 7: Teacher Count by Subject
   */
  async getTeacherCountBySubject() {
    const subjectDistribution = await TeacherModel.aggregate([
      { $match: { status: 'Active' } },
      {
        $group: {
          _id: '$subject',
          count: { $sum: 1 },
          teachers: { $push: '$name' },
        },
      },
      {
        $project: {
          subject: '$_id',
          count: 1,
          teachers: 1,
        },
      },
      { $sort: { count: -1 } },
    ]);

    return {
      totalSubjects: subjectDistribution.length,
      subjects: subjectDistribution,
    };
  },

  /**
   * Report 8: Exam Performance Summary
   */
  async getExamPerformanceSummary() {
    const results = await ResultModel.find().lean();
    if (results.length === 0) {
      return {
        totalExamined: 0,
        averagePercentage: 0,
        topScorers: [],
        message: 'No published examination results found in MongoDB Atlas.',
      };
    }

    const totalPercentage = results.reduce((acc, r) => acc + (r.percentage || 0), 0);
    const avg = Math.round((totalPercentage / results.length) * 10) / 10;

    const topScorers = [...results]
      .sort((a, b) => (b.percentage || 0) - (a.percentage || 0))
      .slice(0, 5)
      .map(r => ({
        studentName: r.student_name,
        className: r.class_name,
        percentage: r.percentage,
        grade: r.overall_grade,
        examTitle: r.exam_title,
      }));

    return {
      totalExamined: results.length,
      averagePercentage: avg,
      topScorers,
    };
  },

  /**
   * Report 9: Recent Administrative Activity (Audit Logs)
   */
  async getRecentAdministrativeActivity(limit = 10) {
    const logs = await AuditLogModel.find()
      .sort({ created_at: -1 })
      .limit(limit)
      .lean();

    return {
      count: logs.length,
      activities: logs.map(l => ({
        action: l.action,
        adminUser: l.user_name,
        role: l.user_role,
        targetType: l.target_type,
        details: l.details,
        timestamp: l.timestamp,
      })),
    };
  },

  /**
   * Draft Fee Reminder Action
   */
  async draftFeeReminders() {
    const unpaidData = await ControlledSchoolTools.getStudentsWithUnpaidFees();
    const draftUrdu = `محترم والدین!\nشوان سکول اینڈ کالج، پہاڑ پور، ڈیرہ اسماعیل خان کی جانب سے مطلع کیا جاتا ہے کہ آپ کے بچے کی واجب الادا فیس زیر التواء ہے۔ برائے مہربانی سکول آفس یا آن لائن اکاؤنٹ پر فیس جلد از جلد جمع کرائیں۔\nشکریہ - ایڈمنسٹریشن شوان سکول اینڈ کالج\nبراہ کرم ادائیگی کی تصدیق کے لیے اسکول آفس سے رابطہ کریں`;

    return {
      unpaidStudentCount: unpaidData.count,
      totalOutstanding: unpaidData.grandTotalDue,
      students: unpaidData.students.slice(0, 5),
      draftUrdu,
      draftEnglish: `Dear Respected Parent,\nThis is a gentle reminder from Shawan School and College, Paharpur, D.I. Khan that tuition fee dues are currently outstanding. Please deposit the pending voucher at the school accounts office.\nThank you,\nAdministration Shawan School & College`,
      actionReady: true,
      actionType: 'SEND_FEE_REMINDER_SMS',
    };
  },

  /**
   * Prepare Sensitive SMS Action (Rule 10 & 11)
   */
  async prepareSmsAction(type: 'ABSENT_ALERT' | 'FEE_REMINDER' | 'CUSTOM', customMessage?: string) {
    if (type === 'ABSENT_ALERT') {
      const absentData = await ControlledSchoolTools.getTodayAbsentStudents(getPakistanToday());
      const recipients = absentData.absents
        .filter(a => a.phone && a.phone !== 'Not available in the database.' && a.phone !== 'N/A')
        .map(a => ({
          studentId: a.id,
          studentName: a.name,
          className: a.class_name,
          phone: a.phone,
          parentUserId: a.parentUserId || '',
        }));

      const messageText = `محترم والدین! آپ کا بچہ آج شوان سکول سے غیر حاضر ہے۔ براہ کرم وجہ کی اطلاع دیں۔ شوان سکول پہاڑ پور۔`;

      return {
        requiresConfirmation: true,
        pendingAction: {
          actionType: 'SEND_SMS_ABSENT',
          title: `Send Absent Alert SMS (${recipients.length} Parents)`,
          description: `This will prepare dispatch of automated notifications to parents of ${recipients.length} absent students for ${absentData.date}.`,
          payload: {
            recipients,
            date: absentData.date,
            message: messageText,
          },
          recipientCount: recipients.length,
          previewText: messageText,
        },
      };
    } else if (type === 'FEE_REMINDER') {
      const feeData = await ControlledSchoolTools.getStudentsWithUnpaidFees();
      const recipients = feeData.students
        .filter(s => s.phone && s.phone !== 'Not available in the database.' && s.phone !== 'N/A')
        .map(s => ({
          studentId: s.id,
          studentName: s.studentName,
          className: s.className,
          phone: s.phone,
          parentUserId: s.parentUserId || '',
          dueAmount: s.totalDue,
        }));

      const messageText = `محترم والدین! شوان سکول کی واجب الادا فیس جلد جمع کرائیں۔ شکریہ - شوان سکول اینڈ کالج پہاڑ پور۔`;

      return {
        requiresConfirmation: true,
        pendingAction: {
          actionType: 'SEND_SMS_FEES',
          title: `Send Fee Reminder SMS (${recipients.length} Parents)`,
          description: `This will dispatch notifications to parents of ${recipients.length} students with outstanding fees totaling Rs ${feeData.grandTotalDue.toLocaleString()}.`,
          payload: {
            recipients,
            grandTotalDue: feeData.grandTotalDue,
            message: messageText,
          },
          recipientCount: recipients.length,
          previewText: messageText,
        },
      };
    } else {
      return {
        requiresConfirmation: true,
        pendingAction: {
          actionType: 'SEND_SMS_CUSTOM',
          title: 'Send Custom Broadcast Notification',
          description: 'Dispatch custom administrative notification to recipients.',
          payload: { message: customMessage || '' },
          recipientCount: 1,
          previewText: customMessage || '',
        },
      };
    }
  },

  /**
   * Execute Confirmed Action (Rule 10 & 11)
   */
  async executeConfirmedAction(
    actionType: string,
    payload: any,
    confirmed: boolean,
    context: AdminAiQueryContext
  ) {
    if (!confirmed) throw new Error('Action aborted: Explicit admin confirmation is mandatory to execute sensitive actions.');

    const allowedActions = new Set(['SEND_SMS_ABSENT', 'SEND_SMS_FEES', 'SEND_SMS_CUSTOM']);
    if (!allowedActions.has(actionType)) throw new Error('Unsupported administrative action.');

    const recipients = Array.isArray(payload?.recipients) ? payload.recipients : [];
    const message = typeof payload?.message === 'string' ? payload.message.trim() : '';
    if (!message) throw new Error('A non-empty message is required.');
    if (!recipients.length) throw new Error('No valid SMS recipients were supplied.');
    if (recipients.length > 500) throw new Error('The notification batch is too large. Maximum 500 recipients per confirmed action.');

    const sanitizedRecipients = recipients
      .filter((r: any) => r && typeof r.phone === 'string' && r.phone.trim())
      .map((r: any) => ({
        studentId: typeof r.studentId === 'string' ? r.studentId : '',
        studentName: typeof r.studentName === 'string' ? r.studentName.slice(0, 150) : 'Student',
        className: typeof r.className === 'string' ? r.className.slice(0, 100) : '',
        phone: r.phone.trim().slice(0, 40),
        parentUserId: typeof r.parentUserId === 'string' ? r.parentUserId : '',
        dueAmount: typeof r.dueAmount === 'number' ? r.dueAmount : undefined,
      }));

    // For school-generated absent/fee SMS, never trust a browser-supplied phone number.
    // Re-resolve the recipient from the current MongoDB Parent record linked to the student.
    if (actionType === 'SEND_SMS_ABSENT' || actionType === 'SEND_SMS_FEES') {
      for (const recipient of sanitizedRecipients) {
        if (!recipient.studentId) throw new Error('A server-verified studentId is required for this SMS action.');
        const student = await StudentModel.findById(recipient.studentId).lean();
        if (!student) throw new Error(`Student record not found for ${recipient.studentName}.`);
        const parent = await ParentModel.findOne({
          $or: [...(student.id ? [{ linked_students: student.id }] : []), ...(student.admission_no ? [{ linked_students: student.admission_no }] : [])],
        }).lean();
        if (!parent?.phone) throw new Error(`No verified parent/guardian mobile number is available for ${student.full_name}.`);
        recipient.phone = parent.phone.trim().slice(0, 40);
        recipient.parentUserId = parent.user_id || '';
      }
    }

    const config = getSmsConfigStatus();
    if (!config.configured) {
      const auditId = await recordAuditLog(context, `AI_ACTION_BLOCKED_${actionType}`, 'SMS_GATEWAY', `Admin confirmed ${actionType}, but SMS provider is not configured. No cellular SMS was attempted.`);
      return { success: false, providerConfigured: false, provider: config.provider, dispatchedCount: 0, failedCount: sanitizedRecipients.length, attemptedCount: sanitizedRecipients.length, message: 'SMS provider is not configured. No cellular SMS was sent. Configure the SMS provider in the project root .env and try again.', auditLogId: auditId };
    }

    let dispatchedCount = 0;
    let failedCount = 0;
    const deliveryResults: any[] = [];

    for (const recipient of sanitizedRecipients) {
      const result = await sendSms(recipient.phone, message);
      const status = result.success ? 'SENT' : 'FAILED';
      if (result.success) dispatchedCount++; else failedCount++;
      deliveryResults.push({ phone: recipient.phone, studentName: recipient.studentName, status, provider: result.provider, providerMessageId: result.messageId || '', failureReason: result.error || '' });
      await NotificationModel.create({ user_id: recipient.parentUserId || '', role: 'parent', title: `Administrative SMS: ${actionType}`, message, phone: recipient.phone, deliveryStatus: status, provider: result.provider, providerMessageId: result.messageId || '', failureReason: result.error || '', read: false });
    }

    const auditId = await recordAuditLog(context, `AI_ACTION_EXECUTED_${actionType}`, 'SMS_GATEWAY', `SMS action completed using ${config.provider}. Sent: ${dispatchedCount}. Failed: ${failedCount}.`);

    return { success: failedCount === 0, providerConfigured: true, provider: config.provider, dispatchedCount, failedCount, attemptedCount: sanitizedRecipients.length, deliveryResults, message: failedCount === 0 ? `SMS dispatch completed successfully. ${dispatchedCount} SMS message(s) were accepted by the provider.` : `SMS dispatch completed with partial failure. ${dispatchedCount} SMS message(s) were accepted and ${failedCount} failed.`, auditLogId: auditId };
  },
};

// ==========================================
// SEMANTIC INTENT DISPATCHER & MULTI-TOOL RESOLVER
// ==========================================

export async function processAdminAiQuery(
  rawPrompt: string,
  context: AdminAiQueryContext
): Promise<AiResponseResult> {
  const prompt = (rawPrompt || '').trim();
  if (!prompt) {
    return {
      text: 'Hello! I am the Shawan School and College Admin AI Assistant. How can I assist you with school records today?',
    };
  }

  const pLower = prompt.toLowerCase();

  // ----------------------------------------------------
  // MULTI-TOOL 1: Students with attendance < 75% AND unpaid fees
  // ----------------------------------------------------
  if (
    (pLower.includes('below 75') || pLower.includes('low attendance')) &&
    (pLower.includes('unpaid') || pLower.includes('fee')) &&
    (pLower.includes('and') || pLower.includes('both') || pLower.includes('together'))
  ) {
    const combinedData = await ControlledSchoolTools.getStudentsWithLowAttendanceAndUnpaidFees(75);
    const auditId = await recordAuditLog(
      context,
      'AI_QUERY_MULTI_TOOL_LOW_ATTENDANCE_AND_FEES',
      'STUDENT',
      `Found ${combinedData.count} students with both attendance below 75% and unpaid fees.`
    );

    if (combinedData.count === 0) {
      return {
        text: `✅ **No Critical Overlaps:** There are currently no students who have **both** attendance below 75% and unpaid fees in MongoDB Atlas.`,
        toolUsed: 'getStudentsWithLowAttendanceAndUnpaidFees',
        data: combinedData,
        auditLogId: auditId,
      };
    }

    const rows = combinedData.students
      .map(
        s =>
          `| **${s.roll_no}** | **${s.name}** | ${s.class_name} | **${s.attendance_percentage}%** (${s.total_absents} absents) | **PKR ${s.pending_fee.toLocaleString()}** | ${s.parent_phone} |`
      )
      .join('\n');

    return {
      text: `### ⚠️ Critical Students: Low Attendance (< 75%) AND Unpaid Fees\n\nIdentified **${combinedData.count}** student(s) matching both criteria via stable database ID matching:\n\n| Roll | Student Name | Class | Attendance % | Pending Dues | Parent Mobile |\n|---|---|---|---|---|---|\n${rows}\n\n*Combined multi-tool analysis verified live from MongoDB Atlas.*`,
      toolUsed: 'getStudentsWithLowAttendanceAndUnpaidFees',
      data: combinedData,
      auditLogId: auditId,
    };
  }

  // ----------------------------------------------------
  // MULTI-TOOL 2: Parent warning list for low attendance students
  // ----------------------------------------------------
  if (
    (pLower.includes('parent') || pLower.includes('warning list')) &&
    (pLower.includes('below 75') || pLower.includes('low attendance'))
  ) {
    const warningData = await ControlledSchoolTools.getParentWarningList(75);
    const auditId = await recordAuditLog(
      context,
      'AI_QUERY_PARENT_WARNING_LIST',
      'PARENT',
      `Generated warning list for ${warningData.count} parents of low-attendance students.`
    );

    if (warningData.count === 0) {
      return {
        text: `✅ **All Satisfactory:** No students have attendance below 75%. No parent warning notices needed.`,
        toolUsed: 'getParentWarningList',
        data: warningData,
        auditLogId: auditId,
      };
    }

    const rows = warningData.warningList
      .map(
        w =>
          `| **${w.student_name}** | ${w.class_name} (#${w.roll_no}) | **${w.attendance_percentage}%** | ${w.parent_name} | **${w.parent_phone}** | ${w.parent_address} |`
      )
      .join('\n');

    return {
      text: `### 📋 Parent Warning Roster: Students Below 75% Attendance\n\nFound **${warningData.count}** student(s) requiring immediate parental notification:\n\n| Student Name | Class & Roll | Attendance % | Father / Guardian | Mobile Phone | Residence |\n|---|---|---|---|---|---|\n${rows}\n\n*Action Ready: You can request "Send SMS alert to absent students" to trigger the verified notification dialog.*`,
      toolUsed: 'getParentWarningList',
      data: warningData,
      auditLogId: auditId,
    };
  }

  // ----------------------------------------------------
  // MULTI-TOOL 3: Parents of all students with unpaid fees
  // ----------------------------------------------------
  if (
    (pLower.includes('parents of') || pLower.includes('find the parents') || pLower.includes('parent contact')) &&
    (pLower.includes('unpaid') || pLower.includes('fee'))
  ) {
    const parentFeeData = await ControlledSchoolTools.getUnpaidFeeParentsList();
    const auditId = await recordAuditLog(
      context,
      'AI_QUERY_UNPAID_FEE_PARENTS',
      'PARENT',
      `Found ${parentFeeData.count} parents of fee defaulters.`
    );

    if (parentFeeData.count === 0) {
      return {
        text: `✅ **All Fees Cleared:** There are no unpaid fee vouchers in MongoDB Atlas.`,
        toolUsed: 'getUnpaidFeeParentsList',
        data: parentFeeData,
        auditLogId: auditId,
      };
    }

    const rows = parentFeeData.parentList
      .map(
        p =>
          `| **${p.student_name}** | ${p.class_name} (#${p.roll_no}) | **PKR ${p.pending_fee.toLocaleString()}** | ${p.parent_name} | **${p.parent_phone}** |`
      )
      .join('\n');

    return {
      text: `### 💳 Parent Contact Directory: Students with Outstanding Fees\n\nTotal **${parentFeeData.count}** student(s) with pending dues totaling **PKR ${parentFeeData.grandTotalDue.toLocaleString()}**:\n\n| Student Name | Class & Roll | Total Due | Parent / Guardian | Mobile Phone |\n|---|---|---|---|---|\n${rows}`,
      toolUsed: 'getUnpaidFeeParentsList',
      data: parentFeeData,
      auditLogId: auditId,
    };
  }

  // ----------------------------------------------------
  // MULTI-TOOL 4: Combined Student Dossier (Attendance + Fees + Results + Parents)
  // ----------------------------------------------------
  if (
    (pLower.includes('attendance') && pLower.includes('fee')) ||
    (pLower.includes('results') && (pLower.includes('parent') || pLower.includes('attendance'))) ||
    pLower.includes('together')
  ) {
    const cleanStudent = extractStudentTargetName(prompt);
    if (!cleanStudent) {
      return { text: 'Please provide the student name, admission number, roll number, or another unique student identifier.', toolUsed: 'getStudentProfile' };
    }
    const studentRes: any = await ControlledSchoolTools.getStudentProfile(cleanStudent);
    const auditId = await recordAuditLog(
      context,
      'AI_QUERY_MULTI_TOOL_STUDENT_COMBINED',
      'STUDENT',
      `Queried combined attendance, fees, results, and parents for ${cleanStudent}.`
    );

    if (!studentRes.found || !studentRes.profile) {
      return {
        text: studentRes.message || 'No matching record was found in the school database.',
        toolUsed: 'getStudentProfile',
        auditLogId: auditId,
      };
    }
    if (studentRes.disambiguationRequired) {
      return {
        text: studentRes.message,
        toolUsed: 'getStudentProfile',
        disambiguationRequired: true,
        candidates: studentRes.candidates,
        auditLogId: auditId,
      };
    }

    const s = studentRes.profile;
    const resultRows = s.results?.length
      ? s.results.map((r: any) => `* **${r.examTitle}:** ${r.obtainedMarks}/${r.totalMarks} (${r.percentage}%) - Grade \`${r.grade}\` - *${r.remarks}*`).join('\n')
      : '* No examination records available in the database.';

    return {
      text: `### 🎓 Comprehensive Student Record: ${s.full_name}\n\n#### 👤 Identity & Enrollment\n* **Student ID / Admission:** \`${s.admission_no}\` | **Roll No:** **${s.roll_no}**\n* **Full Name:** **${s.full_name}**\n* **Father / Guardian:** ${s.father_name}\n* **Class & Section:** **${s.class_name}** (Section ${s.section})\n* **Academic Status:** \`${s.academic_status}\`\n* **Admission Date:** ${s.admission_date}\n\n#### 📊 Attendance History\n* **Attendance Rate:** **${s.attendance.percentage}%** (${s.attendance.statusLabel})\n* **Session Breakdown:** ${s.attendance.presents} Present / ${s.attendance.absents} Absent / ${s.attendance.totalDays} Total Recorded\n${s.attendance.recentAbsentDates?.length ? `* **Recent Absence Dates:** ${s.attendance.recentAbsentDates.join(', ')}` : ''}\n\n#### 💳 Fee & Account Balance\n* **Outstanding Balance:** **PKR ${s.fees.pendingDue.toLocaleString()}** (\`${s.fees.status}\`)\n* **Session Billed:** PKR ${s.fees.totalBilled.toLocaleString()} | **Paid:** PKR ${s.fees.totalPaid.toLocaleString()}\n\n#### 🏆 Examination Performance\n${resultRows}\n\n#### 👨‍👩‍👦 Parent / Guardian Details\n* **Parent Name:** ${s.parent?.name || s.father_name}\n* **Mobile Phone:** **${s.parent?.phone || 'Not available in the database.'}**\n* **Email Address:** ${s.parent?.email || 'Not available in the database.'}\n* **Address:** ${s.parent?.address || s.address || 'Not available in the database.'}\n* **Occupation:** ${s.parent?.occupation || 'Not available in the database.'}`,
      toolUsed: 'getStudentProfileCombined',
      data: studentRes,
      auditLogId: auditId,
    };
  }

  // ----------------------------------------------------
  // REPORT 1: School Overview
  // ----------------------------------------------------
  if (
    pLower.includes('school overview') ||
    pLower.includes('school statistics') ||
    pLower.includes('school summary') ||
    pLower.includes('kpis') ||
    pLower.includes('school dashboard')
  ) {
    const overview = await ControlledSchoolTools.getSchoolOverview();
    const auditId = await recordAuditLog(
      context,
      'AI_REPORT_SCHOOL_OVERVIEW',
      'SCHOOL',
      'Generated comprehensive school overview report.'
    );

    return {
      text: `### 🏫 Shawan School and College: Administrative Overview\n\n* **Total Active Students:** **${overview.totalStudents}**\n* **Active Faculty Members:** **${overview.totalTeachers}**\n* **Configured Classes:** **${overview.totalClasses}**\n* **Today's Attendance Rate:** **${overview.attendanceRate}%** (${overview.todayPresent}/${overview.todayMarked} marked)\n* **Tuition Fees Collected:** **PKR ${overview.totalCollectedFee.toLocaleString()}**\n* **Total Pending Dues:** **PKR ${overview.totalPendingFee.toLocaleString()}**\n* **New Admissions:** **${overview.approvedAdmissions}** Approved, **${overview.pendingAdmissions}** Pending\n\n*All statistics retrieved via live MongoDB Atlas database aggregation.*`,
      toolUsed: 'getSchoolOverview',
      data: overview,
      auditLogId: auditId,
    };
  }

  // ----------------------------------------------------
  // REPORT 1b: Summary of today's school attendance
  // ----------------------------------------------------
  if (
    pLower.includes("today's school attendance") ||
    pLower.includes("todays school attendance") ||
    pLower.includes("summary of today's attendance") ||
    pLower.includes("summary of todays attendance") ||
    pLower.includes("today's attendance summary") ||
    pLower.includes("todays attendance summary") ||
    (pLower.includes("summary") && pLower.includes("attendance") && (pLower.includes("today") || pLower.includes("school")))
  ) {
    const todaySummary = await ControlledSchoolTools.getTodayAttendanceSummary();
    const auditId = await recordAuditLog(
      context,
      'AI_REPORT_TODAY_ATTENDANCE_SUMMARY',
      'ATTENDANCE',
      `Generated executive attendance summary for ${todaySummary.date}: ${todaySummary.overallRate}% overall rate.`
    );

    const classRows = todaySummary.classBreakdown
      .map(
        (c: any) =>
          `| **${c.className}** | **${c.rate}%** | ${c.presents} | ${c.absents} | ${c.leaves} | ${c.enrolled} |`
      )
      .join('\n');

    return {
      text: `### 📊 Today's School Attendance Summary (${todaySummary.date})\n\n* **Overall Attendance Rate:** **${todaySummary.overallRate}%**\n* **Total Enrolled Students:** **${todaySummary.totalStudents}**\n* **Marked Records:** ${todaySummary.totalMarked} (${todaySummary.presents} Present, ${todaySummary.absents} Absent, ${todaySummary.leaves} Leave)\n\n#### 🏫 Attendance by Class Breakdown:\n| Class Name | Attendance Rate | Presents | Absents | Leaves | Total Enrolled |\n|---|---|---|---|---|---|\n${classRows}\n\n*Real-time attendance metrics verified live from MongoDB Atlas.*`,
      toolUsed: 'getTodayAttendanceSummary',
      data: todaySummary,
      auditLogId: auditId,
    };
  }

  // ----------------------------------------------------
  // REPORT 2: Classes with highest number of absences / Class attendance summary
  // ----------------------------------------------------
  if (
    pLower.includes('highest number of absences') ||
    pLower.includes('highest absences') ||
    pLower.includes('most absences') ||
    pLower.includes('attendance summary by class') ||
    pLower.includes('absence rankings')
  ) {
    const classAbsences = await ControlledSchoolTools.getClassAbsenceRankings();
    const auditId = await recordAuditLog(
      context,
      'AI_REPORT_CLASS_ABSENCE_RANKINGS',
      'ATTENDANCE',
      'Generated class attendance and absence ranking report.'
    );

    const rows = classAbsences.rankings
      .map(
        (c: any, idx: number) =>
          `| ${idx + 1} | **${c.className || 'General'}** | **${c.absents}** | ${c.presents} | ${c.totalRecords} | **${c.attendanceRate}%** |`
      )
      .join('\n');

    return {
      text: `### 📉 Class Attendance & Absence Distribution (Ranked by Absences)\n\nEvaluated **${classAbsences.classesCount}** classes from database records:\n\n| Rank | Class | Absents Logged | Presents | Total Marked | Attendance Rate |\n|---|---|---|---|---|---|\n${rows}`,
      toolUsed: 'getClassAbsenceRankings',
      data: classAbsences,
      auditLogId: auditId,
    };
  }

  // ----------------------------------------------------
  // REPORT 3: Summary of pending fees / Fee financial summary
  // ----------------------------------------------------
  if (
    pLower.includes('summary of pending fees') ||
    pLower.includes('pending fees summary') ||
    pLower.includes('fee summary') ||
    pLower.includes('financial summary')
  ) {
    const feeSummary = await ControlledSchoolTools.getFeeSummary();
    const auditId = await recordAuditLog(
      context,
      'AI_REPORT_FEE_SUMMARY',
      'FEE',
      'Generated school financial fee summary report.'
    );

    return {
      text: `### 💰 School Fee Collections & Outstanding Balances Summary\n\n* **Total Amount Billed:** **PKR ${feeSummary.totalBilled.toLocaleString()}**\n* **Total Amount Collected:** **PKR ${feeSummary.totalPaid.toLocaleString()}**\n* **Total Outstanding Dues:** **PKR ${feeSummary.totalPending.toLocaleString()}**\n* **Overall Collection Rate:** **${feeSummary.collectionRate}%**\n\n#### 📄 Voucher Breakdown:\n* **Paid Vouchers:** ${feeSummary.paidCount}\n* **Partially Paid Vouchers:** ${feeSummary.partialCount}\n* **Unpaid / Overdue Vouchers:** ${feeSummary.unpaidCount}\n* **Total Issued:** ${feeSummary.voucherCount}`,
      toolUsed: 'getFeeSummary',
      data: feeSummary,
      auditLogId: auditId,
    };
  }

  // ----------------------------------------------------
  // REPORT 4: Fee defaulters by class
  // ----------------------------------------------------
  if (pLower.includes('defaulters by class') || (pLower.includes('unpaid') && pLower.includes('by class'))) {
    const defaulters = await ControlledSchoolTools.getFeeDefaultersByClass();
    const auditId = await recordAuditLog(
      context,
      'AI_REPORT_FEE_DEFAULTERS_BY_CLASS',
      'FEE',
      'Generated fee defaulters by class report.'
    );

    const rows = defaulters.defaultersByClass
      .map(
        (c: any) =>
          `| **${c.className || 'General'}** | **PKR ${c.totalDue.toLocaleString()}** | ${c.defaulterCount} voucher(s) |`
      )
      .join('\n');

    return {
      text: `### 📊 Outstanding Fee Distribution Across Classes\n\nFound **${defaulters.classesCount}** classes with pending fee balances:\n\n| Class Name | Total Pending Dues | Unpaid Vouchers |\n|---|---|---|\n${rows}`,
      toolUsed: 'getFeeDefaultersByClass',
      data: defaulters,
      auditLogId: auditId,
    };
  }

  // ----------------------------------------------------
  // REPORT 5: How many students are in each class?
  // ----------------------------------------------------
  if (
    pLower.includes('in each class') ||
    pLower.includes('students by class') ||
    pLower.includes('enrollment by class') ||
    pLower.includes('student count by class')
  ) {
    const countData = await ControlledSchoolTools.getStudentCountByClass();
    const auditId = await recordAuditLog(
      context,
      'AI_REPORT_STUDENTS_BY_CLASS',
      'STUDENT',
      'Generated enrollment by class report.'
    );

    const rows = countData.classes
      .map(
        (c: any) =>
          `| **${c.className}** | **${c.total}** | ${c.male} | ${c.female} |`
      )
      .join('\n');

    return {
      text: `### 🎒 Student Enrollment Breakdown by Class\n\nTotal **${countData.totalStudents}** active students enrolled across the institution:\n\n| Class | Total Enrolled | Male Students | Female Students |\n|---|---|---|---|\n${rows}`,
      toolUsed: 'getStudentCountByClass',
      data: countData,
      auditLogId: auditId,
    };
  }

  // ----------------------------------------------------
  // REPORT 6: Faculty count by subject
  // ----------------------------------------------------
  if (pLower.includes('teacher count by subject') || pLower.includes('faculty by subject')) {
    const teacherData = await ControlledSchoolTools.getTeacherCountBySubject();
    const auditId = await recordAuditLog(
      context,
      'AI_REPORT_TEACHER_COUNT_BY_SUBJECT',
      'TEACHER',
      'Generated teacher count by subject report.'
    );

    const rows = teacherData.subjects
      .map((s: any) => `| **${s.subject}** | **${s.count}** | ${s.teachers.join(', ')} |`)
      .join('\n');

    return {
      text: `### 👨‍🏫 Faculty Distribution by Subject\n\n| Subject Department | Faculty Count | Assigned Teachers |\n|---|---|---|\n${rows}`,
      toolUsed: 'getTeacherCountBySubject',
      data: teacherData,
      auditLogId: auditId,
    };
  }

  // ----------------------------------------------------
  // REPORT 7: Exam Performance Summary
  // ----------------------------------------------------
  if (pLower.includes('exam performance') || pLower.includes('results summary')) {
    const examData = await ControlledSchoolTools.getExamPerformanceSummary();
    const auditId = await recordAuditLog(
      context,
      'AI_REPORT_EXAM_PERFORMANCE',
      'RESULT',
      'Generated exam performance summary.'
    );

    const rows = examData.topScorers
      .map(
        (t: any, idx: number) =>
          `| ${idx + 1} | **${t.studentName}** | ${t.className} | **${t.percentage}%** | Grade \`${t.grade}\` | ${t.examTitle} |`
      )
      .join('\n');

    return {
      text: `### 🏆 Academic Examination Performance Overview\n\n* **Total Evaluated Students:** **${examData.totalExamined}**\n* **Overall Institutional Average:** **${examData.averagePercentage}%**\n\n#### 🌟 Top Performing Students:\n| Rank | Student Name | Class | Score | Grade | Exam |\n|---|---|---|---|---|---|\n${rows}`,
      toolUsed: 'getExamPerformanceSummary',
      data: examData,
      auditLogId: auditId,
    };
  }

  // ----------------------------------------------------
  // ACTION: Sensitive SMS Alert Action
  // ----------------------------------------------------
  if (
    pLower.includes('send sms') ||
    pLower.includes('send alert') ||
    pLower.includes('sms alert') ||
    pLower.includes('message absent')
  ) {
    const isFee = pLower.includes('fee') || pLower.includes('due') || pLower.includes('unpaid');
    const smsPrep = await ControlledSchoolTools.prepareSmsAction(isFee ? 'FEE_REMINDER' : 'ABSENT_ALERT');
    const auditId = await recordAuditLog(
      context,
      'AI_PREPARE_SMS_ACTION',
      'SMS_ALERT',
      `Admin initiated sensitive notification for ${isFee ? 'fee reminder' : 'absent alert'}. Confirmation required.`
    );
    return {
      text: `⚠️ **Admin Confirmation Required**\n\nYou have requested to dispatch notifications. In accordance with school safety protocols, this sensitive action requires explicit admin confirmation before processing.\n\nPlease review the details below and confirm to proceed.`,
      toolUsed: 'prepareSmsAction',
      requiresConfirmation: true,
      pendingAction: smsPrep.pendingAction,
      auditLogId: auditId,
    };
  }

  // ----------------------------------------------------
  // ACTION: Draft Fee Reminder
  // ----------------------------------------------------
  if (
    (pLower.includes('draft') || pLower.includes('prepare') || pLower.includes('write')) &&
    pLower.includes('fee') &&
    (pLower.includes('reminder') || pLower.includes('notice') || pLower.includes('sms'))
  ) {
    const draftRes = await ControlledSchoolTools.draftFeeReminders();
    const auditId = await recordAuditLog(
      context,
      'AI_QUERY_DRAFT_FEE_REMINDER',
      'FEE',
      `Admin generated fee reminder draft for ${draftRes.unpaidStudentCount} unpaid students.`
    );
    return {
      text: `### 📋 Prepared Fee Reminder Notification Draft\n\n**Recipients on Record:** ${draftRes.unpaidStudentCount} students with unpaid fees\n**Total Outstanding Dues:** PKR ${draftRes.totalOutstanding.toLocaleString()}\n\n---\n#### 📱 Urdu Template (SMS / WhatsApp):\n\`\`\`\n${draftRes.draftUrdu}\n\`\`\`\n\n#### 🌐 English Template:\n\`\`\`\n${draftRes.draftEnglish}\n\`\`\`\n\n*Action Ready: Say "Send fee reminder SMS alert" to trigger the verified broadcast confirmation dialog.*`,
      toolUsed: 'draftFeeReminders',
      data: draftRes,
      auditLogId: auditId,
    };
  }

  // ----------------------------------------------------
  // ADMISSIONS: Recent / Date-Aware Admissions
  // ----------------------------------------------------
  if (
    pLower.includes('admitted this month') ||
    pLower.includes('admissions this month') ||
    pLower.includes('recent admissions') ||
    pLower.includes('admissions happened')
  ) {
    const admData = await ControlledSchoolTools.getRecentAdmissions(prompt);
    const auditId = await recordAuditLog(
      context,
      'AI_QUERY_RECENT_ADMISSIONS',
      'ADMISSION',
      `Retrieved ${admData.totalCount} admissions.`
    );

    if (admData.totalCount === 0) {
      return {
        text: `No student admissions were registered for **${admData.period}** in MongoDB Atlas.`,
        toolUsed: 'getRecentAdmissions',
        data: admData,
        auditLogId: auditId,
      };
    }

    const rows = admData.admissions
      .map(
        a =>
          `| **${a.applicationNo}** | ${a.studentName} | ${a.fatherName} | ${a.classApplying} | \`${a.status}\` | ${a.appliedDate} |`
      )
      .join('\n');

    return {
      text: `### 📑 Admissions Registered (${admData.period})\n\nFound **${admData.totalCount}** applications on record (${admData.approvedCount} Approved, ${admData.pendingCount} Pending):\n\n| App # | Student Name | Father Name | Class Applying | Status | Date |\n|---|---|---|---|---|---|\n${rows}`,
      toolUsed: 'getRecentAdmissions',
      data: admData,
      auditLogId: auditId,
    };
  }

  // ----------------------------------------------------
  // ATTENDANCE: Students with attendance below 75%
  // ----------------------------------------------------
  if (
    pLower.includes('attendance below') ||
    pLower.includes('below 75') ||
    pLower.includes('low attendance') ||
    pLower.includes('poor attendance')
  ) {
    const match = pLower.match(/below\s+(\d+)/);
    const threshold = match ? parseInt(match[1], 10) : 75;
    const classMatch = prompt.match(/(?:class|grade)\s+(\d+|\w+)/i) || prompt.match(/\b(\d+)(?:th|st|nd|rd)\b/i);
    const targetClass = classMatch ? classMatch[0] : undefined;
    const lowAtt = await ControlledSchoolTools.getLowAttendanceStudents(threshold, targetClass);
    const auditId = await recordAuditLog(
      context,
      'AI_QUERY_LOW_ATTENDANCE',
      'ATTENDANCE',
      `Found ${lowAtt.count} students with attendance below ${threshold}%${targetClass ? ` in ${targetClass}` : ''}.`
    );

    if (lowAtt.count === 0) {
      return {
        text: `✅ **Satisfactory Records:** No students${targetClass ? ` in **${targetClass}**` : ''} currently have attendance below **${threshold}%** in MongoDB Atlas.`,
        toolUsed: 'getLowAttendanceStudents',
        data: lowAtt,
        auditLogId: auditId,
      };
    }

    const rows = lowAtt.students
      .map(
        s =>
          `| **${s.roll_no}** | **${s.name}** | ${s.father_name} | ${s.class_name} | **${s.percentage}%** | ${s.presents} / ${s.total_days} | ${s.phone} |`
      )
      .join('\n');

    return {
      text: `### ⚠️ Students With Attendance Below ${threshold}%${targetClass ? ` (${targetClass})` : ''}\n\nFound **${lowAtt.count}** students requiring administrative attention:\n\n| Roll | Student Name | Father Name | Class | Attendance % | Present/Total | Parent Contact |\n|---|---|---|---|---|---|---|\n${rows}`,
      toolUsed: 'getLowAttendanceStudents',
      data: lowAtt,
      auditLogId: auditId,
    };
  }

  // ----------------------------------------------------
  // ATTENDANCE: Date-Aware Absent Students (Today, Yesterday, etc.)
  // ----------------------------------------------------
  if (
    pLower.includes('absent today') ||
    pLower.includes('absent students') ||
    pLower.includes('how many students are absent') ||
    pLower.includes('how many students were absent') ||
    pLower.includes('who is absent')
  ) {
    const dateRange = parseNaturalDateRange(prompt);
    const absData = await ControlledSchoolTools.getTodayAbsentStudents(dateRange.dateStr);
    const auditId = await recordAuditLog(
      context,
      'AI_QUERY_ABSENT_STUDENTS',
      'ATTENDANCE',
      `Found ${absData.count} absent students for date ${absData.date}.`
    );

    if (absData.count === 0) {
      return {
        text: `✅ **Full Attendance:** No students were absent on **${absData.date}** in MongoDB Atlas.`,
        toolUsed: 'getTodayAbsentStudents',
        data: absData,
        auditLogId: auditId,
      };
    }

    const rows = absData.absents
      .map(
        a =>
          `| **${a.name}** | ${a.class_name} (${a.section}) | ${a.father_name} | ${a.phone} | \`${a.status}\` | ${a.remarks} |`
      )
      .join('\n');

    return {
      text: `### 📅 Absent Students on Record (${absData.date})\n\nTotal **${absData.count}** absent student(s) logged:\n\n| Student Name | Class | Father Name | Parent Phone | Status | Remarks |\n|---|---|---|---|---|---|\n${rows}`,
      toolUsed: 'getTodayAbsentStudents',
      data: absData,
      auditLogId: auditId,
    };
  }

  // ----------------------------------------------------
  // FEES: Students with Unpaid Fees
  // ----------------------------------------------------
  if (
    pLower.includes('unpaid fee') ||
    pLower.includes('unpaid fees') ||
    pLower.includes('fee dues') ||
    pLower.includes('pending fees') ||
    pLower.includes('fee defaulters')
  ) {
    const feeData = await ControlledSchoolTools.getStudentsWithUnpaidFees();
    const auditId = await recordAuditLog(
      context,
      'AI_QUERY_UNPAID_FEES',
      'FEE',
      `Found ${feeData.count} students with unpaid fees totaling PKR ${feeData.grandTotalDue}.`
    );

    if (feeData.count === 0) {
      return {
        text: `✅ **All Cleared:** There are currently no students with unpaid or overdue fee vouchers in MongoDB Atlas.`,
        toolUsed: 'getStudentsWithUnpaidFees',
        data: feeData,
        auditLogId: auditId,
      };
    }

    const rows = feeData.students
      .map(
        s =>
          `| **${s.rollNo}** | **${s.studentName}** | ${s.fatherName} | ${s.className} | **PKR ${s.totalDue.toLocaleString()}** | ${s.vouchers.length} voucher(s) | ${s.phone} |`
      )
      .join('\n');

    return {
      text: `### 💳 Students with Unpaid / Outstanding Fees\n\nFound **${feeData.count}** student(s) with pending dues totaling **PKR ${feeData.grandTotalDue.toLocaleString()}**:\n\n| Roll | Student Name | Father Name | Class | Total Due | Vouchers | Parent Phone |\n|---|---|---|---|---|---|---|\n${rows}`,
      toolUsed: 'getStudentsWithUnpaidFees',
      data: feeData,
      auditLogId: auditId,
    };
  }

  // ----------------------------------------------------
  // FACULTY: Teachers Assigned to Class X
  // ----------------------------------------------------
  const classTeacherMatch = pLower.match(/(?:teachers?\s+(?:assigned|teaching|for|in)\s+|who\s+teaches\s+)(class\s+\w+|grade\s+\w+|1st\s+year|2nd\s+year|\d+(?:th|st|nd|rd)?)/i);
  if (classTeacherMatch || (pLower.includes('teacher') && pLower.includes('class'))) {
    const rawClass = classTeacherMatch ? classTeacherMatch[1] : (pLower.match(/class\s+\d+|grade\s+\d+/i)?.[0] || 'Class 9');
    const classInfo = await ControlledSchoolTools.getTeachersByClass(rawClass);
    const auditId = await recordAuditLog(
      context,
      'AI_QUERY_TEACHERS_BY_CLASS',
      'CLASS',
      `Retrieved ${classInfo.teacherCount} teachers for ${rawClass}.`
    );

    if (classInfo.teacherCount === 0) {
      return {
        text: `No teachers are explicitly assigned to **${classInfo.className}** in the MongoDB teacher directory.`,
        toolUsed: 'getTeachersByClass',
        data: classInfo,
        auditLogId: auditId,
      };
    }

    const tRows = classInfo.teachers
      .map(
        t =>
          `| **${t.name}** | **${t.subject}** | ${t.qualification} | ${t.phone} | ${t.email} |`
      )
      .join('\n');

    return {
      text: `### 👨‍🏫 Faculty Assigned to ${classInfo.className}\n\nFound **${classInfo.teacherCount}** teacher(s) conducting classes in **${classInfo.className}**:\n\n| Teacher Name | Subject Specialization | Qualification | Contact Phone | Email |\n|---|---|---|---|---|\n${tRows}`,
      toolUsed: 'getTeachersByClass',
      data: classInfo,
      auditLogId: auditId,
    };
  }

  // ----------------------------------------------------
  // ENROLLMENT: How many students are enrolled in Class X?
  // ----------------------------------------------------
  const enrollMatch = pLower.match(/(?:how many\s+(?:students|children)|enrollment|enrolled\s+in)\s+(class\s+\w+|grade\s+\w+|1st\s+year|2nd\s+year|\d+)/i);
  if (enrollMatch || (pLower.includes('enroll') && (pLower.includes('class') || pLower.includes('grade')))) {
    const targetClass = enrollMatch ? enrollMatch[1] : (pLower.match(/class\s+\d+|grade\s+\d+/i)?.[0] || 'Class 8');
    const enrollData = await ControlledSchoolTools.getClassEnrollment(targetClass);
    const auditId = await recordAuditLog(
      context,
      'AI_QUERY_CLASS_ENROLLMENT',
      'CLASS',
      `Checked enrollment for ${targetClass}: ${enrollData.totalEnrolled} students.`
    );

    const secText = Object.entries(enrollData.sectionBreakdown)
      .map(([sec, count]) => `Section ${sec}: ${count} student(s)`)
      .join(', ');

    return {
      text: `### 🎒 Enrollment Status: ${enrollData.className}\n\n* **Total Active Students Enrolled:** **${enrollData.totalEnrolled}**\n* **Gender Breakdown:** ${enrollData.genderBreakdown.male} Male(s), ${enrollData.genderBreakdown.female} Female(s)\n* **Sections:** ${secText || 'Section A'}\n\n*All records pulled directly from MongoDB Atlas Student collection.*`,
      toolUsed: 'getClassEnrollment',
      data: enrollData,
      auditLogId: auditId,
    };
  }

  // ----------------------------------------------------
  // PARENTS: Student parents (e.g. "Tell me Ahmad Khan's parents and their contact information")
  // ----------------------------------------------------
  if (
    pLower.includes('parent') ||
    pLower.includes('father') ||
    pLower.includes('mother') ||
    pLower.includes('guardian')
  ) {
    const studentQuery = extractStudentTargetName(prompt) || (pLower.match(/(?:show|who are|get|find|tell me)\s+([a-z\s]+?)(?:'s|s)?\s+(?:parents?|father|mother|guardian)/i)?.[1] || '').trim();
    if (studentQuery) {
      const parentRes: any = await ControlledSchoolTools.getStudentParents(studentQuery);
      const auditId = await recordAuditLog(
        context,
        'AI_QUERY_STUDENT_PARENTS',
        'PARENT',
        `Query for parents of ${studentQuery}.`
      );

      if (!parentRes.found) {
        return { text: parentRes.message || 'No matching record was found in the school database.', toolUsed: 'getStudentParents', auditLogId: auditId };
      }
      if (parentRes.disambiguationRequired) {
        return {
          text: parentRes.message,
          toolUsed: 'getStudentParents',
          disambiguationRequired: true,
          candidates: parentRes.candidates,
          auditLogId: auditId,
        };
      }

      const p = parentRes.parentDetails;
      return {
        text: `### 👨‍👩‍👦 Parent & Guardian Record: ${parentRes.studentName}\n\n* **Student:** **${parentRes.studentName}** (${parentRes.className} - Roll #${parentRes.rollNo})\n* **Father / Guardian Name:** **${p?.name || parentRes.fatherName}**\n* **Contact Phone:** **${p?.phone || 'Not available in the database.'}**\n* **Email Address:** ${p?.email || 'Not available in the database.'}\n* **Home Address:** ${p?.address || 'Not available in the database.'}\n* **Occupation:** ${p?.occupation || 'Not available in the database.'}\n\n*Verified parent records from live MongoDB Atlas.*`,
        toolUsed: 'getStudentParents',
        data: parentRes,
        auditLogId: auditId,
      };
    }
  }

  // ----------------------------------------------------
  // ATTENDANCE: Specific Student Attendance
  // ----------------------------------------------------
  if (pLower.includes('attendance') && !pLower.includes('below') && !pLower.includes('today') && !pLower.includes('summary')) {
    const cleanName = extractStudentTargetName(prompt);
    if (!cleanName) {
      return { text: 'Please provide the student name, admission number, roll number, or another unique student identifier.', toolUsed: 'getStudentAttendance' };
    }
    const attRes: any = await ControlledSchoolTools.getStudentAttendance(cleanName);
    const auditId = await recordAuditLog(
      context,
      'AI_QUERY_STUDENT_ATTENDANCE',
      'ATTENDANCE',
      `Checked attendance for ${cleanName}.`
    );

    if (!attRes.found) {
      return { text: attRes.message || 'No matching record was found in the school database.', toolUsed: 'getStudentAttendance', auditLogId: auditId };
    }
    if (attRes.disambiguationRequired) {
      return {
        text: attRes.message,
        toolUsed: 'getStudentAttendance',
        disambiguationRequired: true,
        candidates: attRes.candidates,
        auditLogId: auditId,
      };
    }

    const a = attRes.attendance;
    return {
      text: `### 📊 Attendance Record: ${attRes.studentName}\n\n* **Class & Roll:** ${attRes.className} (Roll #${attRes.rollNo})\n* **Overall Attendance Rate:** **${a.percentage}%** (${a.statusLabel})\n* **Total Days Recorded:** ${a.totalDays}\n* **Presents:** ${a.presents} days\n* **Absents:** ${a.absents} days\n* **Leaves / Late:** ${a.leaves} days\n${a.recentAbsentDates.length > 0 ? `* **Recent Absent Dates:** ${a.recentAbsentDates.join(', ')}` : ''}`,
      toolUsed: 'getStudentAttendance',
      data: attRes,
      auditLogId: auditId,
    };
  }

  // ----------------------------------------------------
  // FEES: Specific Student Fee Status
  // ----------------------------------------------------
  if (pLower.includes('fee') && (pLower.includes('owe') || pLower.includes('due') || pLower.includes('status'))) {
    const cleanName = extractStudentTargetName(prompt);
    if (!cleanName) {
      return { text: 'Please provide the student name, admission number, roll number, or another unique student identifier.', toolUsed: 'getStudentAttendance' };
    }
    const feeRes: any = await ControlledSchoolTools.getStudentFeeStatus(cleanName);
    const auditId = await recordAuditLog(
      context,
      'AI_QUERY_STUDENT_FEES',
      'FEE',
      `Checked fee status for ${cleanName}.`
    );

    if (!feeRes.found) {
      return { text: feeRes.message || 'No matching record was found in the school database.', toolUsed: 'getStudentFeeStatus', auditLogId: auditId };
    }
    if (feeRes.disambiguationRequired) {
      return {
        text: feeRes.message,
        toolUsed: 'getStudentFeeStatus',
        disambiguationRequired: true,
        candidates: feeRes.candidates,
        auditLogId: auditId,
      };
    }

    const f = feeRes.fees;
    const voucherList = f.recentVouchers.length
      ? f.recentVouchers.map((v: any) => `* **${v.month} ${v.year}:** PKR ${v.amount} (Due: ${v.dueDate})`).join('\n')
      : 'None (all vouchers paid)';

    return {
      text: `### 💰 Fee Balance Record: ${feeRes.studentName}\n\n* **Student:** ${feeRes.studentName} (${feeRes.className} - Roll #${feeRes.rollNo})\n* **Father Name:** ${feeRes.fatherName}\n* **Current Outstanding Dues:** **PKR ${f.pendingDue.toLocaleString()}** (\`${f.status}\`)\n* **Total Billed:** PKR ${f.totalBilled.toLocaleString()} | **Total Paid:** PKR ${f.totalPaid.toLocaleString()}\n* **Parent Contact:** ${feeRes.parentContact || 'Not available in the database.'}\n\n#### 📄 Pending Vouchers:\n${voucherList}`,
      toolUsed: 'getStudentFeeStatus',
      data: feeRes,
      auditLogId: auditId,
    };
  }

  // ----------------------------------------------------
  // FACULTY: Teacher Assigned Subjects
  // ----------------------------------------------------
  if (pLower.includes('subject') && (pLower.includes('teacher') || pLower.includes('assigned'))) {
    const cleanTeacher = extractTeacherTargetName(prompt) || 'Muhammad Ali';
    const subRes: any = await ControlledSchoolTools.getTeacherAssignedSubjects(cleanTeacher);
    const auditId = await recordAuditLog(
      context,
      'AI_QUERY_TEACHER_SUBJECTS',
      'TEACHER',
      `Checked subjects for teacher ${cleanTeacher}.`
    );

    if (!subRes.found || !subRes.teacherName) {
      return { text: subRes.message || 'No matching record was found in the school database.', toolUsed: 'getTeacherAssignedSubjects', auditLogId: auditId };
    }
    if (subRes.disambiguationRequired) {
      return {
        text: subRes.message,
        toolUsed: 'getTeacherAssignedSubjects',
        disambiguationRequired: true,
        candidates: subRes.candidates,
        auditLogId: auditId,
      };
    }

    const subList = subRes.assignedSubjects?.length
      ? subRes.assignedSubjects.map((s: any) => `* **${s.name}** (${s.class}): ${s.weekly_periods} periods/week`).join('\n')
      : `* ${subRes.primarySubject} across assigned classes (${subRes.classes.join(', ')})`;

    return {
      text: `### 📚 Assigned Subjects: ${subRes.teacherName}\n\n* **Faculty Member:** ${subRes.teacherName}\n* **Primary Specialization:** ${subRes.primarySubject}\n* **Classes Taught:** ${subRes.classes.join(', ')}\n\n#### 📖 Assigned Curriculum Load:\n${subList}`,
      toolUsed: 'getTeacherAssignedSubjects',
      data: subRes,
      auditLogId: auditId,
    };
  }

  // ----------------------------------------------------
  // FACULTY: Teacher Complete Dossier
  // ----------------------------------------------------
  if (pLower.includes('teacher') || pLower.includes('faculty') || pLower.includes('professor') || pLower.includes('sir ')) {
    const cleanTeacher = extractTeacherTargetName(prompt) || 'Muhammad Ali';
    const teacherRes: any = await ControlledSchoolTools.getTeacherRecord(cleanTeacher);
    const auditId = await recordAuditLog(
      context,
      'AI_QUERY_TEACHER_RECORD',
      'TEACHER',
      `Looked up complete record for teacher ${cleanTeacher}.`
    );

    if (!teacherRes.found || !teacherRes.teacher) {
      return { text: teacherRes.message || 'No matching record was found in the school database.', toolUsed: 'getTeacherRecord', auditLogId: auditId };
    }
    if (teacherRes.disambiguationRequired) {
      return {
        text: teacherRes.message,
        toolUsed: 'getTeacherRecord',
        disambiguationRequired: true,
        candidates: teacherRes.candidates,
        auditLogId: auditId,
      };
    }

    const t = teacherRes.teacher;
    const subjectList = t.assigned_subjects?.length
      ? t.assigned_subjects.map((s: any) => `* **${s.name}** (${s.class}) - Code: \`${s.code}\` - ${s.weekly_periods} periods/wk`).join('\n')
      : '* No separate curriculum entries assigned.';

    return {
      text: `### 👨‍🏫 Official Faculty Profile: ${t.name}\n\n* **Teacher Name:** **${t.name}**\n* **Employee ID:** \`${t.employee_id}\`\n* **Subject Specialization:** ${t.subject}\n* **Academic Qualification:** ${t.qualification}\n* **Assigned Classes:** ${t.classes.join(', ')}\n* **Official Email:** ${t.email}\n* **Contact Phone:** ${t.phone}\n* **Experience:** ${t.experience}\n* **Teaching Workload:** **${t.workload_periods_per_week} periods/week**\n* **Joining Date:** ${t.joining_date}\n* **Employment Status:** \`${t.status}\`\n\n#### 📖 Assigned Curriculum Load:\n${subjectList}`,
      toolUsed: 'getTeacherRecord',
      data: teacherRes,
      auditLogId: auditId,
    };
  }

  // ----------------------------------------------------
  // STUDENT: Student Complete Profile / Record
  // ----------------------------------------------------
  if (pLower.includes('student') || pLower.includes('profile') || pLower.includes('record')) {
    const cleanStudent = extractStudentTargetName(prompt);
    const studentRes: any = await ControlledSchoolTools.getStudentProfile(cleanStudent);
    const auditId = await recordAuditLog(
      context,
      'AI_QUERY_STUDENT_PROFILE',
      'STUDENT',
      `Looked up student profile for ${cleanStudent}.`
    );

    if (studentRes.disambiguationRequired) {
      return {
        text: studentRes.message,
        toolUsed: 'getStudentProfile',
        disambiguationRequired: true,
        candidates: studentRes.candidates,
        auditLogId: auditId,
      };
    }
    if (!studentRes.found || !studentRes.profile) {
      return { text: studentRes.message || 'No matching record was found in the school database.', toolUsed: 'getStudentProfile', auditLogId: auditId };
    }

    const s = studentRes.profile;
    const resultRows = s.results?.length
      ? s.results.map((r: any) => `* **${r.examTitle}:** ${r.obtainedMarks}/${r.totalMarks} (${r.percentage}%) - Grade \`${r.grade}\``).join('\n')
      : '* No examination records available in the database.';

    return {
      text: `### 🎓 Official Student Dossier: ${s.full_name}\n\n#### 👤 Identity & Enrollment\n* **Admission No:** \`${s.admission_no}\` | **Roll No:** **${s.roll_no}**\n* **Full Name:** **${s.full_name}**\n* **Father / Guardian Name:** ${s.father_name}\n* **Date of Birth:** ${s.dob}\n* **Gender:** ${s.gender}\n* **Current Class:** **${s.class_name}** (Section ${s.section})\n* **Academic Status:** \`${s.academic_status}\`\n* **Admission Date:** ${s.admission_date}\n* **Contact Phone:** ${s.contact_no}\n* **Residential Address:** ${s.address}\n\n#### 📊 Attendance Summary\n* **Attendance Rate:** **${s.attendance.percentage}%** (${s.attendance.statusLabel})\n* **Session Record:** ${s.attendance.presents} Present / ${s.attendance.absents} Absent / ${s.attendance.totalDays} Total Days\n\n#### 💳 Financial Account\n* **Outstanding Balance:** **PKR ${s.fees.pendingDue.toLocaleString()}** (\`${s.fees.status}\`)\n* **Billed Amount:** PKR ${s.fees.totalBilled.toLocaleString()} | **Paid Amount:** PKR ${s.fees.totalPaid.toLocaleString()}\n\n#### 🏆 Examination Records\n${resultRows}\n\n#### 👨‍👩‍👦 Guardian Contact Details\n* **Parent Name:** ${s.parent?.name || s.father_name}\n* **Mobile Phone:** **${s.parent?.phone || 'Not available in the database.'}**\n* **Email Address:** ${s.parent?.email || 'Not available in the database.'}\n* **Residential Address:** ${s.parent?.address || s.address || 'Not available in the database.'}`,
      toolUsed: 'getStudentProfile',
      data: studentRes,
      auditLogId: auditId,
    };
  }

  // ----------------------------------------------------
  // GENERAL FALLBACK HELP
  // ----------------------------------------------------
  const auditId = await recordAuditLog(
    context,
    'AI_QUERY_GENERAL',
    'GENERAL',
    `Processed administrative query: "${prompt.substring(0, 80)}"`
  );

  return {
    text: `I am the **Shawan School and College School Intelligence Assistant** connected to live MongoDB Atlas database collections.\n\n### 💡 You can ask me:\n* **Multi-Tool Queries:** *"Show students who have attendance below 75% AND unpaid fees"*, *"Give me Ahmad Khan's attendance, fees, results and parents"*, *"Prepare a parent warning list for students below 75% attendance"*\n* **School-Wide Reports:** *"Give me a summary of today's school attendance"*, *"Give me a summary of pending fees"*, *"Which classes have the highest number of absences?"*, *"How many students are in each class?"*, *"Give me the school overview"*\n* **Faculty Dossiers:** *"Give me complete information about teacher Muhammad Ali"* or *"Show Muhammad Ali's assigned subjects"*\n* **Student Records:** *"Show Ahmad Khan's complete record"*, *"What is Ahmad Khan's attendance?"*, *"How much fee does Ahmad Khan owe?"*\n* **Administrative Actions:** *"Draft fee reminder for students with unpaid fees"*, *"Send SMS alert to absent students"*`,
    toolUsed: 'generalHelp',
    auditLogId: auditId,
  };
}
