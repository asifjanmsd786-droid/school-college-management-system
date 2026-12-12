export interface PayrollAmounts {
  basicSalary: number;
  allowances?: number;
  deductions?: number;
}

export interface FinanceCashPosition {
  verifiedFeeCollections: number;
  operatingExpenses: number;
  payrollPaid: number;
  totalOutflow: number;
  netCashIndicator: number;
}

export function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function calculatePayrollNet({ basicSalary, allowances = 0, deductions = 0 }: PayrollAmounts): number {
  if (![basicSalary, allowances, deductions].every(Number.isFinite) || basicSalary < 0 || allowances < 0 || deductions < 0) {
    throw new RangeError('Salary amounts must be finite and non-negative.');
  }
  const gross = basicSalary + allowances;
  if (deductions > gross) throw new RangeError('Deductions cannot exceed gross salary.');
  return Number((gross - deductions).toFixed(2));
}

export function getPayrollStatus(netSalary: number, paidAmount: number): 'Unpaid' | 'Partially Paid' | 'Paid' {
  if (paidAmount <= 0) return 'Unpaid';
  return paidAmount >= netSalary ? 'Paid' : 'Partially Paid';
}

export function calculateFinanceCashPosition(input: {
  verifiedFeeCollections: number;
  operatingExpenses: number;
  payrollPaid: number;
}): FinanceCashPosition {
  const values = [input.verifiedFeeCollections, input.operatingExpenses, input.payrollPaid];
  if (!values.every(value => Number.isFinite(value) && value >= 0)) {
    throw new RangeError('Finance totals must be finite and non-negative.');
  }
  const totalOutflow = Number((input.operatingExpenses + input.payrollPaid).toFixed(2));
  return {
    verifiedFeeCollections: Number(input.verifiedFeeCollections.toFixed(2)),
    operatingExpenses: Number(input.operatingExpenses.toFixed(2)),
    payrollPaid: Number(input.payrollPaid.toFixed(2)),
    totalOutflow,
    netCashIndicator: Number((input.verifiedFeeCollections - totalOutflow).toFixed(2)),
  };
}


/** Stable request keys prevent the same salary payment from being applied twice on retry. */
export function isValidPaymentIdempotencyKey(value: unknown): boolean {
  return typeof value === 'string' && /^[a-zA-Z0-9-]{8,100}$/.test(value);
}

/** Only verified fee payments represent collected school funds. */
export function buildVerifiedFeeCollectionFilter(): {
  status: { $in: ['Paid', 'Partially Refunded', 'Refunded'] };
  verification_status: 'Verified';
} {
  return {
    status: { $in: ['Paid', 'Partially Refunded', 'Refunded'] },
    verification_status: 'Verified',
  };
}


export interface FeeCollectionPayment {
  date: string;
  amount: number;
  refunded_amount?: number;
}

export interface FeeCollectionRefund {
  amount: number;
  created_at: Date | string;
}

export interface FeeCollectionStats {
  total_collected: number;
  today_collected: number;
  monthly_collected: number;
}

export interface FeeCollectionActivityPayment {
  id: string;
  date: string;
  amount: number;
  method: string;
  receipt_no: string;
  student_id: string;
  student_name: string;
  class_name: string;
  fee_month: string;
  year: number | null;
  verification_status: 'Verified';
}

export interface FeeCollectionActivityRefund {
  refund_id: string;
  payment_id: string;
  amount: number;
  created_at: Date | string;
}

export type FeeCollectionActivityRecord = FeeCollectionActivityPayment & {
  transaction_type: 'payment' | 'refund';
  original_amount: number;
  refunded_amount: number;
};

/**
 * Returns a cash-activity ledger: gross verified receipts on their receipt dates
 * and separate negative refund entries on the dates refunds were issued.
 */
export function buildFeeCollectionActivity(
  payments: readonly FeeCollectionActivityPayment[],
  refunds: readonly FeeCollectionActivityRefund[],
): FeeCollectionActivityRecord[] {
  const paymentsById = new Map(payments.map(payment => [payment.id, payment]));
  const paymentEntries = payments.map(payment => ({
    ...payment,
    transaction_type: 'payment' as const,
    original_amount: payment.amount,
    refunded_amount: 0,
  }));
  const refundEntries = refunds.flatMap(refund => {
    const payment = paymentsById.get(refund.payment_id);
    const date = toUtcDateKey(refund.created_at);
    if (!payment || !date || !Number.isFinite(refund.amount) || refund.amount <= 0) return [];
    return [{
      ...payment,
      id: refund.refund_id,
      date,
      amount: -refund.amount,
      method: 'Refund',
      receipt_no: `Refund for ${payment.receipt_no}`,
      transaction_type: 'refund' as const,
      original_amount: payment.amount,
      refunded_amount: refund.amount,
    }];
  });
  return [...paymentEntries, ...refundEntries].sort((a, b) =>
    b.date.localeCompare(a.date) || a.id.localeCompare(b.id),
  );
}

function toUtcDateKey(value: Date | string): string | null {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
}

/**
 * Calculates net fee cash movement using payment dates for receipts and refund
 * creation dates for refunds. Callers must supply only verified, settled
 * payments and refunds belonging to those payments.
 */
export function calculateFeeCollectionStats(
  payments: readonly FeeCollectionPayment[],
  refunds: readonly FeeCollectionRefund[],
  asOf: Date = new Date(),
): FeeCollectionStats {
  const today = toUtcDateKey(asOf);
  if (!today) throw new RangeError('A valid reporting date is required.');
  const month = today.slice(0, 7);

  const totalCollected = payments.reduce(
    (sum, payment) => sum + Math.max(0, payment.amount - (payment.refunded_amount || 0)),
    0,
  );
  const todayPayments = payments
    .filter(payment => payment.date === today)
    .reduce((sum, payment) => sum + payment.amount, 0);
  const monthlyPayments = payments
    .filter(payment => payment.date.startsWith(month))
    .reduce((sum, payment) => sum + payment.amount, 0);
  const todayRefunds = refunds
    .filter(refund => toUtcDateKey(refund.created_at) === today)
    .reduce((sum, refund) => sum + refund.amount, 0);
  const monthlyRefunds = refunds
    .filter(refund => toUtcDateKey(refund.created_at)?.startsWith(month) === true)
    .reduce((sum, refund) => sum + refund.amount, 0);

  return {
    total_collected: Number(totalCollected.toFixed(2)),
    today_collected: Number((todayPayments - todayRefunds).toFixed(2)),
    monthly_collected: Number((monthlyPayments - monthlyRefunds).toFixed(2)),
  };
}

export interface PayrollLedgerReconciliationInput {
  record_id: string;
  basic_salary: number;
  allowances: number;
  deductions: number;
  net_salary: number;
  paid_amount: number;
  status: string;
  payment_history: readonly { amount: number }[];
}

export interface PayrollLedgerFinding {
  code: string;
  severity: 'error' | 'warning';
  message: string;
}

/** Read-only checks for salary arithmetic, cash payment history and payroll status. */
export function reconcilePayrollLedger(input: PayrollLedgerReconciliationInput): PayrollLedgerFinding[] {
  const findings: PayrollLedgerFinding[] = [];
  const amounts = [
    input.basic_salary,
    input.allowances,
    input.deductions,
    input.net_salary,
    input.paid_amount,
  ];
  if (!amounts.every(value => Number.isFinite(value) && value >= 0)) {
    findings.push({
      code: 'invalid_payroll_amount',
      severity: 'error',
      message: `Payroll ${input.record_id} contains a negative or non-finite salary amount.`,
    });
    return findings;
  }

  const expectedNet = Number((input.basic_salary + input.allowances - input.deductions).toFixed(2));
  if (expectedNet !== Number(input.net_salary.toFixed(2))) {
    findings.push({
      code: 'payroll_net_salary_mismatch',
      severity: 'error',
      message: `Payroll ${input.record_id}: net_salary is ${input.net_salary}, but basic salary plus allowances minus deductions is ${expectedNet}.`,
    });
  }
  if (input.paid_amount > input.net_salary) {
    findings.push({
      code: 'payroll_overpayment',
      severity: 'error',
      message: `Payroll ${input.record_id}: paid amount exceeds the net salary.`,
    });
  }

  if (input.payment_history.length > 0) {
    const historyTotal = Number(input.payment_history.reduce((sum, payment) => sum + payment.amount, 0).toFixed(2));
    if (!input.payment_history.every(payment => Number.isFinite(payment.amount) && payment.amount > 0) ||
      historyTotal !== Number(input.paid_amount.toFixed(2))) {
      findings.push({
        code: 'payroll_payment_history_mismatch',
        severity: 'error',
        message: `Payroll ${input.record_id}: payment_history does not match paid_amount.`,
      });
    }
  }

  const expectedStatus = getPayrollStatus(input.net_salary, input.paid_amount);
  if (input.status !== expectedStatus) {
    findings.push({
      code: 'payroll_status_mismatch',
      severity: 'warning',
      message: `Payroll ${input.record_id}: status is ${input.status}; expected ${expectedStatus} from net_salary and paid_amount.`,
    });
  }
  return findings;
}
