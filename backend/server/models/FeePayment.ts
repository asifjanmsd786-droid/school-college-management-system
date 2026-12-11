import mongoose, { Schema, Document } from 'mongoose';

export interface IFeePayment extends Document {
  fee_id: string;
  student_id: string;
  receipt_no: string;
  date: string;
  amount: number;
  method: 'Cash' | 'Bank Deposit' | 'Easypaisa / JazzCash' | 'Online Slip';
  notes?: string;
  received_by?: string;
  created_at: Date;
  updated_at: Date;
}

const FeePaymentSchema = new Schema<IFeePayment>(
  {
    fee_id: {
      type: String,
      required: true,
      index: true,
    },
    student_id: {
      type: String,
      required: true,
      index: true,
    },
    receipt_no: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    date: {
      type: String,
      required: true,
    },
    amount: {
      type: Number,
      required: true,
    },
    method: {
      type: String,
      enum: ['Cash', 'Bank Deposit', 'Easypaisa / JazzCash', 'Online Slip'],
      default: 'Cash',
    },
    notes: {
      type: String,
      default: '',
    },
    received_by: {
      type: String,
      default: '',
    },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  }
);

export const FeePaymentModel = (mongoose.models.FeePayment as mongoose.Model<IFeePayment>) || mongoose.model<IFeePayment>('FeePayment', FeePaymentSchema);
