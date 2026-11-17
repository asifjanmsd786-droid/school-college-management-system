import mongoose, { Schema, type Document } from 'mongoose';

export type AlumniStatus = 'Active' | 'Inactive';

export interface IAlumniRecord extends Document {
  alumni_id: string;
  full_name: string;
  graduation_year: number;
  last_class: string;
  contact_email: string;
  contact_phone: string;
  current_occupation: string;
  achievements: string;
  notes: string;
  contact_consent: boolean;
  status: AlumniStatus;
  created_by_user_id: string;
  created_by_name: string;
  updated_by_user_id: string;
  created_at: Date;
  updated_at: Date;
}

const AlumniRecordSchema = new Schema<IAlumniRecord>({
  alumni_id: { type: String, required: true, unique: true, index: true },
  full_name: { type: String, required: true, trim: true, maxlength: 120 },
  graduation_year: { type: Number, required: true, min: 1950, max: 2100, index: true },
  last_class: { type: String, required: true, trim: true, maxlength: 60 },
  contact_email: { type: String, default: '', trim: true, maxlength: 254 },
  contact_phone: { type: String, default: '', trim: true, maxlength: 30 },
  current_occupation: { type: String, default: '', trim: true, maxlength: 120 },
  achievements: { type: String, default: '', maxlength: 2000 },
  notes: { type: String, default: '', maxlength: 2000 },
  contact_consent: { type: Boolean, default: false },
  status: { type: String, enum: ['Active','Inactive'], default: 'Active', index: true },
  created_by_user_id: { type: String, required: true },
  created_by_name: { type: String, required: true },
  updated_by_user_id: { type: String, default: '' },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

AlumniRecordSchema.index({ full_name: 1, graduation_year: -1 });
export const AlumniRecordModel = mongoose.models.AlumniRecord || mongoose.model<IAlumniRecord>('AlumniRecord', AlumniRecordSchema);
