import mongoose, { Schema, Document } from 'mongoose';

export interface ITeacherAssignment extends Document {
  teacher_id: string;
  teacher_name: string;
  class_name: string;
  section: string;
  subject: string;
  academic_session: string;
  created_at: Date;
  updated_at: Date;
}

const TeacherAssignmentSchema = new Schema<ITeacherAssignment>(
  {
    teacher_id: {
      type: String,
      required: true,
      index: true,
    },
    teacher_name: {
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
    },
    subject: {
      type: String,
      required: true,
      trim: true,
    },
    academic_session: {
      type: String,
      default: '2026-2027',
      trim: true,
    },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  }
);

// Prevent duplicate assignment of the same teacher, class, section, subject in the same session
TeacherAssignmentSchema.index(
  { teacher_id: 1, class_name: 1, section: 1, subject: 1, academic_session: 1 },
  { unique: true }
);

export const TeacherAssignmentModel =
  mongoose.models.TeacherAssignment ||
  mongoose.model<ITeacherAssignment>('TeacherAssignment', TeacherAssignmentSchema);
