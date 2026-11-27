import mongoose, { Schema, type Document } from 'mongoose';

export type StaffTrainingStatus = 'Planned' | 'In Progress' | 'Completed' | 'Cancelled';
export interface IStaffTraining extends Document {
  training_id: string; teacher_id: string; teacher_name: string; title: string; provider: string;
  training_type: string; start_date: string; end_date: string; hours: number; status: StaffTrainingStatus;
  notes: string; created_by_user_id: string; created_by_name: string; created_at: Date; updated_at: Date;
}
const StaffTrainingSchema = new Schema<IStaffTraining>({
  training_id: { type: String, required: true, unique: true, index: true },
  teacher_id: { type: String, required: true, index: true },
  teacher_name: { type: String, required: true },
  title: { type: String, required: true, trim: true, maxlength: 160 },
  provider: { type: String, default: '', trim: true, maxlength: 120 },
  training_type: { type: String, default: 'Professional Development', trim: true, maxlength: 80 },
  start_date: { type: String, required: true },
  end_date: { type: String, required: true },
  hours: { type: Number, required: true, min: 0.5, max: 1000 },
  status: { type: String, enum: ['Planned', 'In Progress', 'Completed', 'Cancelled'], default: 'Planned', index: true },
  notes: { type: String, default: '', maxlength: 2000 },
  created_by_user_id: { type: String, required: true },
  created_by_name: { type: String, required: true },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }, autoIndex: false });
StaffTrainingSchema.index({ teacher_id: 1, start_date: -1 });
export const StaffTrainingModel = mongoose.models.StaffTraining || mongoose.model<IStaffTraining>('StaffTraining', StaffTrainingSchema);
