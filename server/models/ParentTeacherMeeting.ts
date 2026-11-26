import mongoose, { Schema, Document } from 'mongoose';

export type ParentTeacherMeetingStatus = 'Requested' | 'Approved' | 'Rejected' | 'Completed' | 'Cancelled';
export interface IParentTeacherMeeting extends Document {
  meeting_id: string; student_id: string; student_name: string; class_name: string; section: string;
  parent_user_id: string; parent_name: string; teacher_id: string; teacher_name: string; subject: string;
  meeting_date: string; meeting_time: string; topic: string; parent_message: string;
  status: ParentTeacherMeetingStatus; teacher_response: string; created_at: Date; updated_at: Date;
}
const SchemaDef = new Schema<IParentTeacherMeeting>({
  meeting_id: { type: String, required: true, unique: true, index: true },
  student_id: { type: String, required: true, index: true }, student_name: { type: String, required: true },
  class_name: { type: String, required: true, index: true }, section: { type: String, required: true },
  parent_user_id: { type: String, required: true, index: true }, parent_name: { type: String, required: true },
  teacher_id: { type: String, required: true, index: true }, teacher_name: { type: String, required: true },
  subject: { type: String, required: true }, meeting_date: { type: String, required: true, index: true },
  meeting_time: { type: String, required: true }, topic: { type: String, required: true, maxlength: 160 },
  parent_message: { type: String, default: '', maxlength: 1200 },
  status: { type: String, enum: ['Requested','Approved','Rejected','Completed','Cancelled'], default: 'Requested', index: true },
  teacher_response: { type: String, default: '', maxlength: 1000 },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }, autoIndex: false });
SchemaDef.index({ teacher_id: 1, meeting_date: 1, meeting_time: 1, status: 1 });
SchemaDef.index({ teacher_id: 1, meeting_date: 1, meeting_time: 1 }, { unique: true, partialFilterExpression: { status: 'Approved' } });
// Prevent concurrent duplicate active requests from the same parent for the same child and slot.
SchemaDef.index(
  { parent_user_id: 1, student_id: 1, meeting_date: 1, meeting_time: 1 },
  { unique: true, partialFilterExpression: { status: { $in: ['Requested', 'Approved'] } } }
);
export const ParentTeacherMeetingModel = mongoose.models.ParentTeacherMeeting || mongoose.model<IParentTeacherMeeting>('ParentTeacherMeeting', SchemaDef);
