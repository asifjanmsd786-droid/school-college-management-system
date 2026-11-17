import mongoose, { Schema, type Document } from 'mongoose';

export type VisitorStatus = 'CheckedIn' | 'CheckedOut';
export interface ISchoolVisitor extends Document {
  visitor_id: string;
  visitor_name: string;
  phone: string;
  purpose: string;
  person_to_visit: string;
  student_id: string;
  student_name: string;
  vehicle_number: string;
  remarks: string;
  status: VisitorStatus;
  check_in_at: Date;
  check_out_at?: Date;
  checked_in_by_user_id: string;
  checked_in_by_name: string;
  checked_out_by_user_id: string;
  checked_out_by_name: string;
  created_at: Date;
  updated_at: Date;
}
const SchoolVisitorSchema = new Schema<ISchoolVisitor>({
  visitor_id: { type: String, required: true, unique: true, index: true },
  visitor_name: { type: String, required: true, trim: true, maxlength: 120 },
  phone: { type: String, required: true, trim: true, maxlength: 30 },
  purpose: { type: String, required: true, trim: true, maxlength: 500 },
  person_to_visit: { type: String, required: true, trim: true, maxlength: 120 },
  student_id: { type: String, default: '', maxlength: 100 },
  student_name: { type: String, default: '', maxlength: 120 },
  vehicle_number: { type: String, default: '', maxlength: 30 },
  remarks: { type: String, default: '', maxlength: 500 },
  status: { type: String, enum: ['CheckedIn', 'CheckedOut'], default: 'CheckedIn', index: true },
  check_in_at: { type: Date, required: true, default: Date.now },
  check_out_at: { type: Date },
  checked_in_by_user_id: { type: String, required: true },
  checked_in_by_name: { type: String, required: true },
  checked_out_by_user_id: { type: String, default: '' },
  checked_out_by_name: { type: String, default: '' },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });
SchoolVisitorSchema.index({ status: 1, check_in_at: -1 });
SchoolVisitorSchema.index({ phone: 1, check_in_at: -1 });
export const SchoolVisitorModel = mongoose.models.SchoolVisitor || mongoose.model<ISchoolVisitor>('SchoolVisitor', SchoolVisitorSchema);
