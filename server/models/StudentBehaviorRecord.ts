import mongoose, { Schema, type Document } from 'mongoose';

export type StudentBehaviorCategory = 'Merit' | 'Discipline';
export type StudentBehaviorStatus = 'PendingReview' | 'Approved' | 'Dismissed';
export type StudentBehaviorType = 'Achievement' | 'Leadership' | 'GoodConduct' | 'Improvement' | 'Warning' | 'Misconduct' | 'Bullying' | 'Other';
export type StudentBehaviorSeverity = 'Low' | 'Medium' | 'High';

export interface IStudentBehaviorRecord extends Document {
  record_id: string;
  student_id: string;
  student_name: string;
  class_name: string;
  section: string;
  category: StudentBehaviorCategory;
  record_type: StudentBehaviorType;
  severity: StudentBehaviorSeverity;
  title: string;
  description: string;
  record_date: string;
  teacher_id: string;
  teacher_name: string;
  created_by_user_id: string;
  created_by_name: string;
  status: StudentBehaviorStatus;
  reviewer_note: string;
  reviewed_by_user_id: string;
  reviewed_by_name: string;
  reviewed_at?: Date;
  created_at: Date;
  updated_at: Date;
}

const StudentBehaviorRecordSchema = new Schema<IStudentBehaviorRecord>({
  record_id: { type: String, required: true, unique: true, index: true },
  student_id: { type: String, required: true, index: true },
  student_name: { type: String, required: true },
  class_name: { type: String, required: true },
  section: { type: String, required: true },
  category: { type: String, enum: ['Merit','Discipline'], required: true },
  record_type: { type: String, enum: ['Achievement','Leadership','GoodConduct','Improvement','Warning','Misconduct','Bullying','Other'], required: true },
  severity: { type: String, enum: ['Low','Medium','High'], default: 'Low' },
  title: { type: String, required: true, maxlength: 160 },
  description: { type: String, required: true, maxlength: 1600 },
  record_date: { type: String, required: true },
  teacher_id: { type: String, default: '', index: true },
  teacher_name: { type: String, default: '' },
  created_by_user_id: { type: String, required: true, index: true },
  created_by_name: { type: String, required: true },
  status: { type: String, enum: ['PendingReview','Approved','Dismissed'], default: 'PendingReview', index: true },
  reviewer_note: { type: String, default: '', maxlength: 800 },
  reviewed_by_user_id: { type: String, default: '' },
  reviewed_by_name: { type: String, default: '' },
  reviewed_at: { type: Date },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }, autoIndex: false });

StudentBehaviorRecordSchema.index({ student_id: 1, status: 1, record_date: -1 });
StudentBehaviorRecordSchema.index({ created_by_user_id: 1, created_at: -1 });
export const StudentBehaviorRecordModel = mongoose.models.StudentBehaviorRecord || mongoose.model<IStudentBehaviorRecord>('StudentBehaviorRecord', StudentBehaviorRecordSchema);
