import mongoose, { Schema, Document } from 'mongoose';

export interface IFeePaymentHistory {
  receipt_no: string;
  date: string;
  amount: number;
  method: 'Cash' | 'Bank Deposit' | 'Easypaisa / JazzCash' | 'Online Slip';
  notes?: string;
}

export interface IFee extends Document {
  student_id: string;
  student_name: string;
  class_name: string;
  fee_month: string;
  year: number;
  tuition_fee: number;
  admission_fee: number;
  other_charges: number;
  total_amount: number;
  paid_amount: number;
  pending_amount: number;
  due_date: string;
  status: 'Paid' | 'Unpaid' | 'Partial' | 'Overdue';
  payment_history: IFeePaymentHistory[];
  created_at: Date;
  updated_at: Date;
}

const FeeSchema = new Schema<IFee>(
  {
    student_id: {
      type: String,
      required: true,
      index: true,
    },
    student_name: {
      type: String,
      required: true,
      trim: true,
    },
    class_name: {
      type: String,
      required: true,
      trim: true,
    },
    fee_month: {
      type: String,
      required: true,
    },
    year: {
      type: Number,
      required: true,
    },
    tuition_fee: {
      type: Number,
      default: 0,
    },
    admission_fee: {
      type: Number,
      default: 0,
    },
    other_charges: {
      type: Number,
      default: 0,
    },
    total_amount: {
      type: Number,
      required: true,
    },
    paid_amount: {
      type: Number,
      default: 0,
    },
    pending_amount: {
      type: Number,
      default: 0,
    },
    due_date: {
      type: String,
      required: true,
    },
    status: {
      type: String,
      enum: ['Paid', 'Unpaid', 'Partial', 'Overdue'],
      default: 'Unpaid',
      index: true,
    },
    payment_history: [
      {
        receipt_no: { type: String, required: true },
        date: { type: String, required: true },
        amount: { type: Number, required: true },
        method: { type: String, default: 'Cash' },
        notes: { type: String, default: '' },
      },
    ],
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  }
);

FeeSchema.index({ student_id: 1, fee_month: 1, year: 1 }, { unique: true });

export const FeeModel = (mongoose.models.Fee as mongoose.Model<IFee>) || mongoose.model<IFee>('Fee', FeeSchema);
