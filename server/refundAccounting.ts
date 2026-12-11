import type { ClientSession } from 'mongoose';
import mongoose from 'mongoose';
import { FeePaymentModel } from './models/FeePayment.ts';
import { FeeModel } from './models/Fee.ts';
import { FeeRefundModel, type IFeeRefund } from './models/FeeRefund.ts';

export interface RefundReviewer {
  id: string;
  name: string;
  role: 'super_admin' | 'admin';
}

export interface ApprovedRefundResult {
  refund: IFeeRefund;
  payment: any;
  voucher: any;
  remainingRefundable: number;
}

/**
 * Atomically reserves refund capacity on a verified payment.
 *
 * Call inside the same MongoDB transaction as the refund ledger insert and
 * voucher balance update. The conditional expression is evaluated as part
 * of the single-document write, so distinct idempotency keys cannot each
 * reserve the same remaining payment balance.
 *
 * Returns null when the payment is not verified/paid or capacity is exceeded.
 */
export async function reserveRefundCapacity(
  paymentId: string,
  refundAmount: number,
  session: ClientSession
) {
  if (
    !paymentId.trim() ||
    !Number.isFinite(refundAmount) ||
    refundAmount <= 0 ||
    Math.abs(refundAmount * 100 - Math.round(refundAmount * 100)) >= 1e-8
  ) {
    throw new Error('Refund reservation requires a payment ID and a positive amount with at most two decimal places');
  }

  return FeePaymentModel.findOneAndUpdate(
    {
      _id: paymentId,
      status: 'Paid',
      verification_status: 'Verified',
      $expr: {
        $lte: [
          { $add: [{ $ifNull: ['$refunded_amount', 0] }, refundAmount] },
          '$amount',
        ],
      },
    },
    { $inc: { refunded_amount: refundAmount } },
    { new: true, session, runValidators: true }
  ).exec();
}

/**
 * Approves one pending refund request and reverses its amount from the
 * voucher in the caller's MongoDB transaction. The caller owns transaction
 * lifecycle/retries and must abort on any thrown error.
 *
 * This helper intentionally performs no notifications, SMS, audit dispatch,
 * external payment transfer, or production migration.
 */
export async function approveRefundInTransaction(
  refundId: string,
  reviewer: RefundReviewer,
  session: ClientSession,
  reviewedAt = new Date()
): Promise<ApprovedRefundResult> {
  const reviewerId = reviewer.id.trim();
  const reviewerName = reviewer.name.trim();
  if (!refundId.trim() || !reviewerId || !reviewerName || !['admin', 'super_admin'].includes(reviewer.role)) {
    throw new Error('A refund ID and authorized reviewer identity are required');
  }
  if (!(reviewedAt instanceof Date) || !Number.isFinite(reviewedAt.getTime())) {
    throw new Error('A valid refund review timestamp is required');
  }

  const pendingRefund = await FeeRefundModel.findOne({
    _id: refundId,
    approval_status: 'Pending',
  }).session(session);
  if (!pendingRefund) throw new Error('Pending refund request not found or already reviewed');
  if (String(pendingRefund.requested_by_id) === reviewerId) {
    throw new Error('Requester cannot approve their own refund request');
  }

  const payment = await FeePaymentModel.findById(pendingRefund.payment_id).session(session);
  if (!payment) throw new Error('Original payment record not found');
  if (
    payment.payment_reference !== pendingRefund.payment_reference ||
    payment.fee_id !== pendingRefund.fee_id ||
    payment.student_id !== pendingRefund.student_id ||
    (pendingRefund.original_receipt_no && payment.receipt_no !== pendingRefund.original_receipt_no)
  ) {
    throw new Error('Refund request does not match its original payment, receipt, student, and voucher');
  }
  if (payment.status !== 'Paid' || payment.verification_status !== 'Verified') {
    throw new Error('Only a paid and verified payment can be refunded');
  }

  const reservedPayment = await reserveRefundCapacity(
    String(payment._id),
    Number(pendingRefund.refund_amount),
    session
  );
  if (!reservedPayment) throw new Error('Refund exceeds the remaining refundable payment balance or payment is no longer eligible');

  const voucherFilter: Record<string, any> = {
    student_id: pendingRefund.student_id,
    $or: [
      { voucher_id: pendingRefund.fee_id },
      ...(mongoose.Types.ObjectId.isValid(pendingRefund.fee_id)
        ? [{ _id: pendingRefund.fee_id }]
        : []),
    ],
  };
  const voucher = await FeeModel.findOne(voucherFilter).session(session).lean();
  if (!voucher) throw new Error('Associated fee voucher not found for this student');

  const amount = Number(pendingRefund.refund_amount);
  const paid = Number(voucher.paid_amount);
  const pending = Number(voucher.pending_amount);
  const total = Number(voucher.total_amount);
  if (
    ![amount, paid, pending, total].every(Number.isFinite) ||
    amount <= 0 ||
    paid < 0 ||
    pending < 0 ||
    total < 0 ||
    Math.abs(paid + pending - total) > 0.01 ||
    paid + 0.000001 < amount ||
    pending + amount > total + 0.01
  ) {
    throw new Error('Fee voucher balance is inconsistent or cannot cover this refund; reconcile the voucher before approval');
  }

  const nextPaid = Number((paid - amount).toFixed(2));
  const nextPending = Number((pending + amount).toFixed(2));
  if (Math.abs(nextPaid + nextPending - total) > 0.01) {
    throw new Error('Refund would violate the fee voucher balance invariant');
  }
  const nextStatus = nextPending <= 0.01
    ? 'Paid'
    : voucher.status === 'Overdue'
      ? 'Overdue'
      : nextPaid > 0
        ? 'Partial'
        : 'Unpaid';

  const updatedVoucher = await FeeModel.findOneAndUpdate(
    {
      _id: voucher._id,
      paid_amount: voucher.paid_amount,
      pending_amount: voucher.pending_amount,
      total_amount: voucher.total_amount,
      status: voucher.status,
    },
    { $set: { paid_amount: nextPaid, pending_amount: nextPending, status: nextStatus } },
    { new: true, session, runValidators: true }
  );
  if (!updatedVoucher) throw new Error('Fee voucher changed during refund approval; retry the transaction');

  const fullyRefunded = Number(reservedPayment.refunded_amount || 0) >= Number(reservedPayment.amount) - 0.01;
  if (fullyRefunded) {
    const finalizedPayment = await FeePaymentModel.updateOne(
      {
        _id: reservedPayment._id,
        status: 'Paid',
        verification_status: 'Verified',
        refunded_amount: reservedPayment.refunded_amount,
      },
      { $set: { status: 'Refunded' } },
      { session, runValidators: true }
    );
    if (finalizedPayment.modifiedCount !== 1) {
      throw new Error('Original payment changed during final refund approval; retry the transaction');
    }
  }

  const approvedRefund = await FeeRefundModel.findOneAndUpdate(
    { _id: pendingRefund._id, approval_status: 'Pending' },
    {
      $set: {
        approval_status: 'Approved',
        reviewed_by_id: reviewerId,
        reviewed_by_name: reviewerName,
        reviewed_by_role: reviewer.role,
        reviewed_at: reviewedAt,
      },
    },
    { new: true, session, runValidators: true }
  );
  if (!approvedRefund) throw new Error('Refund request was reviewed concurrently; retry the transaction');

  return {
    refund: approvedRefund,
    payment: reservedPayment,
    voucher: updatedVoucher,
    remainingRefundable: Number((Number(reservedPayment.amount) - Number(reservedPayment.refunded_amount || 0)).toFixed(2)),
  };
}


export interface RefundAnalyticsPayment {
  amount: number;
  refunded_amount?: number;
  status?: string;
  verification_status?: string;
  date?: string;
}
export interface RefundAnalyticsRefund {
  refund_amount: number;
  approval_status: string;
  reviewed_at?: Date | string;
}
export interface RefundCollectionSummary {
  gross_collected: number;
  approved_refunds: number;
  net_collected: number;
  today_gross_collected: number;
  today_refunds: number;
  today_net_collected: number;
  monthly_gross_collected: number;
  monthly_refunds: number;
  monthly_net_collected: number;
}

/** Pure accounting summary: receipts are gross; approved refunds reduce net. */
export function summarizeRefundAdjustedCollections(
  payments: RefundAnalyticsPayment[],
  refunds: RefundAnalyticsRefund[],
  today: string
): RefundCollectionSummary {
  const currentMonth = today.slice(0, 7);
  const eligiblePayments = payments.filter(p => {
    // Older verified payment rows may predate the lifecycle status field; the DTO resolves them as Paid.
    const status = p.status || (p.verification_status === 'Verified' ? 'Paid' : '');
    return ['Paid', 'Refunded'].includes(status) && p.verification_status === 'Verified';
  });
  const gross = (rows: RefundAnalyticsPayment[]) => rows.reduce((sum, p) => sum + Number(p.amount || 0), 0);
  const approved = refunds.filter(r => r.approval_status === 'Approved');
  const refundTotal = (rows: RefundAnalyticsRefund[]) => rows.reduce((sum, r) => sum + Number(r.refund_amount || 0), 0);
  const todayPayments = eligiblePayments.filter(p => p.date === today);
  const monthPayments = eligiblePayments.filter(p => typeof p.date === 'string' && p.date.startsWith(currentMonth));
  const reviewedOn = (r: RefundAnalyticsRefund) => {
    if (!r.reviewed_at) return '';
    const date = r.reviewed_at instanceof Date ? r.reviewed_at : new Date(r.reviewed_at);
    return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : '';
  };
  const todayRefunds = approved.filter(r => reviewedOn(r) === today);
  const monthRefunds = approved.filter(r => reviewedOn(r).startsWith(currentMonth));
  const grossCollected = Number(gross(eligiblePayments).toFixed(2));
  const approvedRefunds = Number(refundTotal(approved).toFixed(2));
  const todayGross = Number(gross(todayPayments).toFixed(2));
  const todayRefundAmount = Number(refundTotal(todayRefunds).toFixed(2));
  const monthGross = Number(gross(monthPayments).toFixed(2));
  const monthRefundAmount = Number(refundTotal(monthRefunds).toFixed(2));
  return {
    gross_collected: grossCollected,
    approved_refunds: approvedRefunds,
    net_collected: Number((grossCollected - approvedRefunds).toFixed(2)),
    today_gross_collected: todayGross,
    today_refunds: todayRefundAmount,
    today_net_collected: Number((todayGross - todayRefundAmount).toFixed(2)),
    monthly_gross_collected: monthGross,
    monthly_refunds: monthRefundAmount,
    monthly_net_collected: Number((monthGross - monthRefundAmount).toFixed(2)),
  };
}
