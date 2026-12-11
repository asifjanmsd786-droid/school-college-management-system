import mongoose, { Schema, type Document } from 'mongoose';

export interface IFeeRefund extends Document {
  refund_id: string;
  idempotency_key: string;
  payment_id: string;
  payment_reference: string;
  fee_id: string;
  student_id: string;
  amount: number;
  reason: string;
  refunded_by_id: string;
  refunded_by_name: string;
  created_at: Date;
  updated_at: Date;
}

const FeeRefundSchema = new Schema<IFeeRefund>(
  {
    refund_id: { type: String, required: true, trim: true, unique: true },
    idempotency_key: { type: String, required: true, trim: true, unique: true },
    payment_id: { type: String, required: true, index: true },
    payment_reference: { type: String, required: true, index: true },
    fee_id: { type: String, required: true, index: true },
    student_id: { type: String, required: true, index: true },
    amount: { type: Number, required: true, min: [1, 'Refund amount must be greater than zero'] },
    reason: { type: String, required: true, trim: true, maxlength: 500 },
    refunded_by_id: { type: String, required: true, index: true },
    refunded_by_name: { type: String, required: true, trim: true },
  },
  { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } },
);

FeeRefundSchema.index({ payment_id: 1, created_at: -1 });

export const FeeRefundModel =
  mongoose.models.FeeRefund || mongoose.model<IFeeRefund>('FeeRefund', FeeRefundSchema);
