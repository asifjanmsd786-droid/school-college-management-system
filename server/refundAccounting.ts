import type { ClientSession } from 'mongoose';
import { FeePaymentModel } from './models/FeePayment.ts';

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
