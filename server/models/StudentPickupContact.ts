import mongoose, { Schema, type Document } from 'mongoose';

export type PickupContactStatus = 'Pending' | 'Approved' | 'Rejected' | 'Revoked';

export interface IStudentPickupContact extends Document {
  contact_id: string;
  student_id: string;
  student_name: string;
  class_name: string;
  section: string;
  contact_name: string;
  relationship: string;
  phone: string;
  note: string;
  status: PickupContactStatus;
  created_by_user_id: string;
  created_by_name: string;
  reviewed_by_user_id: string;
  reviewed_by_name: string;
  review_note: string;
  reviewed_at?: Date;
  revoked_at?: Date;
  created_at: Date;
  updated_at: Date;
}

const StudentPickupContactSchema = new Schema<IStudentPickupContact>({
  contact_id: { type: String, required: true, unique: true, index: true },
  student_id: { type: String, required: true, index: true },
  student_name: { type: String, required: true },
  class_name: { type: String, required: true },
  section: { type: String, required: true },
  contact_name: { type: String, required: true, maxlength: 120 },
  relationship: { type: String, required: true, maxlength: 60 },
  phone: { type: String, required: true, maxlength: 16 },
  note: { type: String, default: '', maxlength: 300 },
  status: { type: String, enum: ['Pending','Approved','Rejected','Revoked'], default: 'Pending', index: true },
  created_by_user_id: { type: String, required: true, index: true },
  created_by_name: { type: String, required: true },
  reviewed_by_user_id: { type: String, default: '' },
  reviewed_by_name: { type: String, default: '' },
  review_note: { type: String, default: '', maxlength: 500 },
  reviewed_at: { type: Date },
  revoked_at: { type: Date },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }, autoIndex: false });

StudentPickupContactSchema.index(
  { student_id: 1, phone: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: ['Pending', 'Approved'] } },
    name: 'uniq_active_student_pickup_phone',
  },
);
StudentPickupContactSchema.index({ student_id: 1, phone: 1, status: 1 });
StudentPickupContactSchema.index({ created_by_user_id: 1, created_at: -1 });
export const StudentPickupContactModel = mongoose.models.StudentPickupContact || mongoose.model<IStudentPickupContact>('StudentPickupContact', StudentPickupContactSchema);
