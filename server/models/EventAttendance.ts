import mongoose, { Schema, type Document } from 'mongoose';

export type EventAttendanceStatus = 'Attended' | 'Absent';

export interface IEventAttendance extends Document {
  attendance_id: string;
  event_id: string;
  event_title: string;
  event_date: string;
  student_id: string;
  student_name: string;
  class_name: string;
  section: string;
  status: EventAttendanceStatus;
  note: string;
  marked_by_user_id: string;
  marked_by_name: string;
  checked_in_at?: Date;
  created_at: Date;
  updated_at: Date;
}

const EventAttendanceSchema = new Schema<IEventAttendance>({
  attendance_id: { type: String, required: true, unique: true, index: true },
  event_id: { type: String, required: true, index: true },
  event_title: { type: String, required: true },
  event_date: { type: String, required: true },
  student_id: { type: String, required: true, index: true },
  student_name: { type: String, required: true },
  class_name: { type: String, required: true },
  section: { type: String, required: true },
  status: { type: String, enum: ['Attended','Absent'], required: true },
  note: { type: String, default: '', maxlength: 500 },
  marked_by_user_id: { type: String, required: true },
  marked_by_name: { type: String, required: true },
  checked_in_at: { type: Date },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

EventAttendanceSchema.index({ event_id: 1, student_id: 1 }, { unique: true });
EventAttendanceSchema.index({ event_id: 1, status: 1 });
export const EventAttendanceModel = mongoose.models.EventAttendance || mongoose.model<IEventAttendance>('EventAttendance', EventAttendanceSchema);
