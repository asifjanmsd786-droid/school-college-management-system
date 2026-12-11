import mongoose, { Schema, Document } from 'mongoose';

export interface ITeacher extends Document {
  user_id?: string;
  name: string;
  profile_photo?: string;
  qualification: string;
  subject: string;
  classes: string[];
  contact_no: string;
  email: string;
  joining_date: string;
  experience: string;
  status: 'Active' | 'On Leave' | 'Resigned';
  bio: string;
  created_at: Date;
  updated_at: Date;
}

const TeacherSchema = new Schema<ITeacher>(
  {
    user_id: {
      type: String,
      default: '',
      index: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    profile_photo: {
      type: String,
      default: '',
    },
    qualification: {
      type: String,
      trim: true,
      default: '',
    },
    subject: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    classes: {
      type: [String],
      default: [],
    },
    contact_no: {
      type: String,
      trim: true,
      default: '',
    },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    joining_date: {
      type: String,
      default: () => new Date().toISOString().split('T')[0],
    },
    experience: {
      type: String,
      default: '',
    },
    status: {
      type: String,
      enum: ['Active', 'On Leave', 'Resigned'],
      default: 'Active',
      index: true,
    },
    bio: {
      type: String,
      default: '',
    },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  }
);

export const TeacherModel = (mongoose.models.Teacher as mongoose.Model<ITeacher>) || mongoose.model<ITeacher>('Teacher', TeacherSchema);
