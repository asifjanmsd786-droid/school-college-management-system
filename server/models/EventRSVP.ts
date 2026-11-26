import mongoose, { Schema, type Document } from 'mongoose';

export type EventRSVPResponse = 'Attending' | 'NotAttending';

export interface IEventRSVP extends Document {
  rsvp_id: string;
  event_id: string;
  event_title: string;
  event_date: string;
  event_location: string;
  student_id: string;
  student_name: string;
  class_name: string;
  section: string;
  response: EventRSVPResponse;
  note: string;
  responded_by_user_id: string;
  responded_by_name: string;
  responded_by_role: 'student' | 'parent';
  created_at: Date;
  updated_at: Date;
}

const EventRSVPSchema = new Schema<IEventRSVP>({
  rsvp_id: { type: String, required: true, unique: true, index: true },
  event_id: { type: String, required: true, index: true },
  event_title: { type: String, required: true },
  event_date: { type: String, required: true },
  event_location: { type: String, default: '' },
  student_id: { type: String, required: true, index: true },
  student_name: { type: String, required: true },
  class_name: { type: String, required: true },
  section: { type: String, required: true },
  response: { type: String, enum: ['Attending','NotAttending'], required: true },
  note: { type: String, default: '', maxlength: 500 },
  responded_by_user_id: { type: String, required: true, index: true },
  responded_by_name: { type: String, required: true },
  responded_by_role: { type: String, enum: ['student','parent'], required: true },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }, autoIndex: false });

EventRSVPSchema.index({ event_id: 1, student_id: 1 }, { unique: true });
EventRSVPSchema.index({ event_id: 1, response: 1 });
export const EventRSVPModel = mongoose.models.EventRSVP || mongoose.model<IEventRSVP>('EventRSVP', EventRSVPSchema);
