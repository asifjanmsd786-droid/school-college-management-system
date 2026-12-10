import mongoose, { Schema, type Document } from 'mongoose';

export interface IStoredDocument extends Document {
  filename: string;
  original_name: string;
  mime_type: string;
  size_bytes: number;
  visibility: 'public' | 'private';
  category: 'school_media' | 'student_document' | 'admission_document' | 'payment_slip';
  uploaded_by_user_id: string;
  uploaded_by_role: string;
  student_id?: string;
  application_no?: string;
  storage_backend: 'local_fs' | 'mongodb';
  relative_path?: string;
  data?: Buffer;
  created_at: Date;
  updated_at: Date;
}

const StoredDocumentSchema = new Schema<IStoredDocument>(
  {
    filename: {
      type: String,
      required: true,
      unique: true,
      index: true,
      trim: true,
    },
    original_name: {
      type: String,
      required: true,
      trim: true,
    },
    mime_type: {
      type: String,
      required: true,
      trim: true,
    },
    size_bytes: {
      type: Number,
      required: true,
      min: 1,
    },
    visibility: {
      type: String,
      enum: ['public', 'private'],
      required: true,
      default: 'private',
      index: true,
    },
    category: {
      type: String,
      enum: ['school_media', 'student_document', 'admission_document', 'payment_slip'],
      default: 'student_document',
      index: true,
    },
    uploaded_by_user_id: {
      type: String,
      required: true,
      index: true,
    },
    uploaded_by_role: {
      type: String,
      required: true,
    },
    student_id: {
      type: String,
      default: '',
      index: true,
    },
    application_no: {
      type: String,
      default: '',
      index: true,
    },
    storage_backend: {
      type: String,
      enum: ['local_fs', 'mongodb'],
      default: 'local_fs',
    },
    relative_path: {
      type: String,
      required: false,
      default: '',
    },
    data: {
      type: Buffer,
      required: false,
      select: false,
    },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  }
);

export const StoredDocumentModel =
  mongoose.models.StoredDocument || mongoose.model<IStoredDocument>('StoredDocument', StoredDocumentSchema);
