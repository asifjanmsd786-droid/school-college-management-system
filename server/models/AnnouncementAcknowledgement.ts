import mongoose, { Schema, type Document } from 'mongoose';

export interface IAnnouncementAcknowledgement extends Document {
  announcement_id: string;
  user_id: string;
  acknowledged_at: Date;
  created_at: Date;
  updated_at: Date;
}

const AnnouncementAcknowledgementSchema = new Schema<IAnnouncementAcknowledgement>(
  {
    announcement_id: { type: String, required: true, trim: true, index: true },
    user_id: { type: String, required: true, trim: true, index: true },
    acknowledged_at: { type: Date, default: Date.now },
  },
  { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }, autoIndex: false }
);
AnnouncementAcknowledgementSchema.index({ announcement_id: 1, user_id: 1 }, { unique: true });

export const AnnouncementAcknowledgementModel =
  mongoose.models.AnnouncementAcknowledgement ||
  mongoose.model<IAnnouncementAcknowledgement>('AnnouncementAcknowledgement', AnnouncementAcknowledgementSchema);
