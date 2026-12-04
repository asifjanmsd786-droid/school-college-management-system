import mongoose, { Schema, type Document } from 'mongoose';

export type TeacherLeaveType = 'Sick' | 'Casual' | 'Emergency' | 'Other';
export type TeacherLeaveStatus = 'Pending' | 'Approved' | 'Rejected' | 'Cancelled';

export interface ITeacherLeaveRequest extends Document {
  request_id: string;
  teacher_id: string;
  teacher_name: string;
  teacher_user_id: string;
  leave_type: TeacherLeaveType;
  from_date: string;
  to_date: string;
  total_days: number;
  day_keys: string[];
  reason: string;
  status: TeacherLeaveStatus;
  review_note: string;
  reviewed_by_user_id: string;
  reviewed_by_name: string;
  reviewed_at?: Date;
  created_at: Date;
  updated_at: Date;
}

const TeacherLeaveRequestSchema = new Schema<ITeacherLeaveRequest>({
  request_id: { type: String, required: true, unique: true, index: true },
  teacher_id: { type: String, required: true, index: true },
  teacher_name: { type: String, required: true },
  teacher_user_id: { type: String, required: true, index: true },
  leave_type: { type: String, enum: ['Sick','Casual','Emergency','Other'], required: true },
  from_date: { type: String, required: true },
  to_date: { type: String, required: true },
  total_days: { type: Number, required: true, min: 1, max: 30 },
  day_keys: { type: [String], required: true, validate: (values: string[]) => values.length >= 1 && values.length <= 30 },
  reason: { type: String, required: true, maxlength: 1200 },
  status: { type: String, enum: ['Pending','Approved','Rejected','Cancelled'], default: 'Pending', index: true },
  review_note: { type: String, default: '', maxlength: 1000 },
  reviewed_by_user_id: { type: String, default: '' },
  reviewed_by_name: { type: String, default: '' },
  reviewed_at: { type: Date },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }, autoIndex: false });

TeacherLeaveRequestSchema.index({ teacher_id: 1, day_keys: 1 }, { unique: true, partialFilterExpression: { status: { $in: ['Pending', 'Approved'] } }, name: 'teacher_id_1_day_keys_1_active_unique' });
TeacherLeaveRequestSchema.index({ teacher_user_id: 1, created_at: -1 });
export const TeacherLeaveRequestModel = mongoose.models.TeacherLeaveRequest || mongoose.model<ITeacherLeaveRequest>('TeacherLeaveRequest', TeacherLeaveRequestSchema);
