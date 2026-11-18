export interface User {
  id: string;
  email: string;
  name: string;
  role: 'super_admin' | 'admin' | 'teacher' | 'parent' | 'student';
  phone?: string;
  avatar?: string;
  linked_id?: string;
  linked_student_ids?: string[];
}

export interface AuditLogEntry {
  id: string;
  user_id: string;
  user_name: string;
  user_role: string;
  action: string;
  target_type: string;
  target_id?: string;
  details?: string;
  timestamp: string;
}

export interface Student {
  id: string;
  admission_no: string;
  full_name: string;
  name?: string;
  father_name: string;
  dob: string;
  gender: 'Male' | 'Female' | 'Other';
  class_name: string;
  section: string;
  contact_no: string;
  address: string;
  emergency_contact: string;
  profile_image?: string;
  admission_date: string;
  academic_status: 'Active' | 'Inactive' | 'Graduated' | 'Suspended';
  roll_no: string;
  parent_user_id?: string;
}

export interface Teacher {
  id: string;
  user_id?: string;
  name: string;
  father_name?: string;
  cnic?: string;
  profile_photo?: string;
  qualification: string;
  subject: string;
  specialization?: string;
  classes: string[];
  contact_no: string;
  email: string;
  joining_date: string;
  experience: string;
  status: 'Active' | 'Pending' | 'On Leave' | 'Resigned' | 'Suspended';
  bio: string;
}

export interface TeacherTask {
  id: string;
  task_id: string;
  title: string;
  description: string;
  teacher_id: string;
  teacher_name: string;
  class_name: string;
  section: string;
  priority: 'Low' | 'Medium' | 'High' | 'Urgent';
  status: 'Pending' | 'In Progress' | 'Completed';
  due_date: string;
  assigned_by: string;
  completion_notes: string;
  completed_at: string;
  created_at: string;
}

export interface HomeworkItem {
  id: string;
  homework_id: string;
  title: string;
  description: string;
  class_name: string;
  section: string;
  subject: string;
  teacher_id: string;
  teacher_name: string;
  assigned_date: string;
  due_date: string;
  total_marks?: number;
  instructions: string;
  created_at: string;
}

export interface HomeworkSubmission {
  id?: string;
  submission_id: string;
  homework_id: string;
  student_id: string;
  student_name: string;
  admission_no: string;
  class_name: string;
  section: string;
  answer_text: string;
  submitted_at: string;
  is_late: boolean;
  status: 'Submitted' | 'Reviewed';
  marks_awarded?: number;
  teacher_feedback?: string;
  reviewed_at?: string;
}

export interface TeacherSignupRequest {
  id: string;
  user_id: string;
  teacher_id: string;
  name: string;
  email: string;
  phone: string;
  father_name: string;
  cnic: string;
  qualification: string;
  subject: string;
  specialization: string;
  experience: string;
  bio: string;
  status: string;
  created_at: string;
}

export interface ClassItem {
  id: string;
  name: string;
  grade_level: string;
  stream: string;
  monthly_tuition_fee: number;
  capacity: number;
  class_teacher: string;
}

export interface SubjectItem {
  id: string;
  class_name: string;
  name: string;
  code: string;
  teacher_name: string;
  weekly_periods: number;
}

export interface AdmissionApplication {
  id: string;
  application_no: string;
  student_name: string;
  father_name: string;
  dob: string;
  gender: 'Male' | 'Female' | 'Other';
  class_applying: string;
  previous_school: string;
  parent_phone: string;
  parent_email: string;
  address: string;
  documents: { title: string; filename: string; verified?: boolean }[];
  status: 'Pending' | 'Under Review' | 'Approved' | 'Rejected' | 'Completed';
  remarks?: string;
  created_at: string;
}

export interface AttendanceRecord {
  id: string;
  student_id: string;
  student_name: string;
  class_name: string;
  section: string;
  date: string;
  status: 'Present' | 'Absent' | 'Late' | 'Leave';
  remarks?: string;
  marked_by?: string;
}

export interface FeeRecord {
  id: string;
  student_id: string;
  student_name: string;
  class_name: string;
  fee_month: string;
  year: number;
  tuition_fee: number;
  admission_fee: number;
  other_charges: number;
  total_amount: number;
  paid_amount: number;
  pending_amount: number;
  due_date: string;
  status: 'Paid' | 'Unpaid' | 'Partial' | 'Overdue';
  payment_history: {
    receipt_no: string;
    date: string;
    amount: number;
    method: 'Cash' | 'Bank Deposit' | 'Easypaisa / JazzCash' | 'Online Slip';
    notes?: string;
  }[];
}

export interface TimetableEntry {
  id: string;
  class_name: string;
  section: string;
  subject: string;
  teacher_name: string;
  day: 'Monday' | 'Tuesday' | 'Wednesday' | 'Thursday' | 'Friday' | 'Saturday';
  start_time: string;
  end_time: string;
  room: string;
}

export interface Exam {
  id: string;
  title: string;
  term: string;
  academic_year: string;
  start_date: string;
  end_date: string;
  classes: string[];
  status?: 'Scheduled' | 'Ongoing' | 'Completed';
}

export interface ResultRecord {
  id: string;
  exam_id: string;
  exam_title: string;
  student_id: string;
  student_name: string;
  class_name: string;
  section: string;
  subjects: {
    subject_name: string;
    total_marks: number;
    obtained_marks: number;
    grade: string;
  }[];
  total_marks: number;
  obtained_marks: number;
  percentage: number;
  overall_grade: string;
  remarks: string;
  published: boolean;
}

export interface Announcement {
  id: string;
  title: string;
  content: string;
  category: 'General' | 'Exam' | 'Admission' | 'Holiday' | 'Event' | 'Academic';
  audience: 'All' | 'Students' | 'Teachers' | 'Public';
  date: string;
  priority: 'Normal' | 'High' | 'Urgent';
  author: string;
  published?: boolean;
  scheduled_at?: string;
}

export interface SchoolEvent {
  id: string;
  title: string;
  description: string;
  date: string;
  time: string;
  location: string;
  cover_image: string;
  status: 'Upcoming' | 'Ongoing' | 'Completed';
  category?: string;
}

export interface GalleryItem {
  id: string;
  title: string;
  caption: string;
  category: 'Campus' | 'Academics' | 'Sports' | 'Events' | 'Laboratories';
  image_url: string;
  date: string;
}

export type InquiryStatus = 'Pending' | 'Processing' | 'Awaiting Admin Approval' | 'Replied' | 'Resolved';

export interface InquiryReply {
  id?: string;
  sender_type?: 'admin' | 'ai_system' | 'parent';
  sender_id?: string;
  sender_name?: string;
  sent_by?: string;
  sent_at?: string;
  message: string;
  created_at?: string;
  channel?: string;
  sent_via_email?: boolean;
  sent_via_notification?: boolean;
  approved_by_id?: string;
  approved_by_name?: string;
}

export interface ContactMessage {
  id: string;
  reference_no?: string;
  name: string;
  email: string;
  phone: string;
  subject: string;
  message: string;
  created_at: string;
  read: boolean;
  replied?: boolean;
  status?: InquiryStatus;
  intent?: string;
  parent_user_id?: string;
  verified_parent_id?: string;
  verified_parent_name?: string;
  verified_student_ids?: string[];
  ai_draft_reply?: string;
  ai_generated_at?: string;
  ai_intent_analysis?: {
    is_fee_inquiry: boolean;
    parent_verified: boolean;
    verification_notes: string;
    student_count: number;
  };
  replies?: InquiryReply[];
  resolved_at?: string;
  resolved_by?: string;
}

export interface SchoolSettings {
  school_name: string;
  short_name: string;
  slogan: string;
  location: string;
  google_maps_code: string;
  google_maps_embed_query: string;
  phone: string;
  alt_phone: string;
  email: string;
  admission_email: string;
  affiliation: string;
  registration_info: string;
  school_timings_summer: string;
  school_timings_winter: string;
  principal_name: string;
  principal_message: string;
  about_text: string;
  mission: string;
  vision: string;
  core_values: string[];
  social_facebook: string;
  social_whatsapp: string;
  hero_badge: string;
  hero_title: string;
  hero_subtitle: string;
  features: { title: string; description: string; icon: string }[];
  academic_levels: { level: string; grades: string; description: string; stream: string }[];
  facilities: { name: string; description: string; image: string }[];
  testimonials: { name: string; role: string; quote: string; year: string }[];
}

export interface MongoServerStatus {
  connected: boolean;
  state: 'connected' | 'connecting' | 'disconnected' | 'error';
  isAtlas: boolean;
  databaseName: string;
  host: string;
  uriMasked: string;
  error?: string;
  latencyMs?: number;
  collectionsCount?: number;
  collections?: { name: string; count: number }[];
  lastChecked: string;
}

export interface SupabaseServerStatus {
  connected: boolean;
  projectId: string;
  url: string;
  authWorking: boolean;
  tablesFound: boolean;
  tableDetails: Record<string, boolean>;
  message: string;
  lastChecked: string;
}

export type PaymentLifecycleStatus =
  | 'Initiated'
  | 'Pending Verification'
  | 'Processing'
  | 'Paid'
  | 'Failed'
  | 'Rejected'
  | 'Refunded';

export type PaymentVerificationStatus = 'Pending' | 'Verified' | 'Rejected';

export interface PaymentTransaction {
  id: string;
  fee_id: string;
  student_id: string;
  payment_reference: string;
  receipt_no: string;
  transaction_id?: string;
  date: string;
  amount: number;
  method: string;
  status: PaymentLifecycleStatus;
  verification_status: PaymentVerificationStatus;
  parent_user_id?: string;
  parent_name?: string;
  parent_phone?: string;
  student_name?: string;
  admission_no?: string;
  class_name?: string;
  fee_month?: string;
  year?: number;
  notes: string;
  received_by: string;
  gateway_provider?: string;
  bank_name?: string;
  account_number?: string;
  deposit_date?: string;
  deposit_slip_ref?: string;
  receipt_attachment_url?: string;
  verified_by_id?: string;
  verified_by_name?: string;
  verified_at?: string;
  rejection_reason?: string;
  sms_status?: string;
  sms_message?: string;
  sms_sent_at?: string;
  created_at?: string;
}

export interface BankAccountSetting {
  bank_name: string;
  account_title: string;
  account_number: string;
  iban: string;
  branch: string;
  active: boolean;
}

export interface MobileWalletSetting {
  provider: 'JazzCash' | 'Easypaisa' | 'Raast';
  account_title: string;
  mobile_number: string;
  active: boolean;
}

export interface PaymentSettings {
  gateways: {
    jazzcash_enabled: boolean;
    easypaisa_enabled: boolean;
    raast_enabled: boolean;
    mode: 'Sandbox' | 'Live';
  };
  bank_accounts: BankAccountSetting[];
  wallets: MobileWalletSetting[];
  policies: {
    allow_partial: boolean;
    min_partial_amount: number;
    late_fee_amount: number;
    late_fee_days_grace: number;
    payment_instructions: string;
  };
  sms: {
    enabled: boolean;
    provider: 'simulated' | 'jazz' | 'telenor' | 'custom';
    template_submission: string;
    template_approved: string;
    template_rejected: string;
  };
}

export interface OutstandingFeeSummary {
  total_outstanding: number;
  current_month_fee: number;
  previous_balance: number;
  late_fee_fine: number;
  next_due_date: string;
  status: 'All Cleared' | 'Partial' | 'Pending Dues' | 'Overdue';
  pending_vouchers_count: number;
}

export interface ExpenseRecord {
  id: string;
  title: string;
  category: 'Utilities' | 'Salaries' | 'Maintenance' | 'Supplies' | 'Transport' | 'Events' | 'Other';
  amount: number;
  expense_date: string;
  payment_method: string;
  reference?: string;
  notes?: string;
  created_by: string;
  created_by_name: string;
  created_at: string;
  updated_at: string;
}

export interface PayrollRecord {
  id: string;
  staff_id: string;
  staff_name: string;
  designation: string;
  salary_month: number;
  salary_year: number;
  basic_salary: number;
  allowances: number;
  deductions: number;
  net_salary: number;
  paid_amount: number;
  payment_date?: string;
  payment_method?: string;
  payment_history: Array<{ amount: number; payment_date: string; payment_method: string; recorded_by: string; recorded_at: string }>;
  notes?: string;
  status: 'Unpaid' | 'Partially Paid' | 'Paid';
  created_by: string;
  created_at: string;
  updated_at: string;
}


export interface LibraryBook {
  id: string;
  book_id: string;
  title: string;
  author: string;
  isbn: string;
  category: string;
  publisher: string;
  shelf_location: string;
  total_copies: number;
  available_copies: number;
  active: boolean;
}
export interface LibraryLoan {
  id: string;
  loan_id: string;
  book_id: string;
  book_title: string;
  student_id: string;
  student_name: string;
  admission_no: string;
  class_name: string;
  section: string;
  issued_at: string;
  due_date: string;
  returned_at?: string;
  status: 'Issued' | 'Returned';
  display_status?: 'Issued' | 'Returned' | 'Overdue';
}

export interface VerifiedFeeCollectionRecord {
  id: string;
  date: string;
  amount: number;
  method: string;
  receipt_no: string;
  student_id: string;
  student_name: string;
  class_name: string;
  fee_month: string;
  year: number | null;
  verification_status: 'Verified';
}

export interface TransportVehicle { vehicle_id:string; registration_no:string; vehicle_type:string; capacity:number; driver_name:string; driver_phone:string; active:boolean; }
export interface TransportRoute { route_id:string; name:string; area:string; pickup_points:string[]; monthly_fee:number; vehicle_id:string; vehicle_label:string; active:boolean; }
export interface TransportAssignment { assignment_id:string; student_id:string; student_name:string; admission_no:string; class_name:string; section:string; route_id:string; route_name:string; pickup_point:string; status:'Active'|'Inactive'; }
export interface TransportOverview { vehicles:TransportVehicle[]; routes:TransportRoute[]; assignments:TransportAssignment[]; }

export interface LeaveRequest { request_id: string; student_id: string; student_name: string; class_name: string; section: string; from_date: string; to_date: string; reason: string; status: 'Pending' | 'Approved' | 'Rejected'; reviewer_id?: string; reviewer_name?: string; review_note?: string; reviewed_at?: string; created_at?: string; }

export interface InventoryItem { id?: string; item_id: string; name: string; category: string; unit: string; description?: string; location?: string; quantity_on_hand: number; reorder_level: number; active: boolean; low_stock?: boolean; created_at?: string; updated_at?: string; }
export interface InventoryMovement { movement_id: string; item_id: string; item_name: string; movement_type: 'Stock In' | 'Stock Out'; quantity: number; balance_after: number; reason: string; reference?: string; performed_by: string; performed_by_name: string; created_at: string; }

export interface ParentTeacherMeeting {
  meeting_id: string; student_id: string; student_name: string; class_name: string; section: string;
  parent_user_id: string; parent_name: string; teacher_id: string; teacher_name: string; subject: string;
  meeting_date: string; meeting_time: string; topic: string; parent_message: string;
  status: 'Requested' | 'Approved' | 'Rejected' | 'Completed' | 'Cancelled'; teacher_response: string;
  created_at?: string; updated_at?: string;
}

export interface LessonPlan {
  plan_id: string; teacher_id: string; teacher_name: string; class_name: string; section: string; subject: string;
  lesson_date: string; topic: string; learning_objectives: string; teaching_materials: string; activities: string;
  homework: string; duration_minutes: number; status: 'Draft' | 'Planned' | 'Taught'; created_at?: string; updated_at?: string;
}


export interface StudentDocumentRequest {
  request_id: string; student_id: string; student_name: string; class_name: string; section: string;
  requested_by_user_id: string; requested_by_name: string; requested_by_role: 'student' | 'parent';
  document_type: 'Bonafide Certificate' | 'Character Certificate' | 'Fee Certificate' | 'Academic Transcript' | 'Transfer Certificate' | 'Other';
  purpose: string; copies: number; status: 'Pending' | 'Approved' | 'Rejected' | 'Ready' | 'Issued';
  admin_note: string; reviewed_by_user_id: string; reviewed_by_name: string; reviewed_at?: string; issued_at?: string;
  created_at?: string; updated_at?: string;
}

export interface PermissionConsent {
  consent_id: string;
  student_id: string;
  student_name: string;
  class_name: string;
  section: string;
  consent_type: 'Trip' | 'Activity' | 'Media' | 'Medical' | 'Other';
  title: string;
  description: string;
  event_date: string;
  due_date: string;
  status: 'Pending' | 'Granted' | 'Declined' | 'Cancelled';
  parent_user_id: string;
  parent_name: string;
  parent_response_note: string;
  responded_at?: string;
  created_by_user_id: string;
  created_by_name: string;
  created_at?: string;
  updated_at?: string;
}

export interface StudentBehaviorRecord {
  record_id: string; student_id: string; student_name: string; class_name: string; section: string;
  category: 'Merit' | 'Discipline';
  record_type: 'Achievement' | 'Leadership' | 'GoodConduct' | 'Improvement' | 'Warning' | 'Misconduct' | 'Bullying' | 'Other';
  severity: 'Low' | 'Medium' | 'High'; title: string; description: string; record_date: string;
  teacher_id: string; teacher_name: string; created_by_user_id: string; created_by_name: string;
  status: 'PendingReview' | 'Approved' | 'Dismissed'; reviewer_note: string;
  reviewed_by_user_id: string; reviewed_by_name: string; reviewed_at?: string; created_at?: string;
}

export interface StudentSupportRequest {
  request_id: string; student_id: string; student_name: string; class_name: string; section: string;
  requested_by_user_id: string; requested_by_name: string; requested_by_role: 'student' | 'parent';
  request_type: 'Scholarship' | 'FeeConcession'; academic_year: string; reason: string; requested_support: string;
  status: 'Pending' | 'Approved' | 'Rejected' | 'Withdrawn'; review_note: string;
  reviewed_by_user_id: string; reviewed_by_name: string; reviewed_at?: string; created_at?: string;
}

export interface TeacherLeaveRequest {
  request_id: string; teacher_id: string; teacher_name: string; teacher_user_id: string;
  leave_type: 'Sick' | 'Casual' | 'Emergency' | 'Other'; from_date: string; to_date: string;
  total_days: number; reason: string; status: 'Pending' | 'Approved' | 'Rejected' | 'Cancelled';
  review_note: string; reviewed_by_user_id: string; reviewed_by_name: string; reviewed_at?: string; created_at?: string;
}

export interface TeacherSubstitution {
  substitution_id: string; leave_request_id: string; date: string; start_time: string; end_time: string;
  period_label: string; class_name: string; section: string; subject: string;
  absent_teacher_id: string; absent_teacher_name: string; substitute_teacher_id: string; substitute_teacher_name: string;
  reason: string; status: 'Assigned' | 'Acknowledged' | 'Completed' | 'Cancelled'; teacher_note: string;
  created_by_user_id: string; created_by_name: string; acknowledged_at?: string; completed_at?: string; created_at?: string;
}

export interface StudentExitClearanceItem {
  status: 'Pending' | 'Cleared' | 'Waived'; note: string; updated_by_user_id: string; updated_by_name: string; updated_at?: string;
}
export interface StudentExitRequest {
  request_id: string; student_id: string; student_name: string; class_name: string; section: string;
  requested_by_user_id: string; requested_by_name: string; requested_by_role: 'student' | 'parent';
  exit_type: 'Transfer' | 'Withdrawal'; effective_date: string; destination_school: string; reason: string;
  status: 'PendingClearance' | 'ReadyForApproval' | 'Approved' | 'Rejected' | 'Cancelled';
  clearances: { finance: StudentExitClearanceItem; library: StudentExitClearanceItem; transport: StudentExitClearanceItem; academic: StudentExitClearanceItem };
  decision_note: string; decided_by_user_id: string; decided_by_name: string; decided_at?: string; created_at?: string;
}

export interface StudentPickupContact {
  contact_id: string; student_id: string; student_name: string; class_name: string; section: string;
  contact_name: string; relationship: string; phone: string; note: string;
  status: 'Pending' | 'Approved' | 'Rejected' | 'Revoked';
  created_by_user_id: string; created_by_name: string; reviewed_by_user_id: string; reviewed_by_name: string;
  review_note: string; reviewed_at?: string; revoked_at?: string; created_at?: string;
}

export interface AttendanceCorrectionRequest {
  request_id: string; student_id: string; student_name: string; class_name: string; section: string;
  date: string; current_status: string; requested_status: 'Present'|'Absent'|'Late'|'Leave';
  reason: string; requested_by_user_id: string; requested_by_name: string; requested_by_role: 'student'|'parent';
  status: 'Pending'|'Approved'|'Rejected'|'Withdrawn'; review_note: string;
  reviewed_by_user_id: string; reviewed_by_name: string; reviewed_at?: string; created_at?: string;
}


export interface SchoolVisitor {
  visitor_id: string; visitor_name: string; phone: string; purpose: string; person_to_visit: string;
  student_id: string; student_name: string; vehicle_number: string; remarks: string;
  status: 'CheckedIn' | 'CheckedOut'; check_in_at: string; check_out_at?: string;
  checked_in_by_user_id: string; checked_in_by_name: string; checked_out_by_user_id: string; checked_out_by_name: string;
  created_at?: string; updated_at?: string;
}

export interface StudentFeedback {
  feedback_id: string; student_id: string; student_name: string; class_name: string; section: string;
  submitted_by_user_id: string; submitted_by_name: string; submitted_by_role: 'student'|'parent';
  category: 'Academic'|'Facilities'|'Transport'|'Safety'|'Staff'|'Other'; subject: string; message: string;
  status: 'Submitted'|'UnderReview'|'Resolved'|'Dismissed'; admin_response: string;
  reviewed_by_user_id: string; reviewed_by_name: string; reviewed_at?: string; created_at?: string;
}


export interface StudentGatePass { pass_id:string; student_id:string; student_name:string; class_name:string; section:string; reason:string; destination:string; guardian_phone:string; departure_at:string; expected_return_at?:string; status:'Issued'|'Returned'|'Cancelled'; issued_by_user_id:string; issued_by_name:string; returned_at?:string; return_note:string; created_at:string; updated_at:string; }

export interface FacilityMaintenanceRequest {
  request_id: string; title: string; category: string; location: string; description: string;
  priority: 'Low'|'Medium'|'High'|'Urgent'; status: 'Open'|'InProgress'|'Completed'|'Cancelled';
  reported_by: string; assigned_to: string; resolution_note: string; completed_at?: string; created_at: string; updated_at: string;
}

export interface StudentProfileUpdateRequest { request_id:string; student_id:string; student_name:string; class_name:string; section:string; requested_by_user_id:string; requested_by_name:string; requested_by_role:'student'|'parent'; changes:{contact_no?:string;address?:string;emergency_contact?:string}; reason:string; status:'Pending'|'Approved'|'Rejected'; review_note:string; reviewed_by_user_id:string; reviewed_by_name:string; reviewed_at?:string; created_at?:string; }

export interface StaffPerformanceReview {
  review_id: string; teacher_id: string; teacher_name: string; subject: string; review_period: string;
  ratings: { teaching_quality: 1|2|3|4|5; punctuality: 1|2|3|4|5; classroom_management: 1|2|3|4|5; student_engagement: 1|2|3|4|5; professional_development: 1|2|3|4|5 };
  overall_score: number; strengths: string; improvement_areas: string; goals: string; confidential_note: string;
  reviewed_by_name: string; created_at?: string;
}

export interface SchoolLostFoundItem {
  item_id: string; item_name: string; description: string; category: string; location_found: string; date_found: string;
  status: 'Found'|'Claimed'|'Disposed'; claimed_by: string; claim_contact: string; notes: string; recorded_by_name: string; created_at?: string;
}

export interface StaffTraining { training_id:string; teacher_id:string; teacher_name:string; title:string; provider:string; training_type:string; start_date:string; end_date:string; hours:number; status:'Planned'|'In Progress'|'Completed'|'Cancelled'; notes:string; created_by_name:string; created_at?:string; }

export interface StudentPromotion { promotion_id:string; student_id:string; student_name:string; from_class:string; from_section:string; to_class:string; to_section:string; from_academic_year:string; to_academic_year:string; decision:'Pending'|'Promoted'|'Retained'|'Deferred'; notes:string; decided_by_name:string; decided_at?:string; created_at?:string; }

export interface ExamSeatingPlan {plan_id:string;exam_id:string;exam_title:string;exam_date:string;session:'Morning'|'Afternoon';class_name:string;section:string;room:string;capacity:number;seats:Array<{student_id:string;student_name:string;roll_no:string;seat_number:string}>;created_by_name:string;created_at?:string;}

export type ExamAttendanceStatus = 'Unmarked' | 'Present' | 'Absent' | 'Late' | 'Excused';
export interface ExamAttendanceRecord { attendance_id: string; plan_id: string; exam_id: string; exam_title: string; exam_date: string; session: 'Morning'|'Afternoon'; room: string; class_name: string; section: string; invigilators: Array<{teacher_id:string;teacher_name:string}>; marks: Array<{student_id:string;student_name:string;roll_no:string;seat_number:string;status:ExamAttendanceStatus;note:string}>; recorded_by_name:string; created_at?:string; }

export type ExamIncidentCategory = 'Malpractice'|'DisruptiveBehaviour'|'UnauthorizedMaterial'|'Safety'|'Medical'|'Other';
export type ExamIncidentSeverity = 'Low'|'Medium'|'High'|'Critical';
export type ExamIncidentStatus = 'Open'|'UnderReview'|'Resolved'|'Dismissed';
export interface ExamIncident { incident_id:string; plan_id:string; exam_id:string; exam_title:string; exam_date:string; session:'Morning'|'Afternoon'; room:string; class_name:string; section:string; category:ExamIncidentCategory; severity:ExamIncidentSeverity; title:string; description:string; involved_student_id:string; involved_student_name:string; action_taken:string; status:ExamIncidentStatus; resolution_note:string; reported_by_user_id:string; reported_by_name:string; reviewed_by_name:string; created_at?:string; updated_at?:string; }
