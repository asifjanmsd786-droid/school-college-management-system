export interface FeePaymentBalanceSnapshot<Id> {
  id: Id;
  paidAmount: number;
  pendingAmount: number;
}

export interface FeePaymentBalanceFilter<Id> {
  _id: Id;
  paid_amount: number;
  pending_amount: number;
}

/**
 * Compare-and-set filter for a fee voucher payment.
 * Matching both balances prevents a second server instance from applying
 * a stale balance snapshot after another payment has already succeeded.
 */
export function buildFeePaymentBalanceFilter<Id>(
  snapshot: FeePaymentBalanceSnapshot<Id>,
): FeePaymentBalanceFilter<Id> {
  return {
    _id: snapshot.id,
    paid_amount: snapshot.paidAmount,
    pending_amount: snapshot.pendingAmount,
  };
}
