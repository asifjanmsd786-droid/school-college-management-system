import mongoose, { Schema, Document } from 'mongoose';

export interface ITimetable extends Document {
  class_name: string;
  section: string;
  subject: string;
  teacher_name: string;
  day: 'Monday' | 'Tuesday' | 'Wednesday' | 'Thursday' | 'Friday' | 'Saturday';
  start_time: string;
  end_time: string;
  room: string;
  created_at: Date;
  updated_at: Date;
}

const TimetableSchema = new Schema<ITimetable>(
  {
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
    subject: {
      type: String,
      required: true,
      trim: true,
    },
    teacher_name: {
      type: String,
      required: true,
      trim: true,
    },
    day: {
      type: String,
      enum: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
      required: true,
      index: true,
    },
    start_time: {
      type: String,
      required: true,
    },
    end_time: {
      type: String,
      required: true,
    },
    room: {
      type: String,
      default: '',
    },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  }
);

TimetableSchema.index({ class_name: 1, section: 1, day: 1, start_time: 1 });

export const TimetableModel = (mongoose.models.Timetable as mongoose.Model<ITimetable>) || mongoose.model<ITimetable>('Timetable', TimetableSchema);
