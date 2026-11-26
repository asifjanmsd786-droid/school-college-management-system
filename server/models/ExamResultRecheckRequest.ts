import mongoose, { Schema, type Document } from 'mongoose';

export type ExamResultRecheckStatus = 'Pending' | 'Reviewed' | 'Corrected' | 'Rejected' | 'Withdrawn';

export interface IExamResultRecheckRequest extends Document {
  request_id: string;
  result_id: string;
  exam_id: string;
  exam_title: string;
  student_id: string;
  student_name: string;
  class_name: string;
  section: string;
  subject_name: string;
  original_marks: number;
  total_marks: number;
  reason: string;
  requested_by_user_id: string;
  requested_by_name: string;
  requested_by_role: 'student' | 'parent';
  status: ExamResultRecheckStatus;
  corrected_marks?: number;
  review_note: string;
  reviewed_by_user_id: string;
  reviewed_by_name: string;
  reviewed_at?: Date;
  created_at: Date;
  updated_at: Date;
}

const ExamResultRecheckRequestSchema = new Schema<IExamResultRecheckRequest>({
  request_id: { type: String, required: true, unique: true, index: true },
  result_id: { type: String, required: true, index: true },
  exam_id: { type: String, required: true, index: true },
  exam_title: { type: String, required: true },
  student_id: { type: String, required: true, index: true },
  student_name: { type: String, required: true },
  class_name: { type: String, required: true },
  section: { type: String, required: true },
  subject_name: { type: String, required: true },
  original_marks: { type: Number, required: true, min: 0 },
  total_marks: { type: Number, required: true, min: 1 },
  reason: { type: String, required: true, maxlength: 1200 },
  requested_by_user_id: { type: String, required: true, index: true },
  requested_by_name: { type: String, required: true },
  requested_by_role: { type: String, enum: ['student','parent'], required: true },
  status: { type: String, enum: ['Pending','Reviewed','Corrected','Rejected','Withdrawn'], default: 'Pending', index: true },
  corrected_marks: { type: Number, min: 0 },
  review_note: { type: String, default: '', maxlength: 1000 },
  reviewed_by_user_id: { type: String, default: '' },
  reviewed_by_name: { type: String, default: '' },
  reviewed_at: { type: Date },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }, autoIndex: false });

ExamResultRecheckRequestSchema.index({ result_id: 1, subject_name: 1, status: 1 });
ExamResultRecheckRequestSchema.index({ result_id: 1, subject_name: 1 }, { unique: true, partialFilterExpression: { status: 'Pending' }, name: 'result_id_1_subject_name_1_pending_unique' });
ExamResultRecheckRequestSchema.index({ student_id: 1, created_at: -1 });
export const ExamResultRecheckRequestModel = mongoose.models.ExamResultRecheckRequest || mongoose.model<IExamResultRecheckRequest>('ExamResultRecheckRequest', ExamResultRecheckRequestSchema);
