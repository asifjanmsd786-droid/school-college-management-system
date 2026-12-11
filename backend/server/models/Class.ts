import mongoose, { Schema, Document } from 'mongoose';

export interface IClass extends Document {
  name: string;
  grade_level: string;
  stream: string;
  monthly_tuition_fee: number;
  capacity: number;
  class_teacher: string;
  created_at: Date;
  updated_at: Date;
}

const ClassSchema = new Schema<IClass>(
  {
    name: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      index: true,
    },
    grade_level: {
      type: String,
      default: '',
    },
    stream: {
      type: String,
      default: 'General',
    },
    monthly_tuition_fee: {
      type: Number,
      default: 0,
    },
    capacity: {
      type: Number,
      default: 40,
    },
    class_teacher: {
      type: String,
      default: '',
    },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  }
);

export const ClassModel = (mongoose.models.Class as mongoose.Model<IClass>) || mongoose.model<IClass>('Class', ClassSchema);
