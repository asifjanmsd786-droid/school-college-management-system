import mongoose, { Schema, Document } from 'mongoose';

export interface ISchoolEvent extends Document {
  title: string;
  description: string;
  date: string;
  time: string;
  location: string;
  cover_image: string;
  status: 'Upcoming' | 'Ongoing' | 'Completed';
  category?: string;
  created_at: Date;
  updated_at: Date;
}

const SchoolEventSchema = new Schema<ISchoolEvent>(
  {
    title: {
      type: String,
      required: true,
      trim: true,
    },
    description: {
      type: String,
      required: true,
    },
    date: {
      type: String,
      required: true,
      index: true,
    },
    time: {
      type: String,
      default: '',
    },
    location: {
      type: String,
      default: 'Main Campus',
    },
    cover_image: {
      type: String,
      default: '',
    },
    status: {
      type: String,
      enum: ['Upcoming', 'Ongoing', 'Completed'],
      default: 'Upcoming',
      index: true,
    },
    category: {
      type: String,
      default: 'General',
    },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  }
);

export const SchoolEventModel = (mongoose.models.SchoolEvent as mongoose.Model<ISchoolEvent>) || mongoose.model<ISchoolEvent>('SchoolEvent', SchoolEventSchema);
