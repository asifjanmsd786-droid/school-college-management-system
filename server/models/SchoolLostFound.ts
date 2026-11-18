import mongoose, { Schema, type Document } from 'mongoose';

export type LostFoundStatus = 'Found' | 'Claimed' | 'Disposed';
export interface ISchoolLostFoundItem extends Document {
  item_id: string; item_name: string; description: string; category: string; location_found: string;
  date_found: string; status: LostFoundStatus; claimed_by: string; claim_contact: string;
  notes: string; recorded_by_user_id: string; recorded_by_name: string; created_at: Date; updated_at: Date;
}
const SchoolLostFoundSchema = new Schema<ISchoolLostFoundItem>({
  item_id: { type: String, required: true, unique: true, index: true },
  item_name: { type: String, required: true, trim: true, maxlength: 120 },
  description: { type: String, default: '', trim: true, maxlength: 1000 },
  category: { type: String, default: 'Other', trim: true, maxlength: 50 },
  location_found: { type: String, required: true, trim: true, maxlength: 120 },
  date_found: { type: String, required: true, match: /^\\d{4}-\\d{2}-\\d{2}$/ },
  status: { type: String, enum: ['Found', 'Claimed', 'Disposed'], default: 'Found', index: true },
  claimed_by: { type: String, default: '', trim: true, maxlength: 120 },
  claim_contact: { type: String, default: '', trim: true, maxlength: 80 },
  notes: { type: String, default: '', trim: true, maxlength: 1000 },
  recorded_by_user_id: { type: String, required: true }, recorded_by_name: { type: String, required: true },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });
SchoolLostFoundSchema.index({ status: 1, date_found: -1 });
export const SchoolLostFoundModel = mongoose.models.SchoolLostFound || mongoose.model<ISchoolLostFoundItem>('SchoolLostFound', SchoolLostFoundSchema);
