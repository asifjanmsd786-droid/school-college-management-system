import mongoose, { Schema, Document } from 'mongoose';

export interface IEnrollment extends Document {
  student_id: string;
  student_name: string;
  class_name: string;
  section: string;
  academic_year: string;
  roll_no: string;
  enrollment_date: string;
  status: 'Active' | 'Transferred' | 'Completed' | 'Dropped';
  created_at: Date;
  updated_at: Date;
}

const EnrollmentSchema = new Schema<IEnrollment>(
  {
    student_id: {
      type: String,
      required: true,
      index: true,
    },
    student_name: {
      type: String,
      default: '',
    },
    class_name: {
      type: String,
      required: true,
      index: true,
    },
    section: {
      type: String,
      default: 'A',
    },
    academic_year: {
      type: String,
      default: '2026-2027',
      index: true,
    },
    roll_no: {
      type: String,
      default: '',
    },
    enrollment_date: {
      type: String,
      default: () => new Date().toISOString().split('T')[0],
    },
    status: {
      type: String,
      enum: ['Active', 'Transferred', 'Completed', 'Dropped'],
      default: 'Active',
    },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  }
);

EnrollmentSchema.index({ student_id: 1, academic_year: 1 }, { unique: true });

export const EnrollmentModel = (mongoose.models.Enrollment as mongoose.Model<IEnrollment>) || mongoose.model<IEnrollment>('Enrollment', EnrollmentSchema);
