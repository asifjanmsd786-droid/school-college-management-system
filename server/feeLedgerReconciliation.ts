export interface FeeLedgerPayment {
  id: string;
  fee_id: string;
  payment_reference: string;
  receipt_no?: string;
  amount: number;
  refunded_amount?: number;
  status: string;
  verification_status: string;
  verified_at?: string;
}

export interface FeeLedgerRefund {
  refund_id: string;
  payment_id: string;
  payment_reference: string;
  fee_id: string;
  amount: number;
}

export interface FeeLedgerPaymentHistoryEntry {
  receipt_no: string;
  amount: number;
}

export interface FeeLedgerRefundHistoryEntry {
  refund_id: string;
  payment_reference: string;
  amount: number;
}

export interface FeeLedgerAuditEntry {
  action: string;
  target_type: string;
  target_id?: string;
  details?: string;
}

export interface FeeLedgerSnapshot {
  fee_id: string;
  total_amount: number;
  paid_amount: number;
  pending_amount: number;
  payment_history: readonly FeeLedgerPaymentHistoryEntry[];
  refund_history: readonly FeeLedgerRefundHistoryEntry[];
  payments: readonly FeeLedgerPayment[];
  refunds: readonly FeeLedgerRefund[];
  audit_logs: readonly FeeLedgerAuditEntry[];
}

export interface FeeLedgerFinding {
  code: string;
  severity: 'error' | 'warning';
  message: string;
}

const SETTLED_PAYMENT_STATUSES = new Set(['Paid', 'Partially Refunded', 'Refunded']);

function money(value: number): number {
  return Number(value.toFixed(2));
}

function countBy<T>(items: readonly T[], keyOf: (item: T) => string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    const key = keyOf(item);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return counts;
}

function compareCounts(
  expected: ReadonlyMap<string, number>,
  actual: ReadonlyMap<string, number>,
): boolean {
  if (expected.size !== actual.size) return false;
  for (const [key, count] of expected) {
    if (actual.get(key) !== count) return false;
  }
  return true;
}

/**
 * Read-only consistency checks for one fee voucher. The caller supplies already
 * fetched records; this function never connects to or mutates a database.
 */
export function reconcileFeeLedger(snapshot: FeeLedgerSnapshot): FeeLedgerFinding[] {
  const findings: FeeLedgerFinding[] = [];
  const relatedPayments = snapshot.payments.filter(payment => payment.fee_id === snapshot.fee_id);
  const relatedRefunds = snapshot.refunds.filter(refund => refund.fee_id === snapshot.fee_id);
  const settledPayments = relatedPayments.filter(payment =>
    payment.verification_status === 'Verified' && SETTLED_PAYMENT_STATUSES.has(payment.status),
  );

  for (const payment of relatedPayments) {
    if (!Number.isFinite(payment.amount) || payment.amount <= 0) {
      findings.push({
        code: 'invalid_payment_amount',
        severity: 'error',
        message: `Payment ${payment.payment_reference} has an invalid gross amount.`,
      });
    }
    if (!Number.isFinite(payment.refunded_amount || 0) || (payment.refunded_amount || 0) < 0 || (payment.refunded_amount || 0) > payment.amount) {
      findings.push({
        code: 'invalid_payment_refunded_amount',
        severity: 'error',
        message: `Payment ${payment.payment_reference} has an invalid refunded_amount value.`,
      });
    }
    const paymentRefunds = relatedRefunds.filter(refund => refund.payment_id === payment.id);
    const refundTotal = money(paymentRefunds.reduce((sum, refund) => sum + refund.amount, 0));
    const recordedRefundTotal = money(payment.refunded_amount || 0);
    if (refundTotal > money(payment.amount)) {
      findings.push({
        code: 'refunds_exceed_payment_amount',
        severity: 'error',
        message: `Payment ${payment.payment_reference} has refund records greater than its original amount.`,
      });
    }
    for (const refund of paymentRefunds) {
      if (!Number.isFinite(refund.amount) || refund.amount <= 0) {
        findings.push({
          code: 'invalid_refund_amount',
          severity: 'error',
          message: `Refund ${refund.refund_id} has an invalid amount.`,
        });
      }
    }
    if (refundTotal !== recordedRefundTotal) {
      findings.push({
        code: 'payment_refund_total_mismatch',
        severity: 'error',
        message: `Payment ${payment.payment_reference}: FeePayment refunded_amount is ${recordedRefundTotal}, but FeeRefund records total ${refundTotal}.`,
      });
    }
    for (const refund of paymentRefunds) {
      if (refund.payment_reference !== payment.payment_reference || refund.fee_id !== payment.fee_id) {
        findings.push({
          code: 'refund_link_mismatch',
          severity: 'error',
          message: `Refund ${refund.refund_id} does not consistently reference its payment and voucher.`,
        });
      }
    }

    const refundAuditCount = snapshot.audit_logs.filter(log =>
      log.action === 'Issued Fee Refund' &&
      log.target_type === 'FeePayment' &&
      log.target_id === payment.id,
    ).length;
    if (refundAuditCount !== paymentRefunds.length) {
      findings.push({
        code: 'refund_audit_count_mismatch',
        severity: 'error',
        message: `Payment ${payment.payment_reference}: expected ${paymentRefunds.length} refund audit events, found ${refundAuditCount}.`,
      });
    }

    if (settledPayments.includes(payment)) {
      const approvalAuditCount = snapshot.audit_logs.filter(log =>
        log.action === 'Approved Fee Payment' &&
        log.target_type === 'FeePayment' &&
        log.target_id === payment.payment_reference,
      ).length;
      const counterAuditCount = snapshot.audit_logs.filter(log =>
        log.action === 'Recorded Fee Payment' &&
        log.target_type === 'Fee' &&
        log.target_id === snapshot.fee_id &&
        Boolean(payment.receipt_no) &&
        String(log.details || '').includes(String(payment.receipt_no)),
      ).length;
      const isBankApproved = Boolean(payment.verified_at) || approvalAuditCount > 0;
      const auditCount = isBankApproved ? approvalAuditCount : counterAuditCount;
      if (auditCount !== 1) {
        findings.push({
          code: 'payment_audit_count_mismatch',
          severity: 'warning',
          message: `Payment ${payment.payment_reference}: expected one source-specific payment audit event, found ${auditCount}.`,
        });
      }
    }
  }

  for (const refund of relatedRefunds) {
    if (!relatedPayments.some(payment => payment.id === refund.payment_id)) {
      findings.push({
        code: 'orphan_refund_record',
        severity: 'error',
        message: `Refund ${refund.refund_id} references a payment that is not present in this voucher's payment records.`,
      });
    }
  }

  const legacyEmbeddedNet = money(
    snapshot.payment_history.reduce((sum, entry) => sum + entry.amount, 0) -
    snapshot.refund_history.reduce((sum, entry) => sum + entry.amount, 0),
  );
  if (relatedPayments.length === 0 && snapshot.payment_history.length > 0) {
    findings.push({
      code: 'legacy_fee_payment_history_only',
      severity: 'warning',
      message: 'This voucher has embedded legacy payment history but no separate FeePayment ledger records; it is excluded from verified payment ledger totals.',
    });
  }
  const expectedPaid = relatedPayments.length === 0
    ? legacyEmbeddedNet
    : money(settledPayments.reduce(
      (sum, payment) => sum + payment.amount - (payment.refunded_amount || 0),
      0,
    ));
  const storedPaid = money(snapshot.paid_amount);
  if (expectedPaid !== storedPaid) {
    findings.push({
      code: 'voucher_paid_total_mismatch',
      severity: 'error',
      message: `Voucher paid_amount is ${storedPaid}; verified net payments total ${expectedPaid}.`,
    });
  }

  const expectedPending = money(snapshot.total_amount - storedPaid);
  const storedPending = money(snapshot.pending_amount);
  if (expectedPending !== storedPending) {
    findings.push({
      code: 'voucher_pending_total_mismatch',
      severity: 'error',
      message: `Voucher pending_amount is ${storedPending}; total_amount minus paid_amount is ${expectedPending}.`,
    });
  }

  const expectedPaymentHistory = countBy(
    settledPayments.filter(payment => Boolean(payment.receipt_no)),
    payment => `${payment.receipt_no}|${money(payment.amount)}`,
  );
  const actualPaymentHistory = countBy(
    snapshot.payment_history,
    entry => `${entry.receipt_no}|${money(entry.amount)}`,
  );
  if (relatedPayments.length > 0 && !compareCounts(expectedPaymentHistory, actualPaymentHistory)) {
    findings.push({
      code: 'payment_history_mismatch',
      severity: 'warning',
      message: 'Voucher payment_history entries do not match verified settled payment receipts and amounts.',
    });
  }

  const expectedRefundHistory = countBy(relatedRefunds, refund =>
    `${refund.refund_id}|${refund.payment_reference}|${money(refund.amount)}`,
  );
  const actualRefundHistory = countBy(snapshot.refund_history, refund =>
    `${refund.refund_id}|${refund.payment_reference}|${money(refund.amount)}`,
  );
  if ((relatedPayments.length > 0 || relatedRefunds.length > 0) && !compareCounts(expectedRefundHistory, actualRefundHistory)) {
    findings.push({
      code: 'refund_history_mismatch',
      severity: 'error',
      message: 'Voucher refund_history entries do not match the authoritative FeeRefund records.',
    });
  }

  return findings;
}
