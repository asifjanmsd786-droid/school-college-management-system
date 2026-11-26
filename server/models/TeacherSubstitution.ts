import mongoose, { Schema, type Document } from 'mongoose';

export type TeacherSubstitutionStatus = 'Assigned' | 'Acknowledged' | 'Completed' | 'Cancelled';

export interface ITeacherSubstitution extends Document {
  substitution_id: string;
  leave_request_id: string;
  date: string;
  start_time: string;
  end_time: string;
  minute_slots: string[];
  period_label: string;
  class_name: string;
  section: string;
  subject: string;
  absent_teacher_id: string;
  absent_teacher_name: string;
  substitute_teacher_id: string;
  substitute_teacher_name: string;
  reason: string;
  status: TeacherSubstitutionStatus;
  teacher_note: string;
  created_by_user_id: string;
  created_by_name: string;
  acknowledged_at?: Date;
  completed_at?: Date;
  created_at: Date;
  updated_at: Date;
}

const TeacherSubstitutionSchema = new Schema<ITeacherSubstitution>({
  substitution_id: { type: String, required: true, unique: true, index: true },
  leave_request_id: { type: String, required: true, index: true },
  date: { type: String, required: true, index: true },
  start_time: { type: String, required: true },
  end_time: { type: String, required: true },
  minute_slots: { type: [String], required: true, validate: (values: string[]) => values.length > 0 && values.length <= 1440 },
  period_label: { type: String, required: true, maxlength: 80 },
  class_name: { type: String, required: true },
  section: { type: String, required: true },
  subject: { type: String, required: true },
  absent_teacher_id: { type: String, required: true, index: true },
  absent_teacher_name: { type: String, required: true },
  substitute_teacher_id: { type: String, required: true, index: true },
  substitute_teacher_name: { type: String, required: true },
  reason: { type: String, default: '', maxlength: 600 },
  status: { type: String, enum: ['Assigned','Acknowledged','Completed','Cancelled'], default: 'Assigned', index: true },
  teacher_note: { type: String, default: '', maxlength: 600 },
  created_by_user_id: { type: String, required: true },
  created_by_name: { type: String, required: true },
  acknowledged_at: { type: Date },
  completed_at: { type: Date },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }, autoIndex: false });

TeacherSubstitutionSchema.index(
  { substitute_teacher_id: 1, date: 1, minute_slots: 1 },
  { unique: true, partialFilterExpression: { status: { $in: ['Assigned', 'Acknowledged'] } }, name: 'uniq_active_substitute_teacher_minute' },
);
TeacherSubstitutionSchema.index(
  { date: 1, class_name: 1, section: 1, minute_slots: 1 },
  { unique: true, partialFilterExpression: { status: { $in: ['Assigned', 'Acknowledged'] } }, name: 'uniq_active_class_section_minute' },
);
export const TeacherSubstitutionModel = mongoose.models.TeacherSubstitution || mongoose.model<ITeacherSubstitution>('TeacherSubstitution', TeacherSubstitutionSchema);
