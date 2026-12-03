import mongoose, { Schema, Document } from 'mongoose';

export interface INotification extends Document {
  user_id?: string;
  role?: string;
  title: string;
  message: string;
  read: boolean;
  link?: string;
  created_at: Date;
  updated_at: Date;
}

const NotificationSchema = new Schema<INotification>(
  {
    user_id: {
      type: String,
      default: '',
      index: true,
    },
    role: {
      type: String,
      default: 'all',
      index: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
    },
    message: {
      type: String,
      required: true,
    },
    read: {
      type: Boolean,
      default: false,
    },
    link: {
      type: String,
      default: '',
    },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  }
);

// MongoDB TTL cleanup: remove every notification 48 hours after it was created.
// TTL deletion is asynchronous (MongoDB's TTL monitor typically runs about once per minute).
NotificationSchema.index(
  { created_at: 1 },
  { expireAfterSeconds: 48 * 60 * 60, name: 'notification_auto_delete_after_48_hours' }
);

export const NotificationModel = mongoose.models.Notification || mongoose.model<INotification>('Notification', NotificationSchema);
