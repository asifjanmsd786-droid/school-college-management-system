import mongoose, { Schema, Document } from 'mongoose';

export interface IParent extends Document {
  id: string;
  user_id?: string;
  name: string;
  father_name?: string;
  phone: string;
  email: string;
  address?: string;
  occupation?: string;
  linked_students: string[]; // stable Student application IDs (std_...), never Mongo _id
  status: 'active' | 'inactive';
  created_at: Date;
  updated_at: Date;
}

const ParentSchema = new Schema<IParent>(
  {
    id: {
      type: String,
      required: true,
      default: () => `usr_parent_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      unique: true,
      sparse: true,
      index: true,
      trim: true,
    },
    user_id: {
      type: String,
      required: false,
      index: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    father_name: {
      type: String,
      trim: true,
      default: '',
    },
    phone: {
      type: String,
      trim: true,
      default: '',
    },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    address: {
      type: String,
      trim: true,
      default: '',
    },
    occupation: {
      type: String,
      trim: true,
      default: '',
    },
    linked_students: {
      type: [String],
      default: [],
      index: true,
    },
    status: {
      type: String,
      enum: ['active', 'inactive'],
      default: 'active',
      index: true,
    },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  }
);


export const ParentModel = (mongoose.models.Parent as mongoose.Model<IParent>) || mongoose.model<IParent>('Parent', ParentSchema);
