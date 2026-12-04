import mongoose, { Schema, type Document } from 'mongoose';

export type StudentDocumentRequestStatus = 'Pending' | 'Approved' | 'Rejected' | 'Ready' | 'Issued' | 'Cancelled';
export type StudentDocumentType = 'Bonafide Certificate' | 'Character Certificate' | 'Fee Certificate' | 'Academic Transcript' | 'Transfer Certificate' | 'Other';

export interface IStudentDocumentRequest extends Document {
  request_id: string;
  student_id: string;
  student_name: string;
  class_name: string;
  section: string;
  requested_by_user_id: string;
  requested_by_name: string;
  requested_by_role: 'student' | 'parent';
  document_type: StudentDocumentType;
  purpose: string;
  copies: number;
  status: StudentDocumentRequestStatus;
  admin_note: string;
  reviewed_by_user_id: string;
  reviewed_by_name: string;
  reviewed_at?: Date;
  issued_at?: Date;
  cancelled_at?: Date;
  cancelled_by_user_id: string;
  cancelled_by_name: string;
  created_at: Date;
  updated_at: Date;
}

const StudentDocumentRequestSchema = new Schema<IStudentDocumentRequest>({
  request_id: { type: String, required: true, unique: true, index: true },
  student_id: { type: String, required: true, index: true },
  student_name: { type: String, required: true },
  class_name: { type: String, required: true },
  section: { type: String, required: true },
  requested_by_user_id: { type: String, required: true, index: true },
  requested_by_name: { type: String, required: true },
  requested_by_role: { type: String, enum: ['student', 'parent'], required: true },
  document_type: { type: String, enum: ['Bonafide Certificate','Character Certificate','Fee Certificate','Academic Transcript','Transfer Certificate','Other'], required: true },
  purpose: { type: String, required: true, maxlength: 800 },
  copies: { type: Number, required: true, min: 1, max: 5, default: 1 },
  status: { type: String, enum: ['Pending','Approved','Rejected','Ready','Issued','Cancelled'], default: 'Pending', index: true },
  admin_note: { type: String, default: '', maxlength: 1000 },
  reviewed_by_user_id: { type: String, default: '' },
  reviewed_by_name: { type: String, default: '' },
  reviewed_at: { type: Date },
  issued_at: { type: Date },
  cancelled_at: { type: Date },
  cancelled_by_user_id: { type: String, default: '' },
  cancelled_by_name: { type: String, default: '' },
}, {
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  // Existing production records require a read-only duplicate preflight before this unique index is created.
  autoIndex: false,
});

StudentDocumentRequestSchema.index({ requested_by_user_id: 1, created_at: -1 });
StudentDocumentRequestSchema.index({ student_id: 1, status: 1 });
// Enforce one active request per requester/student/document even under concurrent submissions.
StudentDocumentRequestSchema.index(
  { student_id: 1, document_type: 1 },
  { unique: true, partialFilterExpression: { status: { $in: ['Pending', 'Approved', 'Ready'] } }, name: 'student_id_1_document_type_1_active_unique' }
);
export const StudentDocumentRequestModel = mongoose.models.StudentDocumentRequest || mongoose.model<IStudentDocumentRequest>('StudentDocumentRequest', StudentDocumentRequestSchema);
