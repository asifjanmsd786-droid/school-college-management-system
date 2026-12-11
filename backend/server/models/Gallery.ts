import mongoose, { Schema, Document } from 'mongoose';

export interface IGalleryItem extends Document {
  title: string;
  caption: string;
  category: 'Campus' | 'Academics' | 'Sports' | 'Events' | 'Laboratories';
  image_url: string;
  date: string;
  created_at: Date;
  updated_at: Date;
}

const GallerySchema = new Schema<IGalleryItem>(
  {
    title: {
      type: String,
      required: true,
      trim: true,
    },
    caption: {
      type: String,
      default: '',
    },
    category: {
      type: String,
      enum: ['Campus', 'Academics', 'Sports', 'Events', 'Laboratories'],
      default: 'Campus',
      index: true,
    },
    image_url: {
      type: String,
      required: true,
      trim: true,
    },
    date: {
      type: String,
      default: () => new Date().toISOString().split('T')[0],
    },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  }
);

export const GalleryModel = (mongoose.models.Gallery as mongoose.Model<IGalleryItem>) || mongoose.model<IGalleryItem>('Gallery', GallerySchema);
