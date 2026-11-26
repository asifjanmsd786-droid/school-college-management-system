import mongoose, { Schema, Document } from 'mongoose';

export type ExamAttendanceStatus = 'Unmarked' | 'Present' | 'Absent' | 'Late' | 'Excused';
export interface IExamAttendance extends Document {
  attendance_id: string;
  plan_id: string;
  exam_id: string;
  exam_title: string;
  exam_date: string;
  session: 'Morning' | 'Afternoon';
  room: string;
  class_name: string;
  section: string;
  invigilators: Array<{ teacher_id: string; teacher_name: string }>;
  marks: Array<{ student_id: string; student_name: string; roll_no: string; seat_number: string; status: ExamAttendanceStatus; note: string }>;
  recorded_by_name: string;
  created_at: Date;
  updated_at: Date;
}
const schema = new Schema<IExamAttendance>({
  attendance_id: { type: String, required: true, unique: true, index: true },
  plan_id: { type: String, required: true, unique: true, index: true },
  exam_id: { type: String, required: true, index: true },
  exam_title: { type: String, required: true },
  exam_date: { type: String, required: true, index: true },
  session: { type: String, enum: ['Morning', 'Afternoon'], required: true },
  room: { type: String, required: true },
  class_name: { type: String, required: true },
  section: { type: String, required: true },
  invigilators: [{ teacher_id: { type: String, required: true }, teacher_name: { type: String, required: true } }],
  marks: [{ student_id: { type: String, required: true }, student_name: { type: String, required: true }, roll_no: { type: String, required: true }, seat_number: { type: String, required: true }, status: { type: String, enum: ['Unmarked', 'Present', 'Absent', 'Late', 'Excused'], default: 'Unmarked' }, note: { type: String, maxlength: 300, default: '' } }],
  recorded_by_name: { type: String, default: '' },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }, autoIndex: false });
schema.index(
  { exam_date: 1, session: 1, 'invigilators.teacher_id': 1 },
  { unique: true, partialFilterExpression: { 'invigilators.0': { $exists: true } }, name: 'uniq_exam_session_invigilator' },
);
export const ExamAttendanceModel = mongoose.models.ExamAttendance || mongoose.model<IExamAttendance>('ExamAttendance', schema);
