import mongoose, { Schema, type Document } from 'mongoose';

export type StudentSupportRequestType = 'Scholarship' | 'FeeConcession';
export type StudentSupportRequestStatus = 'Pending' | 'Approved' | 'Rejected' | 'Withdrawn';

export interface IStudentSupportRequest extends Document {
  request_id: string;
  student_id: string;
  student_name: string;
  class_name: string;
  section: string;
  requested_by_user_id: string;
  requested_by_name: string;
  requested_by_role: 'student' | 'parent';
  request_type: StudentSupportRequestType;
  academic_year: string;
  reason: string;
  requested_support: string;
  status: StudentSupportRequestStatus;
  review_note: string;
  reviewed_by_user_id: string;
  reviewed_by_name: string;
  reviewed_at?: Date;
  created_at: Date;
  updated_at: Date;
}

const StudentSupportRequestSchema = new Schema<IStudentSupportRequest>({
  request_id: { type: String, required: true, unique: true, index: true },
  student_id: { type: String, required: true, index: true },
  student_name: { type: String, required: true },
  class_name: { type: String, required: true },
  section: { type: String, required: true },
  requested_by_user_id: { type: String, required: true, index: true },
  requested_by_name: { type: String, required: true },
  requested_by_role: { type: String, enum: ['student','parent'], required: true },
  request_type: { type: String, enum: ['Scholarship','FeeConcession'], required: true },
  academic_year: { type: String, required: true },
  reason: { type: String, required: true, maxlength: 1200 },
  requested_support: { type: String, default: '', maxlength: 500 },
  status: { type: String, enum: ['Pending','Approved','Rejected','Withdrawn'], default: 'Pending', index: true },
  review_note: { type: String, default: '', maxlength: 1000 },
  reviewed_by_user_id: { type: String, default: '' },
  reviewed_by_name: { type: String, default: '' },
  reviewed_at: { type: Date },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }, autoIndex: false });

StudentSupportRequestSchema.index({ student_id: 1, academic_year: 1, request_type: 1, status: 1 });
StudentSupportRequestSchema.index({ requested_by_user_id: 1, created_at: -1 });
StudentSupportRequestSchema.index(
  { student_id: 1, academic_year: 1, request_type: 1 },
  { unique: true, partialFilterExpression: { status: { $in: ['Pending', 'Approved'] } }, name: 'student_id_1_academic_year_1_request_type_1_active_unique' }
);
export const StudentSupportRequestModel = mongoose.models.StudentSupportRequest || mongoose.model<IStudentSupportRequest>('StudentSupportRequest', StudentSupportRequestSchema);
