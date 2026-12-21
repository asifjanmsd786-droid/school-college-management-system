import mongoose from 'mongoose';
import {
  ContactMessageModel,
  ParentModel,
  StudentModel,
  FeeModel,
  AttendanceModel,
  toAttendanceDto,
  NotificationModel,
  AuditLogModel,
  SchoolSettingsModel,
  type IContactMessage,
  type IStudent,
} from '../models/index.ts';
import { getGeminiClient } from './aiAssistantService.ts';
import { detectInquiryIntent } from '../inquiryIntent.ts';
import {
  openAuthenticatedEmailTransport,
  isEmailConfigured,
  EmailDeliveryError,
} from './passwordResetEmailService.ts';
import { sanitizeErrorMessage } from '../config/db.ts';

export interface ParentVerificationResult {
  verified: boolean;
  parentDoc?: any;
  parentName?: string;
  parentId?: string;
  parentUserId?: string;
  students: any[];
  notes: string;
}

export interface StudentFeeSummary {
  student_id: string;
  admission_no: string;
  roll_no: string;
  student_name: string;
  class_name: string;
  father_name: string;
  fee_month: string;
  year: number;
  tuition_fee: number;
  admission_fee: number;
  other_charges: number;
  total_amount: number;
  paid_amount: number;
  pending_amount: number;
  due_date: string;
  status: string;
  concession_amount?: number;
}

export interface FamilyFeeAggregate {
  students: StudentFeeSummary[];
  totalTuition: number;
  totalCharges: number;
  totalPayable: number;
  totalPaid: number;
  totalRemainingBalance: number;
  allPaid: boolean;
  hasFeeRecords: boolean;
  dueDate: string;
}

export interface StudentAttendanceInquirySummary {
  student_name: string;
  class_name: string;
  section: string;
  total: number;
  present: number;
  absent: number;
  late: number;
  leave: number;
  percentage: number | null;
  records: Array<{
    date: string;
    status: string;
    class_name: string;
    section: string;
    remarks: string;
  }>;
}

export interface FamilyAttendanceInquiryReport {
  students: StudentAttendanceInquirySummary[];
}

/** Fetch all saved attendance entries for the verified parent's linked children only. */
export async function fetchLinkedStudentsAttendanceRecords(students: IStudent[]): Promise<FamilyAttendanceInquiryReport> {
  const idsByStudent = students.map(student => new Set(
    [
      String(student.record_id || ''),
      String(student.admission_no || ''),
      String(student._id || ''),
    ].filter(Boolean)
  ));
  const allStudentIds = Array.from(new Set(idsByStudent.flatMap(ids => Array.from(ids))));
  const attendanceDocs = allStudentIds.length
    ? await AttendanceModel.find({ student_id: { $in: allStudentIds } })
        .sort({ date: -1, _id: -1 })
        .lean()
    : [];

  return {
    students: students.map((student, index) => {
      const studentIds = idsByStudent[index];
      const records = attendanceDocs
        .filter(record => studentIds.has(String(record.student_id || '')))
        .map(record => {
          const dto = toAttendanceDto(record);
          return {
            date: dto.date,
            status: dto.status,
            class_name: dto.class_name,
            section: dto.section,
            remarks: dto.remarks || '',
          };
        });
      const total = records.length;
      const present = records.filter(record => record.status === 'Present').length;
      const absent = records.filter(record => record.status === 'Absent').length;
      const late = records.filter(record => record.status === 'Late').length;
      const leave = records.filter(record => record.status === 'Leave').length;

      return {
        student_name: String(student.full_name || 'Student'),
        class_name: String(student.class_name || ''),
        section: String(student.section || 'A'),
        total,
        present,
        absent,
        late,
        leave,
        percentage: total > 0 ? Math.round(((present + late * 0.8) / total) * 100) : null,
        records,
      };
    }),
  };
}

function buildAttendanceInquiryReply(
  parentName: string | undefined,
  inquiryName: string,
  verification: ParentVerificationResult,
  report: FamilyAttendanceInquiryReport | undefined,
  schoolName: string
): string {
  const greeting = `Assalam-o-Alaikum ${parentName || inquiryName || 'Respected Parent'},`;
  if (!verification.verified) {
    return [
      greeting,
      '',
      `Thank you for contacting ${schoolName}.`,
      '',
      'For student privacy, attendance details can only be shared with a verified parent or guardian. Please submit this request while signed in to your registered Parent Portal account, or contact the school office to verify your guardian account.',
      '',
      'Regards,',
      'School Administration',
      schoolName,
    ].join('\n');
  }
  if (verification.students.length === 0) {
    return [
      greeting,
      '',
      'Your parent account is verified, but no children are currently linked to it.',
      'Please use “Link Another Child” in the Parent Portal. Attendance records will be available after the child is successfully linked.',
      '',
      'Regards,',
      'School Administration',
      schoolName,
    ].join('\n');
  }
  if (!report || report.students.every(student => student.total === 0)) {
    return [
      greeting,
      '',
      `Your parent account is verified. No attendance entries have been saved yet for your linked child or children in ${schoolName}.`,
      'Please contact the school attendance office if you believe a register is missing.',
      '',
      'Regards,',
      'Attendance & Student Records Office',
      schoolName,
    ].join('\n');
  }

  const studentSections = report.students.map(student => {
    const summary = student.total > 0
      ? `Recorded days: ${student.total} | Present: ${student.present} | Absent: ${student.absent} | Late: ${student.late} | Leave: ${student.leave} | Attendance: ${student.percentage}%`
      : 'No attendance entries have been saved for this child.';
    const rows = student.records.length
      ? student.records.map(record =>
          `  - ${record.date}: ${record.status} (Class: ${record.class_name || student.class_name}, Section: ${record.section || student.section})${record.remarks ? ` — ${record.remarks}` : ''}`
        ).join('\n')
      : '  - No saved records.';
    return [
      `${student.student_name} — ${student.class_name || 'Class not recorded'} (Section ${student.section})`,
      summary,
      'Complete saved attendance history (newest first):',
      rows,
    ].join('\n');
  }).join('\n\n');

  return [
    greeting,
    '',
    `Thank you for contacting ${schoolName}. Your guardian account is verified. Below is the attendance summary and complete saved attendance history for your linked child or children.`,
    '',
    studentSections,
    '',
    'This report includes saved attendance entries available in the school database at the time it was prepared.',
    '',
    'Sincerely,',
    'Attendance & Student Records Office',
    schoolName,
  ].join('\n');
}

function buildStudentAttendanceInquiryReply(
  student: IStudent | null,
  report: FamilyAttendanceInquiryReport | undefined,
  inquiryName: string,
  schoolName: string
): string {
  if (!student) {
    return [
      `Assalam-o-Alaikum ${inquiryName || 'Student'},`,
      '',
      `Thank you for contacting ${schoolName}.`,
      '',
      'We could not verify a student profile linked to the authenticated sender account. No parent or other student records have been accessed. Please sign in with the correct Student Portal account or contact the school office.',
      '',
      'Regards,',
      'Student Records Office',
      schoolName,
    ].join('\n');
  }

  const summary = report?.students[0];
  if (!summary || summary.total === 0) {
    return [
      `Assalam-o-Alaikum ${student.full_name},`,
      '',
      `Your student account is verified in ${schoolName}.`,
      '',
      'No attendance entries are currently saved for your student record. This is not a 100% attendance result; the percentage cannot be calculated until attendance is recorded.',
      '',
      'Regards,',
      'Attendance & Student Records Office',
      schoolName,
    ].join('\n');
  }

  const rows = summary.records.length
    ? summary.records.map(record =>
        `- ${record.date}: ${record.status} (Class: ${record.class_name || student.class_name}, Section: ${record.section || student.section})${record.remarks ? ` — ${record.remarks}` : ''}`
      )
    : ['- No saved records.'];

  return [
    `Assalam-o-Alaikum ${student.full_name},`,
    '',
    `Your student account is verified in ${schoolName}. This report contains only your own saved attendance entries.`,
    '',
    `Class: ${student.class_name} | Roll No: ${student.roll_no} | Section: ${student.section}`,
    `Recorded days: ${summary.total} | Present: ${summary.present} | Absent: ${summary.absent} | Late: ${summary.late} | Leave: ${summary.leave}`,
    `Attendance: ${summary.percentage === null ? 'Unavailable' : `${summary.percentage}%`}`,
    '',
    'Saved attendance history (newest first):',
    ...rows,
    '',
    'This report reflects the attendance entries saved in the school database when it was prepared.',
    '',
    'Regards,',
    'Attendance & Student Records Office',
    schoolName,
  ].join('\n');
}

/**
 * 2. Verify parent using authenticated account identity or existing verified parent-child relationship
 */
export async function verifyInquiryParent(inquiry: any, requireAuthenticatedParent = false): Promise<ParentVerificationResult> {
  let parentDoc: any = null;

  // Check 1: Direct parent user ID if authenticated
  if (inquiry.parent_user_id) {
    parentDoc = await ParentModel.findOne({
      $or: [
        { user_id: String(inquiry.parent_user_id) },
        { record_id: String(inquiry.parent_user_id) },
      ],
    }).lean();
  }

  // Check 2: Match by exact lowercase registered email
  if (!parentDoc && !requireAuthenticatedParent && inquiry.email) {
    const cleanEmail = String(inquiry.email).trim().toLowerCase();
    if (cleanEmail) {
      parentDoc = await ParentModel.findOne({ email: cleanEmail }).lean();
    }
  }

  // Check 3: Match by standardized phone number (if 10+ digits)
  if (!parentDoc && !requireAuthenticatedParent && inquiry.phone) {
    const digitsOnly = String(inquiry.phone).replace(/\D/g, '');
    if (digitsOnly.length >= 10) {
      const last10 = digitsOnly.slice(-10);
      parentDoc = await ParentModel.findOne({
        phone: { $regex: last10 },
      }).lean();
    }
  }

  if (!parentDoc) {
    return {
      verified: false,
      students: [],
      notes: 'Sender identity could not be verified against any registered parent/guardian profile in the institutional database.',
    };
  }

  // Retrieve ONLY children linked to that verified parent
  const linkedStudentIds: string[] = Array.isArray(parentDoc.linked_students)
    ? parentDoc.linked_students.map((id: any) => String(id)).filter(Boolean)
    : [];

  if (linkedStudentIds.length === 0) {
    return {
      verified: true,
      parentDoc,
      parentName: parentDoc.name,
      parentId: String(parentDoc.record_id || parentDoc._id),
      parentUserId: parentDoc.user_id,
      students: [],
      notes: 'Parent account verified, but no student records are currently linked to this guardian profile.',
    };
  }

  const students = await StudentModel.find({
    $or: [
      { record_id: { $in: linkedStudentIds } },
      { admission_no: { $in: linkedStudentIds } },
      ...(linkedStudentIds.some(id => mongoose.Types.ObjectId.isValid(id))
        ? [{ _id: { $in: linkedStudentIds.filter(id => mongoose.Types.ObjectId.isValid(id)) } }]
        : []),
    ],
  }).lean();

  return {
    verified: true,
    parentDoc,
    parentName: parentDoc.name,
    parentId: String(parentDoc.record_id || parentDoc._id),
    parentUserId: parentDoc.user_id,
    students,
    notes: `Parent identity verified: ${parentDoc.name} (${students.length} linked student${students.length === 1 ? '' : 's'}).`,
  };
}

/**
 * 3. Fetch the actual current month's fee records from MongoDB for linked students
 */
export async function fetchLinkedStudentsFeeRecords(students: any[]): Promise<FamilyFeeAggregate> {
  const summaries: StudentFeeSummary[] = [];

  let totalTuition = 0;
  let totalCharges = 0;
  let totalPayable = 0;
  let totalPaid = 0;
  let totalRemainingBalance = 0;
  let commonDueDate = '';

  for (const std of students) {
    const stdIdKeys = [
      String(std.record_id || ''),
      String(std.admission_no || ''),
      String(std._id || ''),
    ].filter(Boolean);

    // Retrieve latest fee records for this student from FeeModel
    const feeDoc = await FeeModel.findOne({
      student_id: { $in: stdIdKeys },
    })
      .sort({ year: -1, created_at: -1, _id: -1 })
      .lean();

    if (feeDoc) {
      const tuition = Number(feeDoc.tuition_fee || 0);
      const admission = Number(feeDoc.admission_fee || 0);
      const other = Number(feeDoc.other_charges || 0);
      const total = Number(feeDoc.total_amount || 0);
      const paid = Number(feeDoc.paid_amount || 0);
      const pending = Number(feeDoc.pending_amount || (total - paid));
      const dueDate = String(feeDoc.due_date || '10th of the month');

      totalTuition += tuition;
      totalCharges += other + admission;
      totalPayable += total;
      totalPaid += paid;
      totalRemainingBalance += pending;
      if (!commonDueDate) commonDueDate = dueDate;

      summaries.push({
        student_id: String(std.record_id || std.admission_no || std._id),
        admission_no: std.admission_no || '',
        roll_no: std.roll_no || '',
        student_name: std.full_name || feeDoc.student_name,
        class_name: std.class_name || feeDoc.class_name,
        father_name: std.father_name || '',
        fee_month: feeDoc.fee_month || 'Current Month',
        year: feeDoc.year || new Date().getFullYear(),
        tuition_fee: tuition,
        admission_fee: admission,
        other_charges: other,
        total_amount: total,
        paid_amount: paid,
        pending_amount: pending,
        due_date: dueDate,
        status: feeDoc.status || (pending <= 0 ? 'Paid' : 'Unpaid'),
      });
    } else {
      // No fee record generated yet for this student
      summaries.push({
        student_id: String(std.record_id || std.admission_no || std._id),
        admission_no: std.admission_no || '',
        roll_no: std.roll_no || '',
        student_name: std.full_name,
        class_name: std.class_name,
        father_name: std.father_name || '',
        fee_month: 'Current Session',
        year: new Date().getFullYear(),
        tuition_fee: 0,
        admission_fee: 0,
        other_charges: 0,
        total_amount: 0,
        paid_amount: 0,
        pending_amount: 0,
        due_date: '10th of the month',
        status: 'Not generated',
      });
    }
  }

  return {
    students: summaries,
    totalTuition,
    totalCharges,
    totalPayable,
    totalPaid,
    totalRemainingBalance,
    allPaid: summaries.length > 0 && summaries.every(summary => summary.status === 'Paid'),
    hasFeeRecords: summaries.some(summary => summary.status !== 'Not generated'),
    dueDate: commonDueDate || '',
  };
}

/**
 * 4. Generate AI Fee & Contact Inquiry Reply
 */
export async function generateAiInquiryReply(
  inquiry: IContactMessage,
  adminUser?: any
): Promise<{
  draftReply: string;
  intent: string;
  isFeeInquiry: boolean;
  parentVerified: boolean;
  verificationNotes: string;
  feeData?: FamilyFeeAggregate;
  attendanceData?: FamilyAttendanceInquiryReport;
}> {
  const { intent, isFeeInquiry } = detectInquiryIntent(inquiry.subject, inquiry.message);
  const settings = (await SchoolSettingsModel.findOne().lean()) || {
    school_name: 'Shawan School & College',
    phone: '+92 300 0000000',
    email: 'info@shawanschool.edu.pk',
  };

  let parentVerification: ParentVerificationResult = {
    verified: false,
    students: [],
    notes: 'Inquiry sender identity has not been verified as a parent.',
  };

  let feeData: FamilyFeeAggregate | undefined;
  let attendanceData: FamilyAttendanceInquiryReport | undefined;
  const isAttendanceInquiry = intent === 'attendance_inquiry';
  const isStudentSender = inquiry.sender_role === 'student';
  let studentSender: IStudent | null = null;

  if (isStudentSender && inquiry.sender_user_id) {
    studentSender = await StudentModel.findOne({ user_id: String(inquiry.sender_user_id) });
    if (!studentSender && inquiry.sender_student_id) {
      const studentId = String(inquiry.sender_student_id);
      const studentLookup: Record<string, unknown>[] = [{ record_id: studentId }];
      if (mongoose.Types.ObjectId.isValid(studentId)) {
        studentLookup.push({ _id: new mongoose.Types.ObjectId(studentId) });
      }
      studentSender = await StudentModel.findOne({ $or: studentLookup });
    }
  }

  let draftReply = '';

  if (isStudentSender) {
    // Student inquiries must never fall back to a parent matched by email or phone.
    if (isAttendanceInquiry) {
      if (studentSender) {
        attendanceData = await fetchLinkedStudentsAttendanceRecords([studentSender]);
      }
      draftReply = buildStudentAttendanceInquiryReply(
        studentSender,
        attendanceData,
        inquiry.name,
        settings.school_name
      );
    } else if (isFeeInquiry) {
      draftReply = [
        `Assalam-o-Alaikum ${studentSender?.full_name || inquiry.name || 'Student'},`,
        '',
        `Thank you for contacting ${settings.school_name}.`,
        '',
        'This student inquiry cannot access a parent or guardian financial account. Please check your own Student Portal Fee section or contact the Accounts Office to verify your personal fee voucher. No parent fee details have been included in this reply.',
        '',
        'Regards,',
        'Office of Accounts & Student Records',
        settings.school_name,
      ].join('\n');
    }
  } else if (isFeeInquiry || isAttendanceInquiry) {
    // Only the authenticated parent account ID may authorize linked-child records.
    parentVerification = await verifyInquiryParent(inquiry, true);
    if (parentVerification.verified && parentVerification.students.length > 0) {
      if (isFeeInquiry) feeData = await fetchLinkedStudentsFeeRecords(parentVerification.students);
      if (isAttendanceInquiry) attendanceData = await fetchLinkedStudentsAttendanceRecords(parentVerification.students);
    }
    if (isAttendanceInquiry) {
      draftReply = buildAttendanceInquiryReply(
        parentVerification.parentName,
        inquiry.name,
        parentVerification,
        attendanceData,
        settings.school_name
      );
    }
  }

  // Update inquiry model with intent and verification state
  inquiry.intent = intent;
  inquiry.ai_intent_analysis = {
    is_fee_inquiry: isFeeInquiry,
    parent_verified: parentVerification.verified,
    verification_notes: parentVerification.notes,
    student_count: parentVerification.students.length,
  };
  if (parentVerification.verified) {
    inquiry.verified_parent_id = parentVerification.parentId;
    inquiry.verified_parent_name = parentVerification.parentName;
    inquiry.verified_student_ids = parentVerification.students.map(s => String(s.record_id || s.admission_no || s._id));
  }

  // Try Gemini generation first, fallback to institutional template if not available
  const ai = getGeminiClient();
  // Attendance reports use database rows directly; AI is bypassed so it cannot
  // invent dates, statuses, or attendance percentages.
  if (ai && isFeeInquiry && feeData?.hasFeeRecords && feeData.students.every(student => student.status !== 'Not generated')) {
    try {
      const promptParts: string[] = [
        `You are the Senior Administrative and Accounts Officer at ${settings.school_name}, Paharpur, Dera Ismail Khan, Pakistan.`,
        `A parent/inquirer named "${inquiry.name}" (Email: "${inquiry.email}", Phone: "${inquiry.phone}") submitted an official inquiry:`,
        `Subject: "${inquiry.subject}"`,
        `Message: "${inquiry.message}"`,
        '',
        `Inquiry Type Identified: ${intent}`,
      ];

      if (isFeeInquiry) {
        if (!parentVerification.verified) {
          promptParts.push(
            'PARENT VERIFICATION STATUS: UNVERIFIED.',
            'CRITICAL SECURITY RULE: You must NOT reveal any student or fee financial figures to an unverified sender.',
            'Instruct the sender politely that due to student privacy regulations, official fee statements and challan balances are only accessible to verified parents via the Shawan Parent Portal or in-person at the School Accounts Office with student admission documents.'
          );
        } else if (parentVerification.students.length === 0) {
          promptParts.push(
            `PARENT VERIFICATION STATUS: VERIFIED (${parentVerification.parentName}), but no active student records are linked to this profile.`,
            'Politely explain that their parent account is verified but has zero linked students. Ask them to link their child using Admission Number & DOB in the portal or contact the registrar.'
          );
        } else if (feeData?.hasFeeRecords) {
          promptParts.push(
            `PARENT VERIFICATION STATUS: VERIFIED GUARDIAN (${parentVerification.parentName}).`,
            'ACTUAL MONGODB DATABASE FEE RECORDS (Use ONLY these exact numbers, NEVER guess or modify):',
            JSON.stringify(feeData, null, 2),
            '',
            'INSTRUCTIONS FOR RESPONSE:',
            '1. Greet the verified parent respectfully (e.g. "Assalam-o-Alaikum [Parent Name]").',
            '2. Provide a clear, clean itemized breakdown for each child: Student Name, Class, Tuition Fee (PKR), Other Charges (PKR), Total (PKR), Paid (PKR), and Remaining Balance (PKR).',
            '3. State the total family remaining balance due.',
            '4. State the payment due date and note that fee vouchers can be paid via authorized bank deposit, Easypaisa/JazzCash, or on-campus accounts desk.',
            '5. Close with a warm, formal sign-off: "Office of Accounts & Administration, Shawan School and College".'
          );
        }
      } else {
        promptParts.push(
          'Provide a polite, accurate, institutional response to their general inquiry.',
          `School Information: ${settings.school_name}, Paharpur, D.I. Khan. Contact: ${settings.phone}, Email: ${settings.email}.`,
          'Tone: Warm, formal, helpful, professional.'
        );
      }

      const response = await ai.models.generateContent({
        model: 'gemini-3.8-flash',
        contents: promptParts.join('\n'),
      });

      if (response && response.text) {
        draftReply = response.text.trim();
      }
    } catch (geminiErr: any) {
      console.warn('[AI Inquiry Engine] Gemini generation fallback:', sanitizeErrorMessage(geminiErr?.message || 'Gemini error'));
    }
  }

  // Deterministic institutional fallback if Gemini is unconfigured or failed
  if (!draftReply) {
    if (isFeeInquiry) {
      if (!parentVerification.verified) {
        draftReply = [
          `Assalam-o-Alaikum ${inquiry.name || 'Respected Parent'},`,
          '',
          `Thank you for contacting ${settings.school_name}.`,
          '',
          'In accordance with institutional student privacy policies, specific fee statements, voucher dues, and financial records can only be disclosed to verified parents or guardians.',
          '',
          'To view the exact fee breakdown for your child:',
          '1. Please sign in to the official Shawan Parent Portal using your registered email.',
          '2. If you have not registered yet, you can create a Parent Account and link your child using their Admission Number.',
          '3. Alternatively, you may visit our campus Accounts Counter on Rangpur Road, Paharpur during office hours (Monday – Saturday) with your child\'s admission card.',
          '',
          'We look forward to assisting you.',
          '',
          'Warm regards,',
          'Office of Accounts & Administration',
          settings.school_name,
        ].join('\n');
      } else if (feeData && feeData.hasFeeRecords && feeData.students.length > 0) {
        const studentLines = feeData.students
          .map(
            s => s.status === 'Not generated'
              ? `• ${s.student_name} (${s.class_name}, Roll No: ${s.roll_no || 'N/A'}): No fee voucher is saved; amount and payment status are unconfirmed.`
              : `• ${s.student_name} (${s.class_name}, Roll No: ${s.roll_no || 'N/A'}):\n` +
                `  - Tuition Fee: PKR ${s.tuition_fee.toLocaleString()}\n` +
                `  - Other Applicable Charges: PKR ${s.other_charges.toLocaleString()}\n` +
                `  - Total Voucher: PKR ${s.total_amount.toLocaleString()}\n` +
                `  - Amount Paid: PKR ${s.paid_amount.toLocaleString()}\n` +
                `  - Remaining Balance: PKR ${s.pending_amount.toLocaleString()}\n` +
                `  - Due Date: ${s.due_date} [Status: ${s.status}]`
          )
          .join('\n\n');

        draftReply = [
          `Assalam-o-Alaikum ${parentVerification.parentName || inquiry.name},`,
          '',
          `Thank you for contacting the Accounts Office at ${settings.school_name}. Here is the current fee status for your verified linked children:`,
          '',
          studentLines,
          '',
          '--------------------------------------------------',
          `TOTAL OUTSTANDING BALANCE: PKR ${feeData.totalRemainingBalance.toLocaleString()}`,
          `PAYMENT DUE DATE: ${feeData.dueDate}`,
          '--------------------------------------------------',
          '',
          feeData.allPaid
            ? 'All current fee dues for your children are fully settled. Thank you for your timely payment.'
            : 'Please ensure payment is deposited by the due date. Fee vouchers can be deposited at our designated bank counter, via online transfer, or in person at the school accounts counter.',
          '',
          'If you have any questions or require a concession review, please feel free to contact the accounts office.',
          '',
          'Sincerely,',
          'Office of Accounts & Student Records',
          settings.school_name,
        ].join('\n');
      } else if (parentVerification.verified && parentVerification.students.length === 0) {
        draftReply = [
          `Assalam-o-Alaikum ${parentVerification.parentName || inquiry.name || 'Respected Parent'},`,
          '',
          'Your parent account is verified, but no student is currently linked to it. Please link your child in the Parent Portal before requesting a fee statement.',
          '',
          'No fee amount or payment status can be confirmed until the correct student record is linked and the Accounts Office has saved the official voucher.',
          '',
          'Regards,',
          'Office of Accounts & Administration',
          settings.school_name,
        ].join('\n');
      } else if (feeData && !feeData.hasFeeRecords) {
      draftReply = [
        `Assalam-o-Alaikum ${parentVerification.parentName || inquiry.name || 'Respected Parent'},`,
        '',
        `Your guardian account is verified, but no fee voucher or fee ledger entry is currently saved for your linked child or children in ${settings.school_name}.`,
        '',
        'This does not mean the fee balance is zero or that the fees are paid. The Accounts Office must generate or verify the official voucher before an amount or payment status can be confirmed.',
        '',
        'Regards,',
        'Office of Accounts & Administration',
        settings.school_name,
      ].join('\n');
      }
    } else {
      draftReply = [
        `Assalam-o-Alaikum ${inquiry.name || 'Respected Visitor'},`,
        '',
        `Thank you for contacting ${settings.school_name}.`,
        '',
        `We have received your message about "${inquiry.subject || 'your inquiry'}". The relevant school office must verify the requested information from official records before a factual answer can be provided.`,
        '',
        'No unverified dates, fees, schedules, policies, or student details are being assumed in this reply. Your inquiry is awaiting review by the school administration. Please check the portal for an approved response or contact the school using its officially published contact details.',
        '',
        'Regards,',
        'School Administration',
        settings.school_name,
      ].join('\n');
    }
  }

  // Save the draft on the inquiry
  inquiry.ai_draft_reply = draftReply;
  inquiry.ai_generated_at = new Date();
  inquiry.status = 'Awaiting Admin Approval';
  await inquiry.save();

  if (adminUser) {
    await AuditLogModel.create({
      user_id: adminUser.id,
      user_name: adminUser.name,
      user_role: adminUser.role,
      action: 'Generated AI Reply for Inquiry',
      target_type: 'ContactMessage',
      target_id: inquiry.record_id || String(inquiry._id),
      details: `Generated AI reply draft for inquiry "${inquiry.subject}" (Intent: ${intent}, Verified: ${parentVerification.verified})`,
      timestamp: new Date().toISOString(),
    }).catch(() => {});
  }

  return {
    draftReply,
    intent,
    isFeeInquiry,
    parentVerified: parentVerification.verified,
    verificationNotes: parentVerification.notes,
    feeData,
    attendanceData,
  };
}

/**
 * 5. Approve & Send Response
 */
export async function dispatchApprovedReply(
  inquiryId: string,
  replyMessage: string,
  adminUser: any,
  sendEmail: boolean = true
): Promise<{ success: boolean; inquiry: any; emailSent: boolean; notificationSent: boolean }> {
  const query = mongoose.Types.ObjectId.isValid(inquiryId)
    ? { $or: [{ _id: inquiryId }, { record_id: inquiryId }] }
    : { record_id: inquiryId };

  const inquiry = await ContactMessageModel.findOne(query);
  if (!inquiry) {
    throw new Error('Inquiry message not found');
  }

  const cleanReply = String(replyMessage || '').trim();
  if (!cleanReply) {
    throw new Error('Reply message cannot be empty');
  }

  const replyId = `rep_${Date.now()}_${Math.floor(100 + Math.random() * 900)}`;
  let emailSent = false;
  let notificationSent = false;

  // 1. Deliver the reply only to the authenticated account that submitted the inquiry.
  const isStudentInquiry = inquiry.sender_role === 'student';
  const targetUserId = isStudentInquiry ? inquiry.sender_user_id : inquiry.parent_user_id;
  const targetRole = isStudentInquiry ? 'student' : 'parent';
  if (targetUserId) {
    try {
      await NotificationModel.create({
        user_id: targetUserId,
        role: targetRole,
        title: `Reply: ${inquiry.subject || 'School Inquiry'}`,
        message: cleanReply.length > 180 ? `${cleanReply.slice(0, 180)}...` : cleanReply,
        read: false,
        link: '/portal',
      });
      notificationSent = true;
    } catch (notifErr) {
      console.warn('[Inquiry Notification Error]', sanitizeErrorMessage(String(notifErr)));
    }
  }

  // Student inquiries are delivered in their own portal, not to a guardian email
  // address that may have been shared on the student's contact profile.
  if (!isStudentInquiry && sendEmail && inquiry.email && isEmailConfigured()) {
    try {
      const transport = await openAuthenticatedEmailTransport();
      await transport.sendInquiryReplyMail({
        toEmail: inquiry.email,
        recipientName: inquiry.name,
        referenceNo: inquiry.reference_no || 'INQ',
        subject: inquiry.subject,
        replyMessage: cleanReply,
      });
      await transport.close();
      emailSent = true;
    } catch (emailErr: any) {
      console.warn('[Inquiry Email Provider Error]', sanitizeErrorMessage(emailErr?.message || 'email provider delivery failed'));
    }
  }

  // 3. Append to conversation history
  inquiry.replies.push({
    id: replyId,
    sender_type: 'admin',
    sender_id: adminUser.id,
    sender_name: adminUser.name || 'Administration',
    message: cleanReply,
    created_at: new Date(),
    sent_via_email: emailSent,
    sent_via_notification: notificationSent,
    approved_by_id: adminUser.id,
    approved_by_name: adminUser.name,
  });

  inquiry.replied = true;
  inquiry.status = 'Replied';
  inquiry.read = true;
  await inquiry.save();

  // 4. Audit Log
  await AuditLogModel.create({
    user_id: adminUser.id,
    user_name: adminUser.name,
    user_role: adminUser.role,
    action: 'Approved & Sent Inquiry Reply',
    target_type: 'ContactMessage',
    target_id: inquiry.record_id || String(inquiry._id),
    details: `Admin approved reply to inquiry "${inquiry.subject}" (${inquiry.reference_no}). Email sent: ${emailSent}, In-app notification sent: ${notificationSent}`,
    timestamp: new Date().toISOString(),
  }).catch(() => {});

  return {
    success: true,
    inquiry,
    emailSent,
    notificationSent,
  };
}
