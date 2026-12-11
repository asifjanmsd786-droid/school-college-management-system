import mongoose, { Schema, Document } from 'mongoose';

export interface IAttendance extends Document {
  student_id: string;
  student_name: string;
  class_name: string;
  section: string;
  date: string; // YYYY-MM-DD
  status: 'Present' | 'Absent' | 'Late' | 'Leave';
  remarks?: string;
  marked_by?: string;
  created_at: Date;
  updated_at: Date;
}

const AttendanceSchema = new Schema<IAttendance>(
  {
    student_id: {
      type: String,
      required: true,
      index: true,
    },
    student_name: {
      type: String,
      required: true,
      trim: true,
    },
    class_name: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    section: {
      type: String,
      required: true,
      trim: true,
      default: 'A',
    },
    date: {
      type: String,
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: ['Present', 'Absent', 'Late', 'Leave'],
      required: true,
      default: 'Present',
    },
    remarks: {
      type: String,
      trim: true,
      default: '',
    },
    marked_by: {
      type: String,
      trim: true,
      default: '',
    },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  }
);

AttendanceSchema.index({ student_id: 1, date: 1 }, { unique: true });

export const AttendanceModel = (mongoose.models.Attendance as mongoose.Model<IAttendance>) || mongoose.model<IAttendance>('Attendance', AttendanceSchema);
