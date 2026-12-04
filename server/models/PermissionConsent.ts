import mongoose, { Schema, type Document } from 'mongoose';

export type PermissionConsentStatus = 'Pending' | 'Granted' | 'Declined' | 'Cancelled';
export type PermissionConsentType = 'Trip' | 'Activity' | 'Media' | 'Medical' | 'Other';

export interface IPermissionConsent extends Document {
  consent_id: string;
  student_id: string;
  student_name: string;
  class_name: string;
  section: string;
  consent_type: PermissionConsentType;
  title: string;
  description: string;
  event_date: string;
  due_date: string;
  status: PermissionConsentStatus;
  parent_user_id: string;
  parent_name: string;
  parent_response_note: string;
  responded_at?: Date;
  created_by_user_id: string;
  created_by_name: string;
  created_at: Date;
  updated_at: Date;
}

const PermissionConsentSchema = new Schema<IPermissionConsent>({
  consent_id: { type: String, required: true, unique: true, index: true },
  student_id: { type: String, required: true, index: true },
  student_name: { type: String, required: true },
  class_name: { type: String, required: true },
  section: { type: String, required: true },
  consent_type: { type: String, enum: ['Trip','Activity','Media','Medical','Other'], required: true },
  title: { type: String, required: true, maxlength: 160 },
  description: { type: String, default: '', maxlength: 1200 },
  event_date: { type: String, required: true },
  due_date: { type: String, required: true },
  status: { type: String, enum: ['Pending','Granted','Declined','Cancelled'], default: 'Pending', index: true },
  parent_user_id: { type: String, default: '', index: true },
  parent_name: { type: String, default: '' },
  parent_response_note: { type: String, default: '', maxlength: 600 },
  responded_at: { type: Date },
  created_by_user_id: { type: String, required: true },
  created_by_name: { type: String, required: true },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }, autoIndex: false });

PermissionConsentSchema.index({ student_id:  1, status: 1, due_date: 1 });
PermissionConsentSchema.index({ parent_user_id: 1, created_at: -1 });
PermissionConsentSchema.index(
  { student_id: 1, title: 1, event_date: 1 },
  { unique: true, partialFilterExpression: { status: { $in: ['Pending', 'Granted'] } }, name: 'student_id_1_title_1_event_date_1_active_unique' }
);
export const PermissionConsentModel = mongoose.models.PermissionConsent || mongoose.model<IPermissionConsent>('PermissionConsent', PermissionConsentSchema);
