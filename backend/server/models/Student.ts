import mongoose, { Schema, Document } from 'mongoose';

export interface IStudent extends Document {
  id: string;
  admission_no: string;
  roll_no: string;
  full_name: string;
  father_name: string;
  dob: string;
  gender: 'Male' | 'Female' | 'Other';
  class_name: string;
  section: string;
  contact_no: string;
  address: string;
  emergency_contact: string;
  previous_school?: string;
  previous_class?: string;
  previous_academic_session?: string;
  previous_examination_result?: string;
  city_district?: string;
  parent_ids?: string[];
  admission_id?: string;
  profile_image?: string;
  admission_date: string;
  academic_status: 'Active' | 'Inactive' | 'Graduated' | 'Suspended';
  parent_user_id?: string;
  user_id?: string;
  created_at: Date;
  updated_at: Date;
}

const StudentSchema = new Schema<IStudent>(
  {
    id: {
      type: String,
      required: true,
      default: () => `std_mongo_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      unique: true,
      sparse: true,
      index: true,
      trim: true,
    },
    admission_no: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      index: true,
    },
    roll_no: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    full_name: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    father_name: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    dob: {
      type: String,
      required: true,
    },
    gender: {
      type: String,
      enum: ['Male', 'Female', 'Other'],
      required: true,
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
      default: 'A',
    },
    contact_no: {
      type: String,
      trim: true,
      default: '',
    },
    address: {
      type: String,
      trim: true,
      default: '',
    },
    emergency_contact: { type: String, trim: true, default: '' },
    previous_school: { type: String, trim: true, default: '' },
    previous_class: { type: String, trim: true, default: '' },
    previous_academic_session: { type: String, trim: true, default: '' },
    previous_examination_result: { type: String, trim: true, default: '' },
    city_district: { type: String, trim: true, default: '' },
    parent_ids: { type: [String], default: [], index: true },
    admission_id: { type: String, default: '', index: true },
    profile_image: {
      type: String,
      default: '',
    },
    admission_date: {
      type: String,
      default: () => new Date().toISOString().split('T')[0],
    },
    academic_status: {
      type: String,
      enum: ['Active', 'Inactive', 'Graduated', 'Suspended'],
      default: 'Active',
      index: true,
    },
    parent_user_id: {
      type: String,
      default: '',
      index: true,
    },
    user_id: {
      type: String,
      default: '',
      index: true,
    },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  }
);

StudentSchema.index({ class_name: 1, section: 1 });
StudentSchema.index({ full_name: 1, father_name: 1 });

export const StudentModel = (mongoose.models.Student as mongoose.Model<IStudent>) || mongoose.model<IStudent>('Student', StudentSchema);
