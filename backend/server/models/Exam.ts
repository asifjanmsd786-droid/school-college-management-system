import mongoose, { Schema, Document } from 'mongoose';

export interface IExam extends Document {
  title: string;
  term: string;
  academic_year: string;
  start_date: string;
  end_date: string;
  classes: string[];
  status: 'Scheduled' | 'Ongoing' | 'Completed';
  created_at: Date;
  updated_at: Date;
}

const ExamSchema = new Schema<IExam>(
  {
    title: {
      type: String,
      required: true,
      trim: true,
    },
    term: {
      type: String,
      required: true,
      trim: true,
    },
    academic_year: {
      type: String,
      default: '2026',
    },
    start_date: {
      type: String,
      required: true,
    },
    end_date: {
      type: String,
      required: true,
    },
    classes: {
      type: [String],
      default: [],
    },
    status: {
      type: String,
      enum: ['Scheduled', 'Ongoing', 'Completed'],
      default: 'Scheduled',
    },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  }
);

export const ExamModel = (mongoose.models.Exam as mongoose.Model<IExam>) || mongoose.model<IExam>('Exam', ExamSchema);
