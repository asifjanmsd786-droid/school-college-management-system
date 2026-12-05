import mongoose, { Schema, Document } from 'mongoose';

export type FeeRefundApprovalStatus = 'Pending' | 'Approved' | 'Rejected';
export type FeeRefundDisbursementStatus = 'Not Ready' | 'Pending' | 'Completed' | 'Failed';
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
  approval_status: FeeRefundApprovalStatus;
  reviewed_by_id?: string;
  reviewed_by_name?: string;
  reviewed_by_role?: string;
  reviewed_at?: Date;
  rejection_reason?: string;
  disbursement_status: FeeRefundDisbursementStatus;
  disbursement_method?: FeeRefundDisbursementMethod;
  disbursement_reference?: string;
  disbursed_at?: Date;
  disbursed_by_id?: string;
  disbursed_by_name?: string;
  disbursed_by_role?: string;
  disbursement_note?: string;
  created_at: Date;
  updated_at: Date;
}

const FeeRefundSchema = new Schema<IFeeRefund>(
  {
    refund_reference: { type: String, required: true, trim: true, immutable: true },
    idempotency_key: { type: String, required: true, trim: true, immutable: true },
    payment_id: { type: String, required: true, trim: true, immutable: true },
    payment_reference: { type: String, required: true, trim: true, immutable: true },
    original_receipt_no: { type: String, default: '', trim: true, immutable: true },
    fee_id: { type: String, required: true, trim: true, immutable: true },
    student_id: { type: String, required: true, trim: true, immutable: true },
    refund_amount: {
      type: Number,
      required: true,
      min: [0.01, 'Refund amount must be greater than zero'],
      validate: {
        validator: (value: number) =>
          Number.isFinite(value) && Math.abs(value * 100 - Math.round(value * 100)) < 1e-8,
        message: 'Refund amount must be a finite amount with at most two decimal places',
      },
      immutable: true,
    },
    currency: { type: String, required: true, default: 'PKR', enum: ['PKR'], immutable: true },
    reason: {
      type: String,
      required: true,
      trim: true,
      minlength: [3, 'Refund reason must contain at least 3 characters'],
      maxlength: [1000, 'Refund reason must be 1000 characters or fewer'],
      immutable: true,
    },
    requested_by_id: { type: String, required: true, trim: true, immutable: true },
    requested_by_name: { type: String, required: true, trim: true, immutable: true },
    requested_by_role: {
      type: String,
      required: true,
      enum: ['super_admin', 'admin'],
      immutable: true,
    },
    approval_status: {
      type: String,
      required: true,
      enum: ['Pending', 'Approved', 'Rejected'],
      default: 'Pending',
    },
    reviewed_by_id: { type: String, trim: true },
    reviewed_by_name: { type: String, trim: true },
    reviewed_by_role: { type: String, enum: ['super_admin', 'admin'] },
    reviewed_at: { type: Date },
    rejection_reason: {
      type: String,
      trim: true,
      maxlength: [1000, 'Rejection reason must be 1000 characters or fewer'],
    },
    disbursement_status: {
      type: String,
      required: true,
      enum: ['Not Ready', 'Pending', 'Completed', 'Failed'],
      default: 'Not Ready',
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
    disbursed_at: { type: Date },
    disbursed_by_id: { type: String, trim: true },
    disbursed_by_name: { type: String, trim: true },
    disbursed_by_role: { type: String, enum: ['super_admin', 'admin'] },
    disbursement_note: {
      type: String,
      trim: true,
      maxlength: [1000, 'Disbursement note must be 1000 characters or fewer'],
    },
  },
  { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } }
);

FeeRefundSchema.pre('validate', function () {
  if (this.approval_status === 'Pending' && (this.reviewed_by_id || this.reviewed_by_name || this.reviewed_by_role || this.reviewed_at || this.rejection_reason)) {
    this.invalidate('approval_status', 'A pending refund must not contain reviewer decision metadata');
  }
  if (this.approval_status === 'Approved' || this.approval_status === 'Rejected') {
    if (!this.reviewed_by_id?.trim()) this.invalidate('reviewed_by_id', 'A refund decision requires the reviewer ID');
    if (!this.reviewed_by_name?.trim()) this.invalidate('reviewed_by_name', 'A refund decision requires the reviewer name');
    if (!this.reviewed_by_role) this.invalidate('reviewed_by_role', 'A refund decision requires an authorized reviewer role');
    if (!this.reviewed_at) this.invalidate('reviewed_at', 'A refund decision requires a timestamp');
  }
  if (this.approval_status === 'Rejected' && !this.rejection_reason?.trim()) {
    this.invalidate('rejection_reason', 'A rejected refund requires a reason');
  }
  if (this.approval_status !== 'Rejected' && this.rejection_reason?.trim()) {
    this.invalidate('rejection_reason', 'A rejection reason is only valid for a rejected refund');
  }
  if (this.disbursement_status !== 'Not Ready' && this.approval_status !== 'Approved') {
    this.invalidate('disbursement_status', 'Disbursement cannot begin until the refund is approved');
  }
  if (this.disbursement_status === 'Completed' && this.approval_status !== 'Approved') {
    this.invalidate('disbursement_status', 'A refund must be approved before disbursement can be completed');
  }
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
    if (!this.disbursed_by_id?.trim() || !this.disbursed_by_name?.trim() || !this.disbursed_by_role) {
      this.invalidate('disbursed_by_id', 'A completed disbursement requires an authorized disbursement actor');
    }
  } else if (this.disbursement_method || this.disbursement_reference || this.disbursed_at || this.disbursed_by_id || this.disbursed_by_name || this.disbursed_by_role) {
    this.invalidate('disbursement_status', 'Disbursement completion evidence is only valid for a completed refund');
  }
});


/**
 * Query updates do not execute document pre('validate') middleware. Rebuild
 * and validate the resulting refund document for the supported atomic update
 * operators so query-based writes cannot bypass lifecycle invariants.
 * State transitions in API handlers must still use compare-and-set filters.
 */
/**
 * Validate supported single-document query updates against the resulting
 * refund state. Bulk/replacement writes are deliberately rejected: lifecycle
 * changes must be explicit compare-and-set operations on one refund.
 */
const guardRefundQueryUpdate = async function (this: any) {
  if (this.getOptions().upsert) {
    throw new Error('Fee refund upserts are not supported; create a validated refund document');
  }

  const update = this.getUpdate() as Record<string, any> | null;
  if (!update || Array.isArray(update)) {
    throw new Error('Fee refund updates must use a supported update document');
  }

  const immutableRefundFields = new Set([
    'refund_reference', 'idempotency_key', 'payment_id', 'payment_reference',
    'original_receipt_no', 'fee_id', 'student_id', 'refund_amount', 'currency',
    'reason', 'requested_by_id', 'requested_by_name', 'requested_by_role',
  ]);
  const unsupportedOperators = Object.keys(update).filter(
    (key) => key.startsWith('$') && !['$set', '$unset'].includes(key)
  );
  if (unsupportedOperators.length) {
    throw new Error('Fee refund updates may only use $set and $unset operators');
  }

  const updatedPaths = Object.entries(update).flatMap(([operator, value]) => {
    if (operator.startsWith('$') && value && typeof value === 'object') {
      return Object.keys(value as Record<string, unknown>);
    }
    return operator.startsWith('$') ? [] : [operator];
  });
  const immutableUpdates = updatedPaths.filter((path) =>
    immutableRefundFields.has(path.split('.')[0])
  );
  if (immutableUpdates.length) {
    throw new Error('Fee refund identity, amount, and request details are immutable');
  }

  const session = this.getOptions().session;
  let existingQuery = this.model.findOne(this.getQuery());
  if (session) existingQuery = existingQuery.session(session);
  const existing = await existingQuery.lean();
  if (!existing) return;
  if (existing.disbursement_status === 'Completed') {
    throw new Error('A completed refund record is immutable and cannot be updated');
  }

  const candidate: Record<string, any> = { ...existing };
  for (const [key, value] of Object.entries(update)) {
    if (key === '$set' && value && typeof value === 'object') {
      Object.assign(candidate, value);
    } else if (key === '$unset' && value && typeof value === 'object') {
      for (const field of Object.keys(value)) delete candidate[field];
    } else if (!key.startsWith('$')) {
      candidate[key] = value;
    }
  }

  await new this.model(candidate).validate();
};

FeeRefundSchema.pre('findOneAndUpdate', guardRefundQueryUpdate);
FeeRefundSchema.pre('updateOne', guardRefundQueryUpdate);

const rejectUnsafeBulkRefundWrite = function () {
  throw new Error('Bulk and replacement refund writes are not supported; update one refund through its lifecycle endpoint');
};
FeeRefundSchema.pre('updateMany', rejectUnsafeBulkRefundWrite);
FeeRefundSchema.pre('replaceOne', rejectUnsafeBulkRefundWrite);
FeeRefundSchema.pre('findOneAndReplace', rejectUnsafeBulkRefundWrite);

const guardCompletedRefundDeletion = async function (this: any) {
  const session = this.getOptions().session;
  let existingQuery = this.model.findOne(this.getQuery());
  if (session) existingQuery = existingQuery.session(session);
  const existing = await existingQuery.select({ disbursement_status: 1 }).lean();
  if (existing?.disbursement_status === 'Completed') {
    throw new Error('A completed refund record is immutable and cannot be deleted');
  }
};
const guardCompletedRefundBulkDeletion = async function (this: any) {
  const session = this.getOptions().session;
  let existingQuery = this.model.findOne({
    $and: [this.getQuery(), { disbursement_status: 'Completed' }],
  });
  if (session) existingQuery = existingQuery.session(session);
  const existing = await existingQuery.select({ _id: 1 }).lean();
  if (existing) {
    throw new Error('A completed refund record is immutable and cannot be deleted');
  }
};

FeeRefundSchema.pre('deleteOne', guardCompletedRefundDeletion);
FeeRefundSchema.pre('deleteMany', guardCompletedRefundBulkDeletion);
FeeRefundSchema.pre('findOneAndDelete', guardCompletedRefundDeletion);
FeeRefundSchema.pre('findOneAndRemove', guardCompletedRefundDeletion);

// bulkWrite bypasses the per-operation query/document middleware above.
// Refund lifecycle writes must use the validated single-record endpoints.
FeeRefundSchema.pre('bulkWrite', function () {
  throw new Error('Bulk refund writes are not supported; use validated refund lifecycle operations');
});

FeeRefundSchema.index({ refund_reference: 1 }, { unique: true, name: 'fee_refund_reference_unique' });
FeeRefundSchema.index(
  { payment_id: 1, idempotency_key: 1 },
  { unique: true, name: 'fee_refund_payment_idempotency_unique' }
);
FeeRefundSchema.index({ payment_id: 1, created_at: -1 }, { name: 'fee_refund_payment_history' });
FeeRefundSchema.index(
  { fee_id: 1, student_id: 1, created_at: -1 },
  { name: 'fee_refund_voucher_history' }
);

export const FeeRefundModel =
  mongoose.models.FeeRefund || mongoose.model<IFeeRefund>('FeeRefund', FeeRefundSchema);
) && value && typeof value === 'object') {
      return Object.keys(value);
    }
    return [operator];
  });
  const immutablePath = updatedPaths.find((path) => immutableRefundFields.has(path.split('.')[0]));
  if (immutablePath) {
    throw new Error(`Refund request field "${immutablePath}" is immutable and cannot be changed`);
  }

  const unsupportedOperators = Object.keys(update).filter(
    (key) => key.startsWith('$') && !['$set', '$unset'].includes(key)
  );
  if (unsupportedOperators.length) {
    throw new Error('Fee refund updates may only use $set and $unset operators');
  }

  const session = this.getOptions().session;
  let existingQuery = this.model.findOne(this.getQuery());
  if (session) existingQuery = existingQuery.session(session);
  const existing = await existingQuery.lean();
  if (!existing) return;
  if (existing.disbursement_status === 'Completed') {
    throw new Error('A completed refund record is immutable and cannot be updated');
  }

  const candidate: Record<string, any> = { ...existing };
  for (const [key, value] of Object.entries(update)) {
    if (key === '$set' && value && typeof value === 'object') {
      Object.assign(candidate, value);
    } else if (key === '$unset' && value && typeof value === 'object') {
      for (const field of Object.keys(value)) delete candidate[field];
    } else if (!key.startsWith('$')) {
      candidate[key] = value;
    }
  }

  await new this.model(candidate).validate();
};

FeeRefundSchema.pre('findOneAndUpdate', guardRefundQueryUpdate);
FeeRefundSchema.pre('updateOne', guardRefundQueryUpdate);

const rejectUnsafeBulkRefundWrite = function () {
  throw new Error('Bulk and replacement refund writes are not supported; update one refund through its lifecycle endpoint');
};
FeeRefundSchema.pre('updateMany', rejectUnsafeBulkRefundWrite);
FeeRefundSchema.pre('replaceOne', rejectUnsafeBulkRefundWrite);
FeeRefundSchema.pre('findOneAndReplace', rejectUnsafeBulkRefundWrite);

const guardCompletedRefundDeletion = async function (this: any) {
  const session = this.getOptions().session;
  let existingQuery = this.model.findOne(this.getQuery());
  if (session) existingQuery = existingQuery.session(session);
  const existing = await existingQuery.select({ disbursement_status: 1 }).lean();
  if (existing?.disbursement_status === 'Completed') {
    throw new Error('A completed refund record is immutable and cannot be deleted');
  }
};
const guardCompletedRefundBulkDeletion = async function (this: any) {
  const session = this.getOptions().session;
  let existingQuery = this.model.findOne({
    $and: [this.getQuery(), { disbursement_status: 'Completed' }],
  });
  if (session) existingQuery = existingQuery.session(session);
  const existing = await existingQuery.select({ _id: 1 }).lean();
  if (existing) {
    throw new Error('A completed refund record is immutable and cannot be deleted');
  }
};

FeeRefundSchema.pre('deleteOne', guardCompletedRefundDeletion);
FeeRefundSchema.pre('deleteMany', guardCompletedRefundBulkDeletion);
FeeRefundSchema.pre('findOneAndDelete', guardCompletedRefundDeletion);

FeeRefundSchema.index({ refund_reference: 1 }, { unique: true, name: 'fee_refund_reference_unique' });
FeeRefundSchema.index(
  { payment_id: 1, idempotency_key: 1 },
  { unique: true, name: 'fee_refund_payment_idempotency_unique' }
);
FeeRefundSchema.index({ payment_id: 1, created_at: -1 }, { name: 'fee_refund_payment_history' });
FeeRefundSchema.index(
  { fee_id: 1, student_id: 1, created_at: -1 },
  { name: 'fee_refund_voucher_history' }
);

export const FeeRefundModel =
  mongoose.models.FeeRefund || mongoose.model<IFeeRefund>('FeeRefund', FeeRefundSchema);
