import {
  User,
  Student,
  Teacher,
  ClassItem,
  SubjectItem,
  AdmissionApplication,
  AttendanceRecord,
  FeeRecord,
  TimetableEntry,
  Exam,
  ResultRecord,
  Announcement,
  SchoolEvent,
  GalleryItem,
  ContactMessage,
  SchoolSettings,
  MongoServerStatus,
  SupabaseServerStatus,
  TeacherTask,
  HomeworkItem,
  HomeworkSubmission,
  LeaveRequest,
  InventoryItem,
  InventoryMovement,
  LessonPlan,
  ParentTeacherMeeting,
  StudentDocumentRequest,
  PermissionConsent,
  StudentBehaviorRecord,
  StudentSupportRequest,
  StudentExitRequest,
  StudentPickupContact,
  AttendanceCorrectionRequest,
  TeacherLeaveRequest,
  StaffTraining,
  StaffPerformanceReview,
  StaffWorkloadAnalytics,
  TeacherSignupRequest,
  PaymentTransaction,
  RefundHistoryItem,
  PaymentSettings,
  OutstandingFeeSummary,
  ExpenseRecord,
  PayrollRecord,
  LibraryBook,
  LibraryLoan,
  TransportOverview,
  TransportVehicle,
  TransportRoute,
  TransportAssignment,
  VerifiedFeeCollectionRecord,
} from '../types';

const LEGACY_LOCALSTORAGE_TOKEN_KEY = 'shawan_auth_token';
const EPHEMERAL_FALLBACK_KEY = 'shawan_ephemeral_bearer_fallback';
let memoryFallbackToken: string | null = null;

// Proactively purge any legacy plaintext JWT previously stored in persistent localStorage
try {
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.removeItem(LEGACY_LOCALSTORAGE_TOKEN_KEY);
  }
} catch {
  // Ignore storage access errors in restricted environments
}

function normalizeApiBaseUrl(raw: unknown): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^['"]+|['"]+$/g, '')
    .trim()
    .replace(/\/+$/, '');
  if (!cleaned) return '';
  if (!/^https?:\/\//i.test(cleaned) && !cleaned.startsWith('/')) {
    return `https://${cleaned}`;
  }
  return cleaned;
}

const RAW_API_BASE = normalizeApiBaseUrl((import.meta as any).env?.VITE_API_BASE_URL);

export function buildApiUrl(endpoint: string): string {
  const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  if (!RAW_API_BASE) {
    return `/api${cleanEndpoint}`;
  }
  if (RAW_API_BASE.endsWith('/api')) {
    return `${RAW_API_BASE}${cleanEndpoint}`;
  }
  return `${RAW_API_BASE}/api${cleanEndpoint}`;
}

export function resolveBackendUrl(urlPath: string): string {
  if (!urlPath || /^https?:\/\//i.test(urlPath) || urlPath.startsWith('data:')) {
    return urlPath;
  }
  if (!RAW_API_BASE) {
    return urlPath;
  }
  const backendOrigin = RAW_API_BASE.replace(/\/api$/, '');
  return `${backendOrigin}${urlPath.startsWith('/') ? urlPath : `/${urlPath}`}`;
}

export const getStoredToken = (): string | null => {
  if (memoryFallbackToken) return memoryFallbackToken;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage.getItem(EPHEMERAL_FALLBACK_KEY);
    }
  } catch {
    // Ignore storage access restrictions
  }
  return null;
};

export const setStoredToken = (token: string): void => {
  memoryFallbackToken = token;
  try {
    if (typeof window !== 'undefined') {
      window.localStorage?.removeItem(LEGACY_LOCALSTORAGE_TOKEN_KEY);
      window.sessionStorage?.setItem(EPHEMERAL_FALLBACK_KEY, token);
    }
  } catch {
    // Ignore storage access restrictions
  }
};

export const removeStoredToken = (): void => {
  memoryFallbackToken = null;
  try {
    if (typeof window !== 'undefined') {
      window.localStorage?.removeItem(LEGACY_LOCALSTORAGE_TOKEN_KEY);
      window.sessionStorage?.removeItem(EPHEMERAL_FALLBACK_KEY);
    }
  } catch {
    // Ignore storage access restrictions
  }
};

async function request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const fallbackToken = getStoredToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string>),
  };

  if (fallbackToken && !headers['Authorization']) {
    headers['Authorization'] = `Bearer ${fallbackToken}`;
  }

  const res = await fetch(buildApiUrl(endpoint), {
    credentials: 'include',
    ...options,
    headers,
  });

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  let data: any = {};
  let parsedJson = false;
  try {
    data = await res.json();
    parsedJson = true;
  } catch {
    data = {};
  }

  if (!res.ok) {
    if (res.status === 401) {
      removeStoredToken();
    }
    const defaultMsg =
      res.status === 404
        ? 'Backend API endpoint not found (HTTP 404). If deployed on Vercel, ensure VITE_API_BASE_URL is set in Vercel to your Railway backend URL.'
        : res.status === 503
        ? 'Institutional database is currently unavailable (HTTP 503).'
        : `Request failed with status ${res.status}`;
    const errorMsg = data?.error || data?.message || defaultMsg;
    const err = new Error(errorMsg) as any;
    err.status = res.status;
    throw err;
  }

  if (!parsedJson || contentType.includes('text/html')) {
    throw new Error(
      'Invalid API response received (expected JSON, received HTML/non-JSON). Please verify VITE_API_BASE_URL points to the backend server.'
    );
  }

  return data as T;
}

/**
 * Prefers the secure HttpOnly session cookie set by the backend.
 * Retains an ephemeral tab-scoped Bearer fallback ONLY when strict cross-origin
 * third-party cookie blocking prevents the browser from sending the HttpOnly cookie.
 */
export async function establishAuthenticatedSession(fallbackToken?: string): Promise<{
  user: User;
  studentProfile?: Student | null;
  teacherProfile?: Teacher | null;
}> {
  removeStoredToken();
  try {
    return await request<{ user: User; studentProfile?: Student | null; teacherProfile?: Teacher | null }>('/auth/me');
  } catch (cookieErr) {
    if (!fallbackToken) {
      throw cookieErr;
    }
    setStoredToken(fallbackToken);
    return await request<{ user: User; studentProfile?: Student | null; teacherProfile?: Teacher | null }>('/auth/me');
  }
}

export interface AdminRefundRequest {
  id: string;
  refund_reference: string;
  payment_reference: string;
  original_receipt_no: string;
  fee_id: string;
  student_id: string;
  refund_amount: number;
  currency: string;
  reason: string;
  requested_by_name: string;
  requested_by_role: string;
  approval_status: 'Pending' | 'Approved' | 'Rejected';
  reviewed_by_name?: string;
  reviewed_by_role?: string;
  reviewed_at?: string;
  rejection_reason?: string;
  disbursement_status: string;
  disbursement_method?: string;
  disbursement_reference?: string;
  disbursed_at?: string;
  disbursement_note?: string;
  disbursed_by_name?: string;
  created_at?: string;
}

export const api = {
  // Auth
  login: (email: string, password: string) =>
    request<{ token: string; user: User }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),

  logout: () =>
    request<{ message: string }>('/auth/logout', {
      method: 'POST',
    }),

  changePassword: (current_password: string, new_password: string) =>
    request<{ message: string; token: string }>('/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ current_password, new_password }),
    }),

  adminResetPassword: (target: { user_id?: string; email?: string; new_password: string }) =>
    request<{ message: string; user: User }>('/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify(target),
    }),

  requestPasswordReset: (email: string) =>
    request<{ message: string }>('/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),

  verifyResetToken: (token: string) =>
    request<{ valid: boolean; email?: string; error?: string; message?: string }>(
      `/auth/verify-reset-token?token=${encodeURIComponent(token)}`
    ),

  confirmPasswordReset: (data: { token: string; new_password: string; confirm_password: string }) =>
    request<{ message: string }>('/auth/confirm-reset-password', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  registerStudent: (data: {
    full_name: string;
    email: string;
    password: string;
    confirm_password: string;
    dob?: string;
    gender?: string;
    father_name: string;
    phone?: string;
    address?: string;
    class_name: string;
    section?: string;
  }) =>
    request<{ token: string; user: User; studentProfile: Student }>('/auth/register-student', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  registerParent: (data: {
    full_name: string;
    email: string;
    password: string;
    confirm_password: string;
    phone?: string;
    address?: string;
    child_admission_no?: string;
    child_dob?: string;
  }) =>
    request<{ token: string; user: User; linked_students: Student[] }>('/auth/register-parent', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  registerTeacher: (data: {
    full_name: string;
    father_name?: string;
    email: string;
    password: string;
    confirm_password: string;
    phone?: string;
    cnic?: string;
    qualification: string;
    subject: string;
    specialization?: string;
    experience?: string;
    bio?: string;
    profile_photo?: string;
  }) =>
    request<{ success: boolean; message: string; teacher?: Teacher }>('/auth/register-teacher', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  linkStudentToParent: (admission_no: string, dob: string) =>
    request<{ message: string; student: Student; linked_students: Student[] }>('/parents/link-student', {
      method: 'POST',
      body: JSON.stringify({ admission_no, dob }),
    }),

  // Redesigned verification & linking methods
  findChildToLink: (data: {
    father_name: string;
    student_name: string;
    class_name: string;
    roll_no: string;
  }) =>
    request<{
      count: number;
      matches: Array<{
        id: string;
        full_name: string;
        class_name: string;
        section: string;
        roll_no: string;
      }>;
    }>('/parents/find-child', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  confirmLinkChild: (data: { student_id: string; father_name?: string }) =>
    request<{
      success: boolean;
      message: string;
      student: Student;
      linked_students: Student[];
    }>('/parents/confirm-link-child', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  unlinkChild: (student_id: string) =>
    request<{
      success: boolean;
      message: string;
      linked_students: Student[];
      active_child_id?: string;
    }>('/parents/unlink-child', {
      method: 'POST',
      body: JSON.stringify({ student_id }),
    }),

  // Admin parent-student relationship management
  getAdminParentLinks: () =>
    request<{
      parents: Array<{
        id: string;
        name: string;
        email: string;
        phone: string;
        linked_students: Student[];
      }>;
      all_students: Array<{
        id: string;
        admission_no: string;
        full_name: string;
        father_name: string;
        class_name: string;
        section: string;
        roll_no: string;
        parent_user_id?: string;
      }>;
    }>('/admin/parent-links'),

  adminLinkParentStudent: (parent_id: string, student_id: string) =>
    request<{ success: boolean; message: string }>('/admin/parent-links/link', {
      method: 'POST',
      body: JSON.stringify({ parent_id, student_id }),
    }),

  adminUnlinkParentStudent: (parent_id: string, student_id: string) =>
    request<{ success: boolean; message: string }>('/admin/parent-links/unlink', {
      method: 'POST',
      body: JSON.stringify({ parent_id, student_id }),
    }),

  getMyStudents: () => request<Student[]>('/parents/my-students'),

  getCurrentUser: () =>
    request<{ user: User; studentProfile?: Student; teacherProfile?: Teacher; linkedStudents?: Student[] }>('/auth/me'),

  // Dashboard Stats
  getDashboardStats: () =>
    request<{
      totalStudents: number;
      totalTeachers: number;
      pendingAdmissions: number;
      approvedAdmissions: number;
      todayMarked: number;
      presentToday: number;
      attendanceRate: number;
      totalPendingFee: number;
      totalCollectedFee: number;
      upcomingEvents: number;
      totalAnnouncements: number;
      unreadMessages: number;
      recentAnnouncements: Announcement[];
      recentAdmissions: AdmissionApplication[];
      recentFees: FeeRecord[];
    }>('/dashboard/stats'),

  // Settings / CMS
  getSettings: () => request<SchoolSettings>('/settings'),
  updateSettings: (settings: Partial<SchoolSettings>) =>
    request<{ message: string; settings: SchoolSettings }>('/settings', {
      method: 'PUT',
      body: JSON.stringify(settings),
    }),

  // Students
  getStudents: (params?: { search?: string; class_name?: string; section?: string; status?: string }) => {
    const query = new URLSearchParams(params as Record<string, string>).toString();
    return request<Student[]>(`/students${query ? `?${query}` : ''}`);
  },
  getStudentById: (id: string) =>
    request<{
      student: Student;
      attendance: AttendanceRecord[];
      fees: FeeRecord[];
      results: ResultRecord[];
      timetable: TimetableEntry[];
    }>(`/students/${id}`),
  createStudent: (student: Partial<Student>) =>
    request<Student>('/students', { method: 'POST', body: JSON.stringify(student) }),
  updateStudent: (id: string, student: Partial<Student>) =>
    request<Student>(`/students/${id}`, { method: 'PUT', body: JSON.stringify(student) }),
  deleteStudent: (id: string) =>
    request<{ message: string; student: Student }>(`/students/${id}`, { method: 'DELETE' }),

  // Teachers
  getTeachers: () => request<Teacher[]>('/teachers'),
  createTeacher: (teacher: Partial<Teacher> & { password?: string }) =>
    request<{ teacher: Teacher; account_created?: boolean; temporary_password?: string }>('/teachers', {
      method: 'POST',
      body: JSON.stringify(teacher),
    }),
  updateTeacher: (id: string, teacher: Partial<Teacher>) =>
    request<Teacher>(`/teachers/${id}`, { method: 'PUT', body: JSON.stringify(teacher) }),
  deleteTeacher: (id: string) =>
    request<{ message: string; teacher: Teacher }>(`/teachers/${id}`, { method: 'DELETE' }),

  // Classes & Subjects
  getClasses: () => request<ClassItem[]>('/classes'),
  createClass: (cls: Partial<ClassItem>) =>
    request<ClassItem>('/classes', { method: 'POST', body: JSON.stringify(cls) }),
  updateClass: (id: string, cls: Partial<ClassItem>) =>
    request<ClassItem>(`/classes/${id}`, { method: 'PUT', body: JSON.stringify(cls) }),
  deleteClass: (id: string) =>
    request<{ message: string; item: ClassItem }>(`/classes/${id}`, { method: 'DELETE' }),

  getSubjects: (className?: string) =>
    request<SubjectItem[]>(`/subjects${className ? `?class_name=${encodeURIComponent(className)}` : ''}`),
  createSubject: (sub: Partial<SubjectItem>) =>
    request<SubjectItem>('/subjects', { method: 'POST', body: JSON.stringify(sub) }),
  updateSubject: (id: string, sub: Partial<SubjectItem>) =>
    request<SubjectItem>(`/subjects/${id}`, { method: 'PUT', body: JSON.stringify(sub) }),
  deleteSubject: (id: string) =>
    request<{ message: string; item: SubjectItem }>(`/subjects/${id}`, { method: 'DELETE' }),

  // Sections
  getSections: (className?: string) =>
    request<any[]>(`/sections${className ? `?class_name=${encodeURIComponent(className)}` : ''}`),
  createSection: (sec: { name: string; class_name: string; capacity?: number; room?: string; teacher_name?: string }) =>
    request<any>('/sections', { method: 'POST', body: JSON.stringify(sec) }),
  updateSection: (id: string, sec: any) =>
    request<any>(`/sections/${id}`, { method: 'PUT', body: JSON.stringify(sec) }),
  deleteSection: (id: string) =>
    request<{ message: string; item: any }>(`/sections/${id}`, { method: 'DELETE' }),

  // Teacher Assignments
  getTeacherAssignments: (params?: { teacher_id?: string; class_name?: string; section?: string; subject?: string }) => {
    const query = new URLSearchParams(params as Record<string, string>).toString();
    return request<any[]>(`/admin/teacher-assignments${query ? `?${query}` : ''}`);
  },
  createTeacherAssignment: (data: { teacher_id: string; class_name: string; section: string; subject: string; academic_session?: string }) =>
    request<any>('/admin/teacher-assignments', { method: 'POST', body: JSON.stringify(data) }),
  deleteTeacherAssignment: (id: string) =>
    request<{ message: string; assignment: any }>(`/admin/teacher-assignments/${id}`, { method: 'DELETE' }),

  // Enrollment Management
  getEnrollments: (params?: { student_id?: string; class_name?: string; section?: string; academic_year?: string; status?: string }) => {
    const query = new URLSearchParams(params as Record<string, string>).toString();
    return request<any[]>(`/admin/enrollments${query ? `?${query}` : ''}`);
  },
  getEnrollmentHistory: (studentId: string) =>
    request<any[]>(`/admin/enrollments/history/${encodeURIComponent(studentId)}`),
  createEnrollment: (data: { student_id: string; class_name: string; section?: string; academic_year?: string; roll_no?: string }) =>
    request<any>('/admin/enrollments', { method: 'POST', body: JSON.stringify(data) }),
  transferEnrollment: (data: { student_id: string; new_class_name: string; new_section?: string; reason?: string; academic_year?: string }) =>
    request<any>('/admin/enrollments/transfer', { method: 'POST', body: JSON.stringify(data) }),

  // Admissions
  applyAdmission: (app: Partial<AdmissionApplication>) =>
    request<{ message: string; application_no: string; application: AdmissionApplication }>('/admissions/apply', {
      method: 'POST',
      body: JSON.stringify(app),
    }),
  trackAdmission: (appNo: string) =>
    request<AdmissionApplication>(`/admissions/track/${encodeURIComponent(appNo)}`),
  getAdmissions: (params?: { status?: string; class_applying?: string }) => {
    const query = new URLSearchParams(params as Record<string, string>).toString();
    return request<AdmissionApplication[]>(`/admissions${query ? `?${query}` : ''}`);
  },
  updateAdmissionStatus: (id: string, status: string, remarks?: string, createStudentRecord?: boolean) =>
    request<{ message: string; application: AdmissionApplication }>(`/admissions/${id}/status`, {
      method: 'PUT',
      body: JSON.stringify({ status, remarks, createStudentRecord }),
    }),
  deleteAdmission: (id: string) =>
    request<{ message: string; application: AdmissionApplication }>(`/admissions/${id}`, { method: 'DELETE' }),

  // Attendance
  teacherQrAttendance: (data: { qr_value:string; date:string; class_name:string; section:string }) =>
    request<{ success:boolean; message:string; record:AttendanceRecord }>('/teacher/attendance/qr-checkin', {
      method:'POST', body:JSON.stringify(data),
    }),
  getAttendance: (params?: { date?: string; class_name?: string; section?: string; student_id?: string }) => {
    const query = new URLSearchParams(params as Record<string, string>).toString();
    return request<AttendanceRecord[]>(`/attendance${query ? `?${query}` : ''}`);
  },
  saveBatchAttendance: (date: string, records: any[]) =>
    request<{ message: string }>('/attendance/batch', {
      method: 'POST',
      body: JSON.stringify({ date, records }),
    }),
  getStudentAttendance: (studentId: string) =>
    request<{
      summary: { total: number; present: number; absent: number; late: number; leave: number; percentage: number };
      records: AttendanceRecord[];
    }>(`/attendance/student/${studentId}`),

  // Fees
  getFees: (params?: { student_id?: string; class_name?: string; status?: string; month?: string }) => {
    const query = new URLSearchParams(params as Record<string, string>).toString();
    return request<FeeRecord[]>(`/fees${query ? `?${query}` : ''}`);
  },
  createFeeVoucher: (fee: Partial<FeeRecord>) =>
    request<FeeRecord>('/fees', { method: 'POST', body: JSON.stringify(fee) }),
  recordFeePayment: (id: string, amount: number, method: string, notes?: string) =>
    request<{ message: string; fee: FeeRecord; receipt_no: string }>(`/fees/${id}/pay`, {
      method: 'PUT',
      body: JSON.stringify({ amount, method, notes }),
    }),
  deleteFee: (id: string) =>
    request<{ message: string; item: FeeRecord }>(`/fees/${id}`, { method: 'DELETE' }),

  // Online Fee Payments & Verification Flow
  getFeeSummary: (student_id?: string) =>
    request<OutstandingFeeSummary>(`/parent/fees/summary${student_id ? `?student_id=${encodeURIComponent(student_id)}` : ''}`),
  getPublicPaymentSettings: () =>
    request<PaymentSettings>('/payments/settings'),
  initiateFeePayment: (data: {
    fee_id: string;
    student_id: string;
    amount: number;
    method: string;
    gateway_provider?: string;
    bank_name?: string;
    account_number?: string;
    deposit_date?: string;
    deposit_slip_ref?: string;
    receipt_attachment_url?: string;
    notes?: string;
    parent_phone?: string;
    idempotency_key?: string;
  }) =>
    request<{ message: string; payment: PaymentTransaction; fee: FeeRecord; receipt_no?: string }>('/parent/payments/initiate', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  getParentPaymentHistory: () =>
    request<PaymentTransaction[]>('/parent/payments/history'),
  getParentRefundHistory: () =>
    request<RefundHistoryItem[]>('/parent/refunds/history'),
  getAdminPayments: (params?: {
    status?: string;
    verification_status?: string;
    search?: string;
    limit?: number;
    skip?: number;
  }) => {
    const query = new URLSearchParams(
      Object.entries(params || {})
        .filter(([_, v]) => v !== undefined && v !== '')
        .map(([k, v]) => [k, String(v)])
    ).toString();
    return request<{
      payments: PaymentTransaction[];
      totalCount: number;
      stats: {
        total_collected: number;
        today_collected: number;
        monthly_collected: number;
        pending_approvals_count: number;
        rejected_count: number;
        total_successful: number;
        total_outstanding: number;
      };
    }>(`/admin/payments${query ? `?${query}` : ''}`);
  },
  approveAdminPayment: (id: string) =>
    request<{ message: string; payment: PaymentTransaction; fee: FeeRecord; receipt_no: string }>(`/admin/payments/${id}/approve`, {
      method: 'POST',
    }),
  rejectAdminPayment: (id: string, reason: string) =>
    request<{ message: string; payment: PaymentTransaction }>(`/admin/payments/${id}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  getAdminPaymentSettings: () =>
    request<PaymentSettings>('/admin/payments/settings'),
  updateAdminPaymentSettings: (settings: Partial<PaymentSettings>) =>
    request<{ message: string; settings: PaymentSettings }>('/admin/payments/settings', {
      method: 'PUT',
      body: JSON.stringify(settings),
    }),

  // Timetable
  getTimetable: (params?: { class_name?: string; section?: string; day?: string }) => {
    const query = new URLSearchParams(params as Record<string, string>).toString();
    return request<TimetableEntry[]>(`/timetable${query ? `?${query}` : ''}`);
  },
  createTimetableEntry: (entry: Partial<TimetableEntry>) =>
    request<TimetableEntry>('/timetable', { method: 'POST', body: JSON.stringify(entry) }),
  updateTimetableEntry: (id: string, entry: Partial<TimetableEntry>) =>
    request<TimetableEntry>(`/timetable/${id}`, { method: 'PUT', body: JSON.stringify(entry) }),
  deleteTimetableEntry: (id: string) =>
    request<{ message: string; item: TimetableEntry }>(`/timetable/${id}`, { method: 'DELETE' }),

  // Exams & Results
  getExams: (params?: { class_name?: string }) => {
    const query = new URLSearchParams(params as Record<string, string>).toString();
    return request<Exam[]>(`/exams${query ? `?${query}` : ''}`);
  },
  createExam: (exam: Partial<Exam>) =>
    request<Exam>('/exams', { method: 'POST', body: JSON.stringify(exam) }),
  updateExam: (id: string, exam: Partial<Exam>) =>
    request<Exam>(`/exams/${id}`, { method: 'PUT', body: JSON.stringify(exam) }),
  deleteExam: (id: string) =>
    request<{ message: string; item: Exam }>(`/exams/${id}`, { method: 'DELETE' }),

  getResults: (params?: { exam_id?: string; student_id?: string; class_name?: string }) => {
    const query = new URLSearchParams(params as Record<string, string>).toString();
    return request<ResultRecord[]>(`/results${query ? `?${query}` : ''}`);
  },
  saveResult: (result: Partial<ResultRecord>) =>
    request<ResultRecord>('/results', { method: 'POST', body: JSON.stringify(result) }),
  deleteResult: (id: string) =>
    request<{ message: string; item: ResultRecord }>(`/results/${id}`, { method: 'DELETE' }),
  togglePublishResult: (id: string, published?: boolean) =>
    request<ResultRecord>(`/results/${id}/publish`, { method: 'PATCH', body: JSON.stringify({ published }) }),

  // Announcements & Events
  getMyNoticeAcknowledgements: () => request<Array<{ announcement_id: string; acknowledged_at: string }>>('/announcements/acknowledgements/mine'),
  acknowledgeNotice: (id: string) => request<{ success: boolean; announcement_id: string; acknowledged_at?: string }>(`/announcements/${encodeURIComponent(id)}/acknowledge`, { method: 'POST' }),
  getAnnouncements: (params?: { category?: string; audience?: string }) => {
    const query = new URLSearchParams(params as Record<string, string>).toString();
    return request<Announcement[]>(`/announcements${query ? `?${query}` : ''}`);
  },
  createAnnouncement: (ann: Partial<Announcement>) =>
    request<Announcement>('/announcements', { method: 'POST', body: JSON.stringify(ann) }),
  deleteAnnouncement: (id: string) =>
    request<{ message: string; item: Announcement }>(`/announcements/${id}`, { method: 'DELETE' }),

  getEvents: () => request<SchoolEvent[]>('/events'),
  createEvent: (ev: Partial<SchoolEvent>) =>
    request<SchoolEvent>('/events', { method: 'POST', body: JSON.stringify(ev) }),
  updateEvent: (id: string, ev: Partial<SchoolEvent>) =>
    request<SchoolEvent>(`/events/${id}`, { method: 'PUT', body: JSON.stringify(ev) }),
  deleteEvent: (id: string) =>
    request<{ message: string; item: SchoolEvent }>(`/events/${id}`, { method: 'DELETE' }),

  // Gallery
  getGallery: (category?: string) =>
    request<GalleryItem[]>(`/gallery${category ? `?category=${encodeURIComponent(category)}` : ''}`),
  createGalleryItem: (item: Partial<GalleryItem>) =>
    request<GalleryItem>('/gallery', { method: 'POST', body: JSON.stringify(item) }),
  updateGalleryItem: (id: string, item: Partial<GalleryItem>) =>
    request<GalleryItem>(`/gallery/${id}`, { method: 'PUT', body: JSON.stringify(item) }),
  deleteGalleryItem: (id: string) =>
    request<{ message: string; item: GalleryItem }>(`/gallery/${id}`, { method: 'DELETE' }),

  // Contact & Inquiries
  sendContactMessage: (msg: { name: string; email: string; phone: string; subject: string; message: string }) =>
    request<{ message: string; reference_no: string; inquiry: ContactMessage }>('/contact', { method: 'POST', body: JSON.stringify(msg) }),
  getContactMessages: (filter?: { status?: string; q?: string }) => {
    const params = new URLSearchParams();
    if (filter?.status && filter.status !== 'all') params.append('status', filter.status);
    if (filter?.q) params.append('q', filter.q);
    const qs = params.toString();
    return request<ContactMessage[]>(`/contact${qs ? `?${qs}` : ''}`);
  },
  getContactMessage: (id: string) => request<ContactMessage>(`/contact/${id}`),
  markContactRead: (id: string) => request<ContactMessage>(`/contact/${id}/read`, { method: 'PUT' }),
  deleteContactMessage: (id: string) => request<{ message: string; item: ContactMessage }>(`/contact/${id}`, { method: 'DELETE' }),
  updateInquiryStatus: (id: string, status: string) =>
    request<ContactMessage>(`/contact/${id}/status`, { method: 'PUT', body: JSON.stringify({ status }) }),
  verifyInquiryParent: (id: string) =>
    request<{
      verified: boolean;
      is_verified?: boolean;
      parentId?: string;
      parentName?: string;
      parent_name?: string;
      parent?: any;
      students: any[];
      linked_students?: any[];
      notes: string;
    }>(`/contact/${id}/verify-parent`, { method: 'POST' }),
  generateInquiryAiReply: (id: string, options?: { tone?: string }) =>
    request<{
      message: string;
      draftReply: string;
      ai_draft_reply?: string;
      intent: string;
      isFeeInquiry: boolean;
      parentVerified: boolean;
      verificationNotes: string;
      feeData?: any;
      fee_data?: any;
      inquiry: ContactMessage;
    }>(`/contact/${id}/ai-generate-reply`, { method: 'POST', body: JSON.stringify(options || {}) }),
  approveAndSendInquiryReply: (
    id: string,
    payload: { message: string; channel?: 'all' | 'in_app' | 'email' } | string,
    send_email: boolean = true
  ) => {
    const body =
      typeof payload === 'string'
        ? { reply_message: payload, send_email }
        : { reply_message: payload.message, channel: payload.channel, send_email: payload.channel !== 'in_app' };
    return request<{
      message: string;
      inquiry: ContactMessage;
      emailSent: boolean;
      notificationSent: boolean;
    }>(`/contact/${id}/approve-and-send`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  trackInquiry: (referenceNo: string, email?: string) => {
    const query = email ? `?email=${encodeURIComponent(email)}` : '';
    return request<{
      reference_no: string;
      subject: string;
      created_at: string;
      status: string;
      status_description: string;
      has_replies: boolean;
      replies: Array<{ id: string; sender_name: string; message: string; created_at: string }>;
    }>(`/contact/track/${encodeURIComponent(referenceNo)}${query}`);
  },
  getParentInquiries: () => request<ContactMessage[]>('/parent/inquiries'),

  // Users & Audits
  getUsers: () => request<User[]>('/users'),
  createUser: (user: any) => request<User>('/users', { method: 'POST', body: JSON.stringify(user) }),
  getAuditLogs: () => request<any[]>('/audit-logs'),

  // Upload
  uploadFile: async (dataUrl: string, filename: string) => {
    const uploaded = await request<{ url: string; filename: string; size: number; mimeType: string }>('/upload', {
      method: 'POST',
      body: JSON.stringify({ dataUrl, filename }),
    });
    return {
      ...uploaded,
      url: resolveBackendUrl(uploaded.url),
    };
  },

  // MongoDB Atlas Backend Management
  getMongoStatus: () => request<MongoServerStatus>('/mongodb/status'),
  syncAllToMongo: () =>
    request<{ success: boolean; message: string; summary: Record<string, number> }>('/mongodb/sync-all', {
      method: 'POST',
    }),
  testMongoConnection: () =>
    request<{ success: boolean; latencyMs: number; databaseName: string; message: string }>('/mongodb/test-connection'),
  getMongoCollections: () =>
    request<{ name: string; count: number; type: string }[]>('/mongodb/collections'),

  // Legacy Supabase Compatibility Shim (points to live database status)
  getSupabaseStatus: () => request<any>('/mongodb/status'),
  syncAllToSupabase: () =>
    request<{ success: boolean; message: string; summary: Record<string, number> }>('/mongodb/sync-all', {
      method: 'POST',
    }),
  getSupabaseSchema: async (): Promise<string> => {
    return '-- Migrated to MongoDB Atlas Mongoose Collections (users, students, teachers, parents, classes, etc.)';
  },
  getParents: () => request<any[]>('/parents'),

  // Admin-Only AI Assistant
  queryAdminAi: (
    prompt: string,
    contextOptions?: {
      selectedId?: string;
      activeEntity?: {
        type: 'student' | 'teacher';
        id: string;
        name: string;
        className?: string;
        admissionNo?: string;
        rollNo?: string;
      };
      conversationHistory?: Array<{ role: 'user' | 'assistant'; text: string }>;
    }
  ) =>
    request<{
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
      activeEntity?: {
        type: 'student' | 'teacher';
        id: string;
        name: string;
        className?: string;
        admissionNo?: string;
        rollNo?: string;
      };
      aiProviderStatus?: {
        configured: boolean;
        verified: boolean;
        provider: string;
        model?: string;
        message?: string;
      };
    }>('/admin/ai/query', {
      method: 'POST',
      body: JSON.stringify({ prompt, ...(contextOptions || {}) }),
    }),
  getAdminAiStatus: () =>
    request<{
      configured: boolean;
      verified: boolean;
      provider: string;
      model?: string;
      message?: string;
    }>('/admin/ai/status'),
  executeAdminAiAction: (actionType: string, payload: any, confirmed: boolean) =>
    request<{
      success: boolean;
      message: string;
      dispatchedCount?: number;
      recordedCount?: number;
      smsDispatched: boolean;
      auditLogId?: string;
    }>('/admin/ai/execute-action', {
      method: 'POST',
      body: JSON.stringify({ actionType, payload, confirmed }),
    }),
  getAdminAiAuditLogs: () => request<any[]>('/admin/ai/audit-logs'),
  getAdminAiSamplePrompts: () =>
    request<{
      categories: {
        title: string;
        prompts: string[];
      }[];
    }>('/admin/ai/sample-prompts'),

  // Student & Parent Portal AI
  queryPortalAi: (prompt: string) =>
    request<{
      text: string;
      toolUsed?: string;
      disambiguationRequired?: boolean;
      candidates?: Array<{ id: string; name: string; class_name: string; roll_no: string }>;
    }>('/portal/ai/query', {
      method: 'POST',
      body: JSON.stringify({ prompt }),
    }),

  // Real MongoDB Notifications System
  getNotifications: () => request<any[]>('/notifications'),
  getUnreadNotificationCount: () => request<{ unreadCount: number }>('/notifications/unread-count'),
  markNotificationRead: (id: string) =>
    request<any>(`/notifications/${id}/read`, {
      method: 'PUT',
    }),
  markAllNotificationsRead: () =>
    request<{ message: string }>('/notifications/mark-all-read', {
      method: 'PUT',
    }),

  // ==========================================
  // Teacher Portal & Academic Management (Phase 5)
  // ==========================================
  getTeacherDashboard: () =>
    request<{
      teacher: Teacher;
      assignedClasses: string[];
      totalClasses: number;
      totalStudents: number;
      todayTimetable: TimetableEntry[];
      timetableCount: number;
      attendanceStatus: {
        date: string;
        markedToday: boolean;
        markedClasses: string[];
        pendingClasses: string[];
      };
      recentAnnouncements: Announcement[];
      recentActivity: {
        attendance: AttendanceRecord[];
        results: ResultRecord[];
      };
      assignments?: any[];
      isClassTeacher?: boolean;
      classTeacherAssignments?: any[];
      tasks?: TeacherTask[];
      pendingTasksCount?: number;
      unreadNotifsCount?: number;
    }>('/teacher/dashboard'),

  getTeacherProfile: () => request<Teacher>('/teacher/profile'),

  updateTeacherProfile: (profile: Partial<Teacher>) =>
    request<{ message: string; teacher: Teacher }>('/teacher/profile', {
      method: 'PUT',
      body: JSON.stringify(profile),
    }),

  getTeacherClasses: () =>
    request<
      Array<{
        class_name: string;
        grade_level: string;
        stream: string;
        student_count: number;
        sections: string[];
        subject: string;
        todayAttendanceMarked: boolean;
      }>
    >('/teacher/classes'),

  getTeacherStudents: (params?: { class_name?: string; section?: string; search?: string }) => {
    const query = new URLSearchParams(params as Record<string, string>).toString();
    return request<
      Array<
        Student & {
          attendance_percentage: number;
          total_days: number;
          presents: number;
        }
      >
    >(`/teacher/students${query ? `?${query}` : ''}`);
  },

  getTeacherAttendance: (params?: {
    class_name?: string;
    section?: string;
    date?: string;
    filter?: string;
    start_date?: string;
    end_date?: string;
  }) => {
    const query = new URLSearchParams(params as Record<string, string>).toString();
    return request<{
      summary: {
        total: number;
        present: number;
        absent: number;
        late: number;
        leave: number;
        percentage: number;
      };
      records: AttendanceRecord[];
    }>(`/teacher/attendance${query ? `?${query}` : ''}`);
  },

  saveTeacherAttendance: (data: {
    date: string;
    class_name: string;
    section: string;
    records: Array<{
      student_id: string;
      student_name?: string;
      status: 'Present' | 'Absent' | 'Late' | 'Leave';
      remarks?: string;
    }>;
  }) =>
    request<{ success: boolean; message: string; count: number }>('/teacher/attendance', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  getTeacherExams: () => request<Exam[]>('/teacher/exams'),

  getTeacherResults: (params?: { exam_id?: string; class_name?: string; subject?: string }) => {
    const query = new URLSearchParams(params as Record<string, string>).toString();
    return request<{
      summary: {
        totalStudentsTested: number;
        averagePercentage: number;
        highestScore: number;
        lowestScore: number;
        passCount: number;
        failCount: number;
      };
      results: ResultRecord[];
    }>(`/teacher/results${query ? `?${query}` : ''}`);
  },

  saveTeacherResults: (data: {
    exam_id: string;
    exam_title?: string;
    student_id: string;
    subject_name: string;
    total_marks: number;
    obtained_marks: number;
    remarks?: string;
  }) =>
    request<{ success: boolean; message: string; result: ResultRecord }>('/teacher/results', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  getTeacherTimetable: () =>
    request<{
      today: string;
      timetable: TimetableEntry[];
    }>('/teacher/timetable'),

  queryTeacherAi: (prompt: string) =>
    request<{
      text: string;
      toolUsed?: string;
      disambiguationRequired?: boolean;
      candidates?: Array<{ id: string; name: string; class_name: string; roll_no: string }>;
      requiresConfirmation?: boolean;
      pendingAction?: {
        actionType: string;
        title: string;
        description: string;
        payload: any;
      };
    }>('/teacher/ai/query', {
      method: 'POST',
      body: JSON.stringify({ prompt }),
    }),

  executeTeacherAiAction: (actionType: string, payload: any, confirmed: boolean) =>
    request<{ success: boolean; message: string }>('/teacher/ai/execute-action', {
      method: 'POST',
      body: JSON.stringify({ actionType, payload, confirmed }),
    }),

  // Admin Teacher Approval Requests
  getTeacherRequests: () =>
    request<{ requests: TeacherSignupRequest[] }>('/admin/teacher-requests'),

  approveTeacherRequest: (
    id: string,
    data?: {
      classes?: string[];
      subject?: string;
      employment_status?: 'Active' | 'On Leave' | 'Suspended';
      assignments?: Array<{ class_name: string; section: string; subject: string; is_class_teacher?: boolean }>;
      is_class_teacher?: boolean;
      class_teacher_for?: { class_name: string; section: string };
    }
  ) =>
    request<{ success: boolean; message: string; teacher: Teacher }>(`/admin/teacher-requests/${id}/approve`, {
      method: 'POST',
      body: JSON.stringify(data || {}),
    }),

  rejectTeacherRequest: (id: string, data?: { reason?: string }) =>
    request<{ success: boolean; message: string }>(`/admin/teacher-requests/${id}/reject`, {
      method: 'POST',
      body: JSON.stringify(data || {}),
    }),

  // Admin & Teacher Tasks Management
  getAdminTeacherTasks: (params?: { teacher_id?: string; status?: string }) => {
    const query = new URLSearchParams(params as any).toString();
    return request<{ tasks: TeacherTask[] }>(`/admin/teacher-tasks${query ? `?${query}` : ''}`);
  },

  createAdminTeacherTask: (data: {
    title: string;
    description?: string;
    teacher_id: string;
    class_name?: string;
    section?: string;
    priority?: 'Low' | 'Medium' | 'High' | 'Urgent';
    due_date: string;
  }) =>
    request<{ success: boolean; message: string; task: TeacherTask }>('/admin/teacher-tasks', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  updateAdminTeacherTask: (id: string, data: Partial<TeacherTask>) =>
    request<{ success: boolean; task: TeacherTask }>(`/admin/teacher-tasks/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),

  deleteAdminTeacherTask: (id: string) =>
    request<{ success: boolean; message: string }>(`/admin/teacher-tasks/${id}`, {
      method: 'DELETE',
    }),

  getTeacherTasks: () =>
    request<{ tasks: TeacherTask[] }>('/teacher/tasks'),

  updateTeacherTask: (
    id: string,
    data: { status?: 'Pending' | 'In Progress' | 'Completed'; completion_notes?: string }
  ) =>
    request<{ success: boolean; task: TeacherTask }>(`/teacher/tasks/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),

  // Staff Training & Development (admin only)
  getStaffTraining: () => request<{ trainings: StaffTraining[] }>('/admin/staff-training'),
  createStaffTraining: (data: { teacher_id:string; title:string; provider?:string; training_type?:string; start_date:string; end_date:string; hours:number; notes?:string }) => request<{ success:boolean; training:StaffTraining }>('/admin/staff-training',{method:'POST',body:JSON.stringify(data)}),

  // Staff Performance Reviews (admin only)
  getStaffPerformanceReviews: () => request<{ reviews: StaffPerformanceReview[] }>('/admin/staff-performance-reviews'),
  createStaffPerformanceReview: (data: { teacher_id: string; review_period: string; ratings: StaffPerformanceReview['ratings']; strengths?: string; improvement_areas?: string; goals?: string; confidential_note?: string }) => request<{ success: boolean; review: StaffPerformanceReview }>('/admin/staff-performance-reviews', { method: 'POST', body: JSON.stringify(data) }),
  deleteStaffPerformanceReview: (id: string) => request<{ success: boolean }>('/admin/staff-performance-reviews/' + encodeURIComponent(id), { method: 'DELETE' }),
  getStaffWorkloadAnalytics: (params: { start_date: string; end_date: string }) => request<StaffWorkloadAnalytics>('/admin/staff-workload-analytics?' + new URLSearchParams(params).toString()),
  getMyDailyAttendance: () => request<any>('/teacher/daily-attendance'),
  teacherDailyCheckIn: (note='') => request<any>('/teacher/daily-attendance/check-in', { method: 'POST', body: JSON.stringify({ note }) }),
  teacherDailyCheckOut: (note='') => request<any>('/teacher/daily-attendance/check-out', { method: 'POST', body: JSON.stringify({ note }) }),
  getAdminTeacherDailyAttendance: (params: { start_date: string; end_date: string }) => request<any>('/admin/teacher-daily-attendance?' + new URLSearchParams(params).toString()),
  recordTeacherAbsence: (data: { teacher_id: string; date_key: string; reason: string }) => request<any>('/admin/teacher-daily-attendance/absence', { method: 'POST', body: JSON.stringify(data) }),
  getAdminTeacherSubstitutions: (params: { start_date: string; end_date: string; page?: number; limit?: number }) => request<any>('/admin/teacher-substitutions?' + new URLSearchParams(Object.entries(params).reduce((result,[key,value])=>{if(value!==undefined)result[key]=String(value);return result;},{} as Record<string,string>)).toString()),
  createTeacherSubstitution: (data: { timetable_id: string; substitute_teacher_id: string; date_key: string; reason: string; notes?: string }) => request<any>('/admin/teacher-substitutions', { method: 'POST', body: JSON.stringify(data) }),
  cancelTeacherSubstitution: (id: string, reason: string) => request<any>('/admin/teacher-substitutions/' + encodeURIComponent(id) + '/cancel', { method: 'PATCH', body: JSON.stringify({ reason }) }),
  completeTeacherSubstitution: (id: string) => request<any>('/admin/teacher-substitutions/' + encodeURIComponent(id) + '/complete', { method: 'PATCH', body: JSON.stringify({}) }),
  getMyTeacherSubstitutions: (params: { from?: string; to?: string; page?: number; limit?: number } = {}) => request<any>('/teacher/substitutions?' + new URLSearchParams(Object.entries(params).reduce((result,[key,value])=>{if(value!==undefined)result[key]=String(value);return result;},{} as Record<string,string>)).toString()),
  acknowledgeMyTeacherSubstitution: (id: string) => request<any>('/teacher/substitutions/' + encodeURIComponent(id) + '/acknowledge', { method: 'PATCH', body: JSON.stringify({}) }),
  completeMyTeacherSubstitution: (id: string) => request<any>('/teacher/substitutions/' + encodeURIComponent(id) + '/complete', { method: 'PATCH', body: JSON.stringify({}) }),
  updateStaffTrainingStatus: (id:string,status:StaffTraining['status']) => request<{success:boolean;training:StaffTraining}>('/admin/staff-training/'+encodeURIComponent(id),{method:'PATCH',body:JSON.stringify({status})}),
  deleteStaffTraining: (id:string) => request<{success:boolean}>('/admin/staff-training/'+encodeURIComponent(id),{method:'DELETE'}),

                // Teacher leave management
  getMyTeacherLeaveRequests: (params: { page?: number; limit?: number } = {}) => {
    const query = new URLSearchParams(Object.entries(params).reduce((result, [key, value]) => { if (value !== undefined) result[key] = String(value); return result; }, {} as Record<string, string>)).toString();
    return request<{ requests: TeacherLeaveRequest[]; page: number; limit: number; total: number; has_more: boolean }>('/teacher/my-leave-requests' + (query ? '?' + query : ''));
  },
  createTeacherLeaveRequest: (data: { leave_type: TeacherLeaveRequest['leave_type']; from_date: string; to_date: string; reason: string }) =>
    request<{ success: boolean; request: TeacherLeaveRequest }>('/teacher/my-leave-requests', { method: 'POST', body: JSON.stringify(data) }),
  cancelTeacherLeaveRequest: (id: string) => request<{ success: boolean; request: TeacherLeaveRequest }>('/teacher/my-leave-requests/' + encodeURIComponent(id) + '/cancel', { method: 'PATCH' }),
  getAdminTeacherLeaveRequests: (params: { page?: number; limit?: number; status?: 'All' | TeacherLeaveRequest['status'] } = {}) => {
    const query = new URLSearchParams(Object.entries(params).reduce((result, [key, value]) => { if (value !== undefined) result[key] = String(value); return result; }, {} as Record<string, string>)).toString();
    return request<{ requests: TeacherLeaveRequest[]; page: number; limit: number; total: number; has_more: boolean; status_counts: Record<TeacherLeaveRequest['status'], number> }>('/admin/teacher-leave-requests' + (query ? '?' + query : ''));
  },
  reviewTeacherLeaveRequest: (id: string, status: 'Approved' | 'Rejected', review_note?: string) =>
    request<{ success: boolean; request: TeacherLeaveRequest }>('/admin/teacher-leave-requests/' + encodeURIComponent(id) + '/review', { method: 'PATCH', body: JSON.stringify({ status, review_note }) }),

// Student scholarship and fee concession requests
  getMySupportRequests: (params: { page?: number; limit?: number } = {}) => {
    const query = new URLSearchParams(Object.entries(params).reduce((result, [key, value]) => { if (value !== undefined) result[key] = String(value); return result; }, {} as Record<string, string>)).toString();
    return request<{ requests: StudentSupportRequest[]; page: number; limit: number; total: number; has_more: boolean }>('/student/support-requests' + (query ? '?' + query : ''));
  },
  createSupportRequest: (data: { student_id: string; request_type: StudentSupportRequest['request_type']; academic_year: string; reason: string; requested_support?: string }) =>
    request<{ success: boolean; request: StudentSupportRequest }>('/student/support-requests', { method: 'POST', body: JSON.stringify(data) }),
  withdrawSupportRequest: (id: string) => request<{ success: boolean; request: StudentSupportRequest }>('/student/support-requests/' + encodeURIComponent(id) + '/withdraw', { method: 'PATCH' }),
  // Student transfer / withdrawal clearance
  getMyExitRequests: (params:{page?:number;limit?:number}={}) => {
    const query=new URLSearchParams(Object.entries(params).reduce((result,[key,value])=>{if(value!==undefined)result[key]=String(value);return result;},{} as Record<string,string>)).toString();
    return request<{requests:StudentExitRequest[];page:number;limit:number;total:number;has_more:boolean}>('/student/exit-requests'+(query?'?'+query:''));
  },
  createExitRequest: (data:{student_id:string;exit_type:StudentExitRequest['exit_type'];effective_date:string;destination_school?:string;reason:string}) =>
    request<{success:boolean;request:StudentExitRequest}>('/student/exit-requests',{method:'POST',body:JSON.stringify(data)}),
  cancelExitRequest: (id:string) =>
    request<{success:boolean;request:StudentExitRequest}>('/student/exit-requests/'+encodeURIComponent(id)+'/cancel',{method:'PATCH'}),
  // Authorized student pickup contacts
  getMyPickupContacts: (params:{page?:number;limit?:number}={}) => {
    const query=new URLSearchParams(Object.entries(params).reduce((result,[key,value])=>{if(value!==undefined)result[key]=String(value);return result;},{} as Record<string,string>)).toString();
    return request<{contacts:StudentPickupContact[];page:number;limit:number;total:number;has_more:boolean}>('/student/pickup-contacts'+(query?'?'+query:''));
  },
  createPickupContact: (data:{student_id:string;contact_name:string;relationship:string;phone:string;note?:string}) =>
    request<{success:boolean;contact:StudentPickupContact}>('/parent/pickup-contacts',{method:'POST',body:JSON.stringify(data)}),
  revokePickupContact: (id:string) =>
    request<{success:boolean;contact:StudentPickupContact}>('/parent/pickup-contacts/'+encodeURIComponent(id)+'/revoke',{method:'PATCH',body:JSON.stringify({})}),
  // Student/parent attendance correction requests
  getMyAttendanceCorrections: (params:{page?:number;page_size?:number}={}) => {
    const query=new URLSearchParams(Object.entries(params).reduce((result,[key,value])=>{if(value!==undefined)result[key]=String(value);return result;},{} as Record<string,string>)).toString();
    return request<{requests:AttendanceCorrectionRequest[];pagination:{page:number;page_size:number;total:number;total_pages:number}}>('/student/attendance-corrections'+(query?'?'+query:''));
  },
  createAttendanceCorrection: (data:{student_id:string;date:string;requested_status:AttendanceCorrectionRequest['requested_status'];reason:string}) =>
    request<{success:boolean;request:AttendanceCorrectionRequest}>('/student/attendance-corrections',{method:'POST',body:JSON.stringify(data)}),
  cancelAttendanceCorrection: (id:string) =>
    request<{success:boolean;request:AttendanceCorrectionRequest}>('/student/attendance-corrections/'+encodeURIComponent(id)+'/cancel',{method:'PATCH',body:JSON.stringify({})}),
  getAdminAttendanceCorrections: (params:{page?:number;page_size?:number;status?:'All'|AttendanceCorrectionRequest['status']}={}) => {
    const query=new URLSearchParams(Object.entries(params).reduce((result,[key,value])=>{if(value!==undefined)result[key]=String(value);return result;},{} as Record<string,string>)).toString();
    return request<{requests:AttendanceCorrectionRequest[];pagination:{page:number;page_size:number;total:number;total_pages:number};counts:Record<AttendanceCorrectionRequest['status'],number>}>('/admin/attendance-corrections'+(query?'?'+query:''));
  },
  getAttendanceCorrectionAudit: (id:string) =>
    request<{entries:Array<{user_name:string;user_role:string;action:string;details:string;timestamp:string}>}>('/admin/attendance-corrections/'+encodeURIComponent(id)+'/audit'),
  reviewAttendanceCorrection: (id:string,status:'Approved'|'Rejected',review_note:string='') =>
    request<{success:boolean;request:AttendanceCorrectionRequest}>('/admin/attendance-corrections/'+encodeURIComponent(id)+'/review',{method:'PATCH',body:JSON.stringify({status,review_note})}),
  getAdminPickupContacts: (params:{page?:number;limit?:number;status?:'All'|StudentPickupContact['status']}={}) => {
    const query=new URLSearchParams(Object.entries(params).reduce((result,[key,value])=>{if(value!==undefined)result[key]=String(value);return result;},{} as Record<string,string>)).toString();
    return request<{contacts:StudentPickupContact[];page:number;limit:number;total:number;has_more:boolean;status_counts:Record<StudentPickupContact['status'],number>}>('/admin/pickup-contacts'+(query?'?'+query:''));
  },
  reviewPickupContact: (id:string,status:'Approved'|'Rejected',review_note:string='') =>
    request<{success:boolean;contact:StudentPickupContact}>('/admin/pickup-contacts/'+encodeURIComponent(id)+'/review',{method:'PATCH',body:JSON.stringify({status,review_note})}),
  getAdminExitRequests: (params:{page?:number;limit?:number;status?:'All'|StudentExitRequest['status']}={}) => {
    const query=new URLSearchParams(Object.entries(params).reduce((result,[key,value])=>{if(value!==undefined)result[key]=String(value);return result;},{} as Record<string,string>)).toString();
    return request<{requests:StudentExitRequest[];page:number;limit:number;total:number;has_more:boolean;status_counts:Record<StudentExitRequest['status'],number>}>('/admin/student-exit-requests'+(query?'?'+query:''));
  },
  updateExitClearance: (id:string,department:'finance'|'library'|'transport'|'inventory'|'academic'|'documents',status:'Cleared'|'Waived',note?:string) =>
    request<{success:boolean;request:StudentExitRequest}>('/admin/student-exit-requests/'+encodeURIComponent(id)+'/clearance',{method:'PATCH',body:JSON.stringify({department,status,note})}),
  decideExitRequest: (id:string,status:'Approved'|'Rejected',decision_note?:string) =>
    request<{success:boolean;request:StudentExitRequest}>('/admin/student-exit-requests/'+encodeURIComponent(id)+'/decision',{method:'PATCH',body:JSON.stringify({status,decision_note})}),
  getAdminSupportRequests: (params: { page?: number; limit?: number; status?: 'All' | StudentSupportRequest['status'] } = {}) => {
    const query = new URLSearchParams(Object.entries(params).reduce((result, [key, value]) => { if (value !== undefined) result[key] = String(value); return result; }, {} as Record<string, string>)).toString();
    return request<{ requests: StudentSupportRequest[]; page: number; limit: number; total: number; has_more: boolean; status_counts: Record<StudentSupportRequest['status'], number> }>('/admin/support-requests' + (query ? '?' + query : ''));
  },
  getAdminRefundRequests: (status: 'all' | 'Pending' | 'Approved' | 'Rejected' = 'all') =>
    request<AdminRefundRequest[]>('/admin/refunds?status=' + encodeURIComponent(status)),
  approveAdminRefund: (id: string) =>
    request<{ message: string; refund: { id: string; refund_reference: string; approval_status: string; disbursement_status: string } }>('/admin/refunds/' + encodeURIComponent(id) + '/approve', { method: 'POST' }),
  rejectAdminRefund: (id: string, rejection_reason: string) =>
    request<{ message: string; refund: { id: string; refund_reference: string; approval_status: string; rejection_reason: string } }>('/admin/refunds/' + encodeURIComponent(id) + '/reject', { method: 'POST', body: JSON.stringify({ rejection_reason }) }),
  completeAdminRefundDisbursement: (id: string, data: { disbursement_method: 'Cash' | 'Bank Transfer' | 'Bank Deposit' | 'Easypaisa / JazzCash'; disbursement_reference: string; disbursement_note?: string }) =>
    request<{ message: string; refund: { id: string; refund_reference: string; disbursement_status: string; disbursement_method: string; disbursement_reference: string; disbursed_at: string; disbursed_by_name: string } }>('/admin/refunds/' + encodeURIComponent(id) + '/disburse', { method: 'POST', body: JSON.stringify(data) }),

  reviewSupportRequest: (id: string, status: 'Approved' | 'Rejected', review_note?: string) =>
    request<{ success: boolean; request: StudentSupportRequest }>('/admin/support-requests/' + encodeURIComponent(id) + '/review', { method: 'PATCH', body: JSON.stringify({ status, review_note }) }),

// Student Behavior & Merit Records
  getTeacherBehaviorRecords: (params: { page?: number; limit?: number } = {}) => {
    const query = new URLSearchParams(Object.entries(params).reduce((result, [key, value]) => { if (value !== undefined) result[key] = String(value); return result; }, {} as Record<string, string>)).toString();
    return request<{ records: StudentBehaviorRecord[]; page: number; limit: number; total: number; has_more: boolean }>('/teacher/behavior-records' + (query ? '?' + query : ''));
  },
  createTeacherBehaviorRecord: (data: { student_id: string; category: StudentBehaviorRecord['category']; record_type: StudentBehaviorRecord['record_type']; severity: StudentBehaviorRecord['severity']; title: string; description: string; record_date: string }) =>
    request<{ success: boolean; record: StudentBehaviorRecord }>('/teacher/behavior-records', { method: 'POST', body: JSON.stringify(data) }),
  getAdminBehaviorRecords: (params: { page?: number; limit?: number; status?: 'All' | StudentBehaviorRecord['status'] } = {}) => {
    const query = new URLSearchParams(Object.entries(params).reduce((result, [key, value]) => { if (value !== undefined) result[key] = String(value); return result; }, {} as Record<string, string>)).toString();
    return request<{ records: StudentBehaviorRecord[]; page: number; limit: number; total: number; has_more: boolean; status_counts: Record<StudentBehaviorRecord['status'], number> }>('/admin/behavior-records' + (query ? '?' + query : ''));
  },
  reviewBehaviorRecord: (id: string, status: 'Approved' | 'Dismissed', reviewer_note?: string) =>
    request<{ success: boolean; record: StudentBehaviorRecord }>('/admin/behavior-records/' + encodeURIComponent(id) + '/review', { method: 'PATCH', body: JSON.stringify({ status, reviewer_note }) }),
  getMyBehaviorRecords: (params: { page?: number; limit?: number } = {}) => {
    const query = new URLSearchParams(Object.entries(params).reduce((result, [key, value]) => { if (value !== undefined) result[key] = String(value); return result; }, {} as Record<string, string>)).toString();
    return request<{ records: StudentBehaviorRecord[]; page: number; limit: number; total: number; has_more: boolean }>('/student/behavior-records' + (query ? '?' + query : ''));
  },

// Parent permission consent workflow
  getMyPermissionConsents: (params: { page?: number; limit?: number } = {}) => {
    const query = new URLSearchParams(Object.entries(params).reduce((result, [key, value]) => {
      if (value !== undefined) result[key] = String(value);
      return result;
    }, {} as Record<string, string>)).toString();
    return request<{ consents: PermissionConsent[]; page: number; limit: number; total: number; has_more: boolean }>('/student/permission-consents' + (query ? '?' + query : ''));
  },
  createPermissionConsent: (data: { student_id: string; consent_type: PermissionConsent['consent_type']; title: string; description: string; event_date: string; due_date: string }) =>
    request<{ success: boolean; consent: PermissionConsent }>('/admin/permission-consents', { method: 'POST', body: JSON.stringify(data) }),
  getAdminPermissionConsents: (params: { page?: number; limit?: number; status?: 'All' | PermissionConsent['status'] } = {}) => {
    const query = new URLSearchParams(Object.entries(params).reduce((result, [key, value]) => {
      if (value !== undefined) result[key] = String(value);
      return result;
    }, {} as Record<string, string>)).toString();
    return request<{ consents: PermissionConsent[]; page: number; limit: number; total: number; has_more: boolean; status_counts: Record<PermissionConsent['status'], number> }>('/admin/permission-consents' + (query ? '?' + query : ''));
  },
  cancelPermissionConsent: (id: string) =>
    request<{ success: boolean; consent: PermissionConsent }>('/admin/permission-consents/' + encodeURIComponent(id) + '/cancel', { method: 'PATCH' }),
  respondToPermissionConsent: (id: string, response: 'Granted' | 'Declined', note: string) =>
    request<{ success: boolean; consent: PermissionConsent }>('/parent/permission-consents/' + encodeURIComponent(id) + '/respond', { method: 'POST', body: JSON.stringify({ response, note }) }),

// Student Document Requests
  getMyDocumentRequests: (params: { page?: number; limit?: number } = {}) => {
    const query = new URLSearchParams(Object.entries(params).reduce((result, [key, value]) => {
      if (value !== undefined) result[key] = String(value);
      return result;
    }, {} as Record<string, string>)).toString();
    return request<{ requests: StudentDocumentRequest[]; page: number; limit: number; total: number; has_more: boolean }>('/student/document-requests' + (query ? '?' + query : ''));
  },
  createDocumentRequest: (data: { student_id: string; document_type: StudentDocumentRequest['document_type']; purpose: string; copies: number }) =>
    request<{ success: boolean; request: StudentDocumentRequest }>('/student/document-requests', { method: 'POST', body: JSON.stringify(data) }),
  cancelMyDocumentRequest: (id: string) =>
    request<{ success: boolean; request: StudentDocumentRequest }>('/student/document-requests/' + encodeURIComponent(id) + '/cancel', { method: 'POST' }),
  getAdminDocumentRequests: (params: { page?: number; limit?: number; status?: 'All' | StudentDocumentRequest['status'] } = {}) => {
    const query = new URLSearchParams(Object.entries(params).reduce((result, [key, value]) => {
      if (value !== undefined) result[key] = String(value);
      return result;
    }, {} as Record<string, string>)).toString();
    return request<{ requests: StudentDocumentRequest[]; page: number; limit: number; total: number; has_more: boolean; status_counts: Record<StudentDocumentRequest['status'], number> }>('/admin/document-requests' + (query ? '?' + query : ''));
  },
  updateAdminDocumentRequest: (id: string, status: StudentDocumentRequest['status'], admin_note?: string) =>
    request<{ success: boolean; request: StudentDocumentRequest }>('/admin/document-requests/' + encodeURIComponent(id), { method: 'PATCH', body: JSON.stringify({ status, admin_note }) }),

// Parent-teacher meeting scheduler
  getMeetingTeachers: (studentId: string) => request<{ teachers: Array<{ id: string; name: string; subject: string }> }>('/parent/teachers?student_id=' + encodeURIComponent(studentId)),
  getParentMeetings: () => request<{ meetings: ParentTeacherMeeting[] }>('/parent/meetings'),
  createParentMeeting: (data: { student_id: string; teacher_id: string; subject: string; meeting_date: string; meeting_time: string; topic: string; parent_message?: string }) =>
    request<{ success: boolean; meeting: ParentTeacherMeeting }>('/parent/meetings', { method: 'POST', body: JSON.stringify(data) }),
  cancelParentMeeting: (id: string) =>
    request<{ success: boolean; meeting: ParentTeacherMeeting }>('/parent/meetings/' + encodeURIComponent(id) + '/cancel', { method: 'PATCH' }),
  getTeacherMeetings: () => request<{ meetings: ParentTeacherMeeting[] }>('/teacher/meetings'),
  updateTeacherMeeting: (id: string, status: 'Approved' | 'Rejected' | 'Completed', teacher_response: string) =>
    request<{ success: boolean; meeting: ParentTeacherMeeting }>('/teacher/meetings/' + encodeURIComponent(id), { method: 'PATCH', body: JSON.stringify({ status, teacher_response }) }),

// Teacher Lesson Planner
  getTeacherLessonPlans: () => request<{ plans: LessonPlan[] }>('/teacher/lesson-plans'),
  createTeacherLessonPlan: (data: { class_name: string; section: string; subject: string; lesson_date: string; topic: string; learning_objectives?: string; teaching_materials?: string; activities?: string; homework?: string; duration_minutes: number }) =>
    request<{ success: boolean; plan: LessonPlan }>('/teacher/lesson-plans', { method: 'POST', body: JSON.stringify(data) }),
  updateTeacherLessonPlan: (id: string, status: LessonPlan['status']) =>
    request<{ success: boolean; plan: LessonPlan }>('/teacher/lesson-plans/' + encodeURIComponent(id), { method: 'PATCH', body: JSON.stringify({ status }) }),

// Teacher Homework Management
  getTeacherHomework: (params?: { class_name?: string; section?: string }) => {
    const query = new URLSearchParams(params as any).toString();
    return request<{ homework: HomeworkItem[] }>(`/teacher/homework${query ? `?${query}` : ''}`);
  },

  createTeacherHomework: (data: {
    title: string;
    description: string;
    class_name: string;
    section: string;
    subject: string;
    due_date: string;
    total_marks?: number;
    instructions?: string;
  }) =>
    request<{ success: boolean; message: string; homework: HomeworkItem }>('/teacher/homework', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  deleteTeacherHomework: (id: string) =>
    request<{ success: boolean; message: string }>(`/teacher/homework/${id}`, {
      method: 'DELETE',
    }),

  getMyHomeworkSubmissions: () =>
    request<{ submissions: HomeworkSubmission[] }>('/student/homework/submissions/mine'),

  submitStudentHomework: (id: string, answer_text: string) =>
    request<{ success: boolean; message: string; submission: HomeworkSubmission }>(`/student/homework/${encodeURIComponent(id)}/submit`, {
      method: 'POST',
      body: JSON.stringify({ answer_text }),
    }),

  getHomeworkSubmissions: (id: string) =>
    request<{ submissions: HomeworkSubmission[] }>(`/teacher/homework/${encodeURIComponent(id)}/submissions`),

  reviewHomeworkSubmission: (id: string, data: { marks_awarded: number; teacher_feedback: string }) =>
    request<{ success: boolean; submission: HomeworkSubmission }>(`/teacher/homework-submissions/${encodeURIComponent(id)}/review`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),


    getMyLeaveRequests: () => request<{ requests: LeaveRequest[] }>('/student/leave-requests/mine'),
  createLeaveRequest: (data: { from_date: string; to_date: string; reason: string }) =>
    request<{ success: boolean; request: LeaveRequest }>('/student/leave-requests', { method: 'POST', body: JSON.stringify(data) }),
  getTeacherLeaveRequests: () => request<{ requests: LeaveRequest[] }>('/teacher/my-leave-requests'),
  reviewLeaveRequest: (id: string, data: { status: 'Approved' | 'Rejected'; review_note: string }) =>
    request<{ success: boolean; request: LeaveRequest }>('/teacher/my-leave-requests/' + encodeURIComponent(id) + '/review', { method: 'PATCH', body: JSON.stringify(data) }),

// Library management (administrator-only API)
  getLibraryBooks: () => request<LibraryBook[]>('/library/books'),
  createLibraryBook: (data: { title: string; author: string; category: string; isbn?: string; publisher?: string; shelf_location?: string; total_copies: number }) =>
    request<LibraryBook>('/library/books', { method: 'POST', body: JSON.stringify(data) }),
  updateLibraryBook: (id: string, data: Record<string, any>) =>
    request<LibraryBook>(`/library/books/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  archiveLibraryBook: (id: string) =>
    request<{ success: boolean; message: string }>(`/library/books/${id}`, { method: 'DELETE' }),
  getLibraryLoans: (status?: 'All' | 'Issued' | 'Overdue' | 'Returned') =>
    request<LibraryLoan[]>(`/library/loans${status ? `?status=${status}` : ''}`),
  issueLibraryBook: (data: { book_id: string; student_id: string; due_date: string }) =>
    request<LibraryLoan>('/library/loans', { method: 'POST', body: JSON.stringify(data) }),
  returnLibraryBook: (id: string) =>
    request<{ success: boolean; message: string }>(`/library/loans/${id}/return`, { method: 'POST' }),


    // Inventory management (administrator-only API)
  getInventoryItems: () => request<InventoryItem[]>('/inventory/items'),
  createInventoryItem: (data: { name: string; category: string; unit: string; quantity_on_hand: number; reorder_level: number; location?: string; description?: string }) => request<InventoryItem>('/inventory/items', { method: 'POST', body: JSON.stringify(data) }),
  updateInventoryItem: (id: string, data: Partial<InventoryItem>) => request<InventoryItem>('/inventory/items/' + encodeURIComponent(id), { method: 'PATCH', body: JSON.stringify(data) }),
  archiveInventoryItem: (id: string) => request<{ success: boolean }>('/inventory/items/' + encodeURIComponent(id), { method: 'DELETE' }),
  getInventoryMovements: (params: { item_id?: string; page?: number; limit?: number } = {}) => {
    const query = new URLSearchParams(Object.entries(params).reduce((result, [key, value]) => {
      if (value !== undefined) result[key] = String(value);
      return result;
    }, {} as Record<string, string>)).toString();
    return request<{ items: InventoryMovement[]; page: number; limit: number; total: number; has_more: boolean }>('/inventory/movements' + (query ? '?' + query : ''));
  },
  recordInventoryMovement: (id: string, data: { movement_type: 'Stock In' | 'Stock Out'; quantity: number; reason: string; reference?: string }) => request<{ movement: InventoryMovement; item: InventoryItem }>('/inventory/items/' + encodeURIComponent(id) + '/movements', { method: 'POST', body: JSON.stringify(data) }),

// Transport management (administrator-only API)
  getStudentAttendanceQrToken: (student_id: string) =>
    request<{ qr_value: string; expires_at: string; expires_in_seconds: number }>('/student/resources/qr-token', { method: 'POST', body: JSON.stringify({ student_id }) }),
  getMyStudentResources: () => request<{ students: Array<{id:string;full_name:string;admission_no:string;class_name:string;section:string;academic_status:string}>; loans: Array<{loan_id:string;book_title:string;issued_at:string;due_date:string;returned_at?:string;status:'Issued'|'Returned'}>; transport: Array<{assignment_id:string;route_name:string;pickup_point:string;status:string}> }>('/student/resources'),
  getTransportOverview: () => request<TransportOverview>('/transport/overview'),
  createTransportVehicle: (data: Omit<TransportVehicle, 'vehicle_id'|'active'>) =>
    request<TransportVehicle>('/transport/vehicles', { method:'POST', body:JSON.stringify(data) }),
  updateTransportVehicle: (id:string, data: Partial<Omit<TransportVehicle, 'vehicle_id'|'active'>>) =>
    request<TransportVehicle>(`/transport/vehicles/${encodeURIComponent(id)}`, { method:'PATCH', body:JSON.stringify(data) }),
  archiveTransportVehicle: (id:string) =>
    request<{success:boolean;message:string}>(`/transport/vehicles/${encodeURIComponent(id)}`, { method:'DELETE' }),
  createTransportRoute: (data: { name:string; area:string; vehicle_id:string; monthly_fee:number; pickup_points:string[] }) =>
    request<TransportRoute>('/transport/routes', { method:'POST', body:JSON.stringify(data) }),
  updateTransportRoute: (id:string, data: Partial<{name:string;area:string;monthly_fee:number;pickup_points:string[]}>) =>
    request<TransportRoute>(`/transport/routes/${encodeURIComponent(id)}`, { method:'PATCH', body:JSON.stringify(data) }),
  archiveTransportRoute: (id:string) =>
    request<{success:boolean;message:string}>(`/transport/routes/${encodeURIComponent(id)}`, { method:'DELETE' }),
  assignTransportStudent: (data: { student_id:string; route_id:string; pickup_point:string }) =>
    request<TransportAssignment>('/transport/assignments', { method:'POST', body:JSON.stringify(data) }),
  cancelTransportAssignment: (id:string) =>
    request<{success:boolean;message:string}>(`/transport/assignments/${id}/cancel`, { method:'POST' }),

  // Finance operations (admin-only API)
  getFinanceCollections: (params?: { month?: string; class_name?: string }) => {
    const query = new URLSearchParams(params as Record<string, string>).toString();
    return request<VerifiedFeeCollectionRecord[]>(`/finance/collections${query ? `?${query}` : ''}`);
  },
  getFinanceExpenses: (params?: { from?: string; to?: string; category?: string }) => {
    const query = new URLSearchParams(params as any).toString();
    return request<ExpenseRecord[]>(`/finance/expenses${query ? `?${query}` : ''}`);
  },
  createFinanceExpense: (data: { title: string; category: string; amount: number; expense_date: string; payment_method: string; reference?: string; notes?: string }) =>
    request<ExpenseRecord>('/finance/expenses', { method: 'POST', body: JSON.stringify(data) }),
  updateFinanceExpense: (id: string, data: Record<string, any>) =>
    request<ExpenseRecord>(`/finance/expenses/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteFinanceExpense: (id: string) =>
    request<{ success: boolean; message: string }>(`/finance/expenses/${id}`, { method: 'DELETE' }),
  getFinancePayroll: (params?: { year?: number; month?: number; status?: string }) => {
    const query = new URLSearchParams(params as any).toString();
    return request<PayrollRecord[]>(`/finance/payroll${query ? `?${query}` : ''}`);
  },
  createFinancePayroll: (data: { staff_id: string; staff_name: string; designation: string; salary_month: number; salary_year: number; basic_salary: number; allowances?: number; deductions?: number; notes?: string }) =>
    request<PayrollRecord>('/finance/payroll', { method: 'POST', body: JSON.stringify(data) }),
  recordFinanceSalaryPayment: (id: string, data: { amount: number; payment_date: string; payment_method: string; idempotency_key: string }) =>
    request<PayrollRecord>(`/finance/payroll/${id}/payment`, { method: 'POST', body: JSON.stringify(data) }),

  getHomework: () => request<{ homework: HomeworkItem[] }>('/homework'),
};

