import mongoose, { Schema, Document } from 'mongoose';

export type LeaveRequestStatus = 'Pending' | 'Approved' | 'Rejected';

export interface ILeaveRequest extends Document {
  request_id: string;
  student_id: string;
  student_name: string;
  class_name: string;
  section: string;
  from_date: string;
  to_date: string;
  reason: string;
  overlap_day_keys: string[];
  active_for_overlap: boolean;
  status: LeaveRequestStatus;
  reviewer_id?: string;
  reviewer_name?: string;
  review_note?: string;
  reviewed_at?: Date;
  created_at: Date;
  updated_at: Date;
}

const LeaveRequestSchema = new Schema<ILeaveRequest>({
  request_id: { type: String, required: true, unique: true, index: true },
  student_id: { type: String, required: true, index: true },
  student_name: { type: String, required: true, trim: true },
  class_name: { type: String, required: true, trim: true, index: true },
  section: { type: String, required: true, trim: true, default: 'A' },
  from_date: { type: String, required: true, index: true },
  to_date: { type: String, required: true },
  reason: { type: String, required: true, trim: true, maxlength: 1000 },
  overlap_day_keys: { type: [String], default: [] },
  active_for_overlap: { type: Boolean, default: true, index: true },
  status: { type: String, enum: ['Pending', 'Approved', 'Rejected'], default: 'Pending', index: true },
  reviewer_id: { type: String, default: '' },
  reviewer_name: { type: String, default: '' },
  review_note: { type: String, default: '', maxlength: 1000 },
  reviewed_at: { type: Date },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }, autoIndex: false });

LeaveRequestSchema.index({ student_id: 1, created_at: -1 });
LeaveRequestSchema.index({ class_name: 1, section: 1, status: 1 });
// Keep dates reserved while a request is Pending or Approved; rejection releases them.
LeaveRequestSchema.index(
  { student_id: 1, overlap_day_keys: 1 },
  { unique: true, partialFilterExpression: { active_for_overlap: true } }
);

export const LeaveRequestModel = mongoose.models.LeaveRequest ||
  mongoose.model<ILeaveRequest>('LeaveRequest', LeaveRequestSchema);
