import mongoose, { Schema, type Document } from 'mongoose';

export type StudentFeedbackCategory = 'Academic' | 'Facilities' | 'Transport' | 'Safety' | 'Staff' | 'Other';
export type StudentFeedbackStatus = 'Submitted' | 'UnderReview' | 'Resolved' | 'Dismissed';

export interface IStudentFeedback extends Document {
  feedback_id: string;
  student_id: string;
  student_name: string;
  class_name: string;
  section: string;
  submitted_by_user_id: string;
  submitted_by_name: string;
  submitted_by_role: 'student' | 'parent';
  category: StudentFeedbackCategory;
  subject: string;
  message: string;
  status: StudentFeedbackStatus;
  admin_response: string;
  reviewed_by_user_id: string;
  reviewed_by_name: string;
  reviewed_at?: Date;
  created_at: Date;
  updated_at: Date;
}

const StudentFeedbackSchema = new Schema<IStudentFeedback>({
  feedback_id: { type: String, required: true, unique: true, index: true },
  student_id: { type: String, required: true, index: true },
  student_name: { type: String, required: true },
  class_name: { type: String, required: true },
  section: { type: String, required: true },
  submitted_by_user_id: { type: String, required: true, index: true },
  submitted_by_name: { type: String, required: true },
  submitted_by_role: { type: String, enum: ['student', 'parent'], required: true },
  category: { type: String, enum: ['Academic','Facilities','Transport','Safety','Staff','Other'], required: true },
  subject: { type: String, required: true, maxlength: 120 },
  message: { type: String, required: true, maxlength: 3000 },
  status: { type: String, enum: ['Submitted','UnderReview','Resolved','Dismissed'], default: 'Submitted', index: true },
  admin_response: { type: String, default: '', maxlength: 1500 },
  reviewed_by_user_id: { type: String, default: '' },
  reviewed_by_name: { type: String, default: '' },
  reviewed_at: { type: Date },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

StudentFeedbackSchema.index({ student_id: 1, created_at: -1 });
StudentFeedbackSchema.index({ status: 1, created_at: -1 });
export const StudentFeedbackModel = mongoose.models.StudentFeedback || mongoose.model<IStudentFeedback>('StudentFeedback', StudentFeedbackSchema);
