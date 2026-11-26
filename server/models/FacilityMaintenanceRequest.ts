import mongoose, { Schema, type Document } from 'mongoose';

export type FacilityMaintenanceStatus = 'Open' | 'InProgress' | 'Completed' | 'Cancelled';
export type FacilityMaintenancePriority = 'Low' | 'Medium' | 'High' | 'Urgent';

export interface IFacilityMaintenanceRequest extends Document {
  request_id: string;
  title: string;
  category: string;
  location: string;
  description: string;
  priority: FacilityMaintenancePriority;
  status: FacilityMaintenanceStatus;
  reported_by: string;
  assigned_to: string;
  resolution_note: string;
  completed_at?: Date;
  created_at: Date;
  updated_at: Date;
}

const FacilityMaintenanceRequestSchema = new Schema<IFacilityMaintenanceRequest>({
  request_id: { type: String, required: true, unique: true, index: true },
  title: { type: String, required: true, trim: true, maxlength: 140 },
  category: { type: String, required: true, trim: true, maxlength: 60 },
  location: { type: String, required: true, trim: true, maxlength: 120 },
  description: { type: String, required: true, trim: true, maxlength: 1500 },
  priority: { type: String, enum: ['Low','Medium','High','Urgent'], default: 'Medium', index: true },
  status: { type: String, enum: ['Open','InProgress','Completed','Cancelled'], default: 'Open', index: true },
  reported_by: { type: String, required: true, maxlength: 120 },
  assigned_to: { type: String, default: '', maxlength: 120 },
  resolution_note: { type: String, default: '', maxlength: 1000 },
  completed_at: { type: Date },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }, autoIndex: false });

FacilityMaintenanceRequestSchema.index({ status: 1, priority: 1, created_at: -1 });
FacilityMaintenanceRequestSchema.index({ location: 1, created_at: -1 });

export const FacilityMaintenanceRequestModel = mongoose.models.FacilityMaintenanceRequest || mongoose.model<IFacilityMaintenanceRequest>('FacilityMaintenanceRequest', FacilityMaintenanceRequestSchema);
