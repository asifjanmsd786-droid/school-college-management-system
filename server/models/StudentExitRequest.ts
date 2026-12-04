import mongoose, { Schema, type Document } from 'mongoose';

export type StudentExitType = 'Transfer' | 'Withdrawal';
export type StudentExitStatus = 'PendingClearance' | 'ReadyForApproval' | 'Approved' | 'Rejected' | 'Cancelled';
export type StudentClearanceStatus = 'Pending' | 'Cleared' | 'Waived';

const ClearanceItemSchema = new Schema({
  status: { type: String, enum: ['Pending','Cleared','Waived'], default: 'Pending' },
  note: { type: String, default: '', maxlength: 500 },
  updated_by_user_id: { type: String, default: '' },
  updated_by_name: { type: String, default: '' },
  updated_at: { type: Date },
}, { _id: false });

export interface IStudentExitRequest extends Document {
  request_id: string;
  student_id: string;
  student_name: string;
  class_name: string;
  section: string;
  requested_by_user_id: string;
  requested_by_name: string;
  requested_by_role: 'student' | 'parent';
  exit_type: StudentExitType;
  effective_date: string;
  destination_school: string;
  reason: string;
  status: StudentExitStatus;
  clearances: {
    finance: { status: StudentClearanceStatus; note: string; updated_by_user_id: string; updated_by_name: string; updated_at?: Date };
    library: { status: StudentClearanceStatus; note: string; updated_by_user_id: string; updated_by_name: string; updated_at?: Date };
    transport: { status: StudentClearanceStatus; note: string; updated_by_user_id: string; updated_by_name: string; updated_at?: Date };
    inventory: { status: StudentClearanceStatus; note: string; updated_by_user_id: string; updated_by_name: string; updated_at?: Date };
    academic: { status: StudentClearanceStatus; note: string; updated_by_user_id: string; updated_by_name: string; updated_at?: Date };
    documents: { status: StudentClearanceStatus; note: string; updated_by_user_id: string; updated_by_name: string; updated_at?: Date };
  };
  decision_note: string;
  decided_by_user_id: string;
  decided_by_name: string;
  decided_at?: Date;
  created_at: Date;
  updated_at: Date;
}

const StudentExitRequestSchema = new Schema<IStudentExitRequest>({
  request_id: { type: String, required: true, unique: true, index: true },
  student_id: { type: String, required: true, index: true },
  student_name: { type: String, required: true },
  class_name: { type: String, required: true },
  section: { type: String, required: true },
  requested_by_user_id: { type: String, required: true, index: true },
  requested_by_name: { type: String, required: true },
  requested_by_role: { type: String, enum: ['student','parent'], required: true },
  exit_type: { type: String, enum: ['Transfer','Withdrawal'], required: true },
  effective_date: { type: String, required: true },
  destination_school: { type: String, default: '', maxlength: 200 },
  reason: { type: String, required: true, maxlength: 1200 },
  status: { type: String, enum: ['PendingClearance','ReadyForApproval','Approved','Rejected','Cancelled'], default: 'PendingClearance', index: true },
  clearances: {
    finance: { type: ClearanceItemSchema, default: () => ({}) },
    library: { type: ClearanceItemSchema, default: () => ({}) },
    transport: { type: ClearanceItemSchema, default: () => ({}) },
    inventory: { type: ClearanceItemSchema, default: () => ({}) },
    academic: { type: ClearanceItemSchema, default: () => ({}) },
    documents: { type: ClearanceItemSchema, default: () => ({}) },
  },
  decision_note: { type: String, default: '', maxlength: 1000 },
  decided_by_user_id: { type: String, default: '' },
  decided_by_name: { type: String, default: '' },
  decided_at: { type: Date },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }, autoIndex: false });

StudentExitRequestSchema.index({ student_id: 1, status: 1, created_at: -1 });
StudentExitRequestSchema.index(
  { student_id: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: ['PendingClearance', 'ReadyForApproval'] } },
    name: 'student_id_active_exit_unique',
  },
);
StudentExitRequestSchema.index({ requested_by_user_id: 1, created_at: -1 });
export const StudentExitRequestModel = mongoose.models.StudentExitRequest || mongoose.model<IStudentExitRequest>('StudentExitRequest', StudentExitRequestSchema);
