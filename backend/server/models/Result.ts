import mongoose, { Schema, Document } from 'mongoose';

export interface IResultSubject {
  subject_name: string;
  total_marks: number;
  obtained_marks: number;
  grade: string;
}

export interface IResult extends Document {
  exam_id: string;
  exam_title: string;
  student_id: string;
  student_name: string;
  class_name: string;
  section: string;
  subjects: IResultSubject[];
  total_marks: number;
  obtained_marks: number;
  percentage: number;
  overall_grade: string;
  remarks?: string;
  published: boolean;
  created_at: Date;
  updated_at: Date;
}

const ResultSchema = new Schema<IResult>(
  {
    exam_id: {
      type: String,
      required: true,
      index: true,
    },
    exam_title: {
      type: String,
      required: true,
      trim: true,
    },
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
      default: 'A',
    },
    subjects: [
      {
        subject_name: { type: String, required: true },
        total_marks: { type: Number, required: true },
        obtained_marks: { type: Number, required: true },
        grade: { type: String, default: 'A' },
      },
    ],
    total_marks: {
      type: Number,
      required: true,
    },
    obtained_marks: {
      type: Number,
      required: true,
    },
    percentage: {
      type: Number,
      required: true,
    },
    overall_grade: {
      type: String,
      required: true,
    },
    remarks: {
      type: String,
      default: '',
    },
    published: {
      type: Boolean,
      default: true,
      index: true,
    },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  }
);

ResultSchema.index({ exam_id: 1, student_id: 1 }, { unique: true });

export const ResultModel = (mongoose.models.Result as mongoose.Model<IResult>) || mongoose.model<IResult>('Result', ResultSchema);
