import mongoose, { Schema, Document } from 'mongoose';

export type FeeRefundDisbursementStatus = 'Pending' | 'Completed' | 'Failed';
export type FeeRefundDisbursementMethod = 'Cash' | 'Bank Transfer' | 'Bank Deposit' | 'Easypaisa / JazzCash';

export interface IFeeRefund extends Document {
  refund_reference: string;
  idempotency_key: string;
  payment_id: string;
  payment_reference: string;
  original_receipt_no: string;
  fee_id: string;
  student_id: string;
  refund_amount: number;
  currency: string;
  reason: string;
  requested_by_id: string;
  requested_by_name: string;
  requested_by_role: string;
  disbursement_status: FeeRefundDisbursementStatus;
  disbursement_method?: FeeRefundDisbursementMethod;
  disbursement_reference?: string;
  disbursed_at?: Date;
  disbursement_note?: string;
  created_at: Date;
  updated_at: Date;
}

const FeeRefundSchema = new Schema<IFeeRefund>(
  {
    refund_reference: {
      type: String,
      required: true,
      trim: true,
      immutable: true,
    },
    idempotency_key: {
      type: String,
      required: true,
      trim: true,
      immutable: true,
    },
    payment_id: {
      type: String,
      required: true,
      trim: true,
      immutable: true,
    },
    payment_reference: {
      type: String,
      required: true,
      trim: true,
      immutable: true,
    },
    original_receipt_no: {
      type: String,
      default: '',
      trim: true,
      immutable: true,
    },
    fee_id: {
      type: String,
      required: true,
      trim: true,
      immutable: true,
    },
    student_id: {
      type: String,
      required: true,
      trim: true,
      immutable: true,
    },
    refund_amount: {
      type: Number,
      required: true,
      min: [0.01, 'Refund amount must be greater than zero'],
      validate: {
        validator: (value: number) => Number.isFinite(value) && Math.round(value * 100) === value * 100,
        message: 'Refund amount must be a finite amount with at most two decimal places',
      },
      immutable: true,
    },
    currency: {
      type: String,
      required: true,
      default: 'PKR',
      enum: ['PKR'],
      immutable: true,
    },
    reason: {
      type: String,
      required: true,
      trim: true,
      minlength: [3, 'Refund reason must contain at least 3 characters'],
      maxlength: [1000, 'Refund reason must be 1000 characters or fewer'],
      immutable: true,
    },
    requested_by_id: {
      type: String,
      required: true,
      trim: true,
      immutable: true,
    },
    requested_by_name: {
      type: String,
      required: true,
      trim: true,
      immutable: true,
    },
    requested_by_role: {
      type: String,
      required: true,
      enum: ['super_admin', 'admin'],
      immutable: true,
    },
    disbursement_status: {
      type: String,
      required: true,
      enum: ['Pending', 'Completed', 'Failed'],
      default: 'Pending',
    },
    disbursement_method: {
      type: String,
      enum: ['Cash', 'Bank Transfer', 'Bank Deposit', 'Easypaisa / JazzCash'],
    },
    disbursement_reference: {
      type: String,
      trim: true,
      maxlength: [160, 'Disbursement reference must be 160 characters or fewer'],
    },
    disbursed_at: {
      type: Date,
    },
    disbursement_note: {
      type: String,
      trim: true,
      maxlength: [1000, 'Disbursement note must be 1000 characters or fewer'],
    },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  }
);

FeeRefundSchema.pre('validate', function () {
  if (this.disbursement_status === 'Completed') {
    if (!this.disbursement_method) {
      this.invalidate('disbursement_method', 'A completed disbursement requires a method');
    }
    if (!this.disbursement_reference?.trim()) {
      this.invalidate('disbursement_reference', 'A completed disbursement requires an external reference');
    }
    if (!this.disbursed_at) {
      this.invalidate('disbursed_at', 'A completed disbursement requires a completion timestamp');
    }
  }
});

FeeRefundSchema.index(
  { refund_reference: 1 },
  { unique: true, name: 'fee_refund_reference_unique' }
);
FeeRefundSchema.index(
  { payment_id: 1, idempotency_key: 1 },
  { unique: true, name: 'fee_refund_payment_idempotency_unique' }
);
FeeRefundSchema.index(
  { payment_id: 1, created_at: -1 },
  { name: 'fee_refund_payment_history' }
);
FeeRefundSchema.index(
  { fee_id: 1, student_id: 1, created_at: -1 },
  { name: 'fee_refund_voucher_history' }
);

export const FeeRefundModel =
  mongoose.models.FeeRefund || mongoose.model<IFeeRefund>('FeeRefund', FeeRefundSchema);
