import mongoose, { Schema, Document } from 'mongoose';

export interface ISection extends Document {
  name: string;
  class_name: string;
  capacity: number;
  room: string;
  teacher_name: string;
  created_at: Date;
  updated_at: Date;
}

const SectionSchema = new Schema<ISection>(
  {
    name: {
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
    capacity: {
      type: Number,
      default: 40,
    },
    room: {
      type: String,
      default: '',
    },
    teacher_name: {
      type: String,
      default: '',
    },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  }
);

SectionSchema.index({ class_name: 1, name: 1 }, { unique: true });

export const SectionModel = (mongoose.models.Section as mongoose.Model<ISection>) || mongoose.model<ISection>('Section', SectionSchema);
