import mongoose, { Schema, Document } from 'mongoose';

export interface ISubject extends Document {
  class_name: string;
  name: string;
  code: string;
  teacher_name: string;
  weekly_periods: number;
  created_at: Date;
  updated_at: Date;
}

const SubjectSchema = new Schema<ISubject>(
  {
    class_name: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
    },
    code: {
      type: String,
      trim: true,
      default: '',
    },
    teacher_name: {
      type: String,
      default: '',
      trim: true,
    },
    weekly_periods: {
      type: Number,
      default: 5,
    },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  }
);

SubjectSchema.index({ class_name: 1, name: 1 }, { unique: true });

export const SubjectModel = (mongoose.models.Subject as mongoose.Model<ISubject>) || mongoose.model<ISubject>('Subject', SubjectSchema);
