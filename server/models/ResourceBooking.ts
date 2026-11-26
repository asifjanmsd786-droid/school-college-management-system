import mongoose, { Schema, type Document } from 'mongoose';

export interface IResourceBooking extends Document {
  booking_id: string;
  resource: string;
  resource_key: string;
  purpose: string;
  booking_date: string;
  start_time: string;
  end_time: string;
  minute_slots: string[];
  class_name: string;
  teacher_id?: string;
  teacher_key?: string;
  teacher_name: string;
  status: 'Booked' | 'Cancelled';
  created_by_user_id: string;
  created_by_name: string;
  created_at: Date;
  updated_at: Date;
}

const ResourceBookingSchema = new Schema<IResourceBooking>({
  booking_id: { type: String, required: true },
  resource: { type: String, required: true, trim: true, maxlength: 120 },
  resource_key: { type: String, required: true, trim: true, lowercase: true },
  purpose: { type: String, required: true, trim: true, maxlength: 120 },
  booking_date: { type: String, required: true },
  start_time: { type: String, required: true },
  end_time: { type: String, required: true },
  minute_slots: { type: [String], required: true },
  class_name: { type: String, default: '', trim: true, maxlength: 120 },
  teacher_id: { type: String, default: undefined },
  teacher_key: { type: String, default: undefined, lowercase: true },
  teacher_name: { type: String, default: '' },
  status: { type: String, enum: ['Booked', 'Cancelled'], default: 'Booked' },
  created_by_user_id: { type: String, required: true },
  created_by_name: { type: String, required: true },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }, autoIndex: false });

ResourceBookingSchema.index({ booking_id: 1 }, { unique: true, name: 'uniq_resource_booking_id' });
ResourceBookingSchema.index(
  { resource_key: 1, booking_date: 1, minute_slots: 1 },
  { unique: true, partialFilterExpression: { status: 'Booked' }, name: 'uniq_resource_booking_slot' },
);
ResourceBookingSchema.index(
  { teacher_key: 1, booking_date: 1, minute_slots: 1 },
  { unique: true, partialFilterExpression: { status: 'Booked', teacher_key: { $exists: true } }, name: 'uniq_teacher_booking_slot' },
);
ResourceBookingSchema.index({ booking_date: 1, start_time: 1 }, { name: 'resource_booking_date_start' });

export const ResourceBookingModel = mongoose.models.ResourceBooking || mongoose.model<IResourceBooking>('ResourceBooking', ResourceBookingSchema);
