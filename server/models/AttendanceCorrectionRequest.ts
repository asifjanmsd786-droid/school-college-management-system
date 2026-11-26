import mongoose, { Schema, type Document } from 'mongoose';

export type AttendanceCorrectionStatus = 'Pending' | 'Approved' | 'Rejected' | 'Withdrawn';
export type RequestedAttendanceStatus = 'Present' | 'Absent' | 'Late' | 'Leave';

export interface IAttendanceCorrectionRequest extends Document {
  request_id: string;
  student_id: string;
  student_name: string;
  class_name: string;
  section: string;
  date: string;
  current_status: string;
  requested_status: RequestedAttendanceStatus;
  reason: string;
  requested_by_user_id: string;
  requested_by_name: string;
  requested_by_role: 'student' | 'parent';
  status: AttendanceCorrectionStatus;
  review_note: string;
  reviewed_by_user_id: string;
  reviewed_by_name: string;
  reviewed_at?: Date;
  created_at: Date;
  updated_at: Date;
}

const AttendanceCorrectionRequestSchema = new Schema<IAttendanceCorrectionRequest>({
  request_id: { type: String, required: true, unique: true, index: true },
  student_id: { type: String, required: true, index: true },
  student_name: { type: String, required: true },
  class_name: { type: String, required: true },
  section: { type: String, required: true },
  date: { type: String, required: true },
  current_status: { type: String, default: 'Missing' },
  requested_status: { type: String, enum: ['Present','Absent','Late','Leave'], required: true },
  reason: { type: String, required: true, maxlength: 1200 },
  requested_by_user_id: { type: String, required: true, index: true },
  requested_by_name: { type: String, required: true },
  requested_by_role: { type: String, enum: ['student','parent'], required: true },
  status: { type: String, enum: ['Pending','Approved','Rejected','Withdrawn'], default: 'Pending', index: true },
  review_note: { type: String, default: '', maxlength: 1000 },
  reviewed_by_user_id: { type: String, default: '' },
  reviewed_by_name: { type: String, default: '' },
  reviewed_at: { type: Date },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }, autoIndex: false });

AttendanceCorrectionRequestSchema.index({ student_id: 1, date: 1, status: 1 });
// A student/date may have only one active pending request. Historical reviewed rows remain allowed.
AttendanceCorrectionRequestSchema.index(
  { student_id: 1, date: 1 },
  { unique: true, partialFilterExpression: { status: 'Pending' }, name: 'student_id_1_date_1_pending_unique' },
);
AttendanceCorrectionRequestSchema.index({ requested_by_user_id: 1, created_at: -1 });
export const AttendanceCorrectionRequestModel = mongoose.models.AttendanceCorrectionRequest || mongoose.model<IAttendanceCorrectionRequest>('AttendanceCorrectionRequest', AttendanceCorrectionRequestSchema);
