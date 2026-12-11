import mongoose, { Schema, Document } from 'mongoose';

export interface IAdmissionHistory extends Document {
  admission_id: string;
  from_status?: string;
  to_status: string;
  remarks?: string;
  changed_by_id?: string;
  changed_by_name?: string;
  changed_by_role?: string;
  created_at: Date;
}

const AdmissionHistorySchema = new Schema<IAdmissionHistory>(
  {
    admission_id: { type: String, required: true, index: true },
    from_status: { type: String, default: '' },
    to_status: { type: String, required: true },
    remarks: { type: String, default: '' },
    changed_by_id: { type: String, default: '' },
    changed_by_name: { type: String, default: '' },
    changed_by_role: { type: String, default: '' },
  },
  { timestamps: { createdAt: 'created_at', updatedAt: false } }
);

export const AdmissionHistoryModel =
  (mongoose.models.AdmissionHistory as mongoose.Model<IAdmissionHistory>) ||
  mongoose.model<IAdmissionHistory>('AdmissionHistory', AdmissionHistorySchema);
