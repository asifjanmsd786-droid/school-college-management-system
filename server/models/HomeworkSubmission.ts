import mongoose, { Schema, Document } from 'mongoose';

export interface IHomeworkSubmission extends Document {
  submission_id: string;
  homework_id: string;
  student_id: string;
  student_name: string;
  admission_no: string;
  class_name: string;
  section: string;
  answer_text: string;
  submitted_at: Date;
  is_late: boolean;
  status: 'Submitted' | 'Reviewed';
  marks_awarded?: number;
  teacher_feedback?: string;
  reviewed_at?: Date;
  reviewed_by?: string;
  created_at: Date;
  updated_at: Date;
}

const HomeworkSubmissionSchema = new Schema<IHomeworkSubmission>({
  submission_id: { type: String, required: true, unique: true, trim: true, index: true },
  homework_id: { type: String, required: true, trim: true, index: true },
  student_id: { type: String, required: true, trim: true, index: true },
  student_name: { type: String, required: true, trim: true },
  admission_no: { type: String, required: true, trim: true },
  class_name: { type: String, required: true, trim: true },
  section: { type: String, required: true, trim: true },
  answer_text: { type: String, required: true, maxlength: 12000 },
  submitted_at: { type: Date, required: true, default: Date.now },
  is_late: { type: Boolean, default: false },
  status: { type: String, enum: ['Submitted', 'Reviewed'], default: 'Submitted', index: true },
  marks_awarded: { type: Number, min: 0 },
  teacher_feedback: { type: String, default: '', maxlength: 3000 },
  reviewed_at: { type: Date },
  reviewed_by: { type: String, default: '' },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }, autoIndex: false });

HomeworkSubmissionSchema.index({ homework_id: 1, student_id: 1 }, { unique: true });
HomeworkSubmissionSchema.index({ homework_id: 1, status: 1, submitted_at: -1 });

export const HomeworkSubmissionModel =
  mongoose.models.HomeworkSubmission ||
  mongoose.model<IHomeworkSubmission>('HomeworkSubmission', HomeworkSubmissionSchema);
