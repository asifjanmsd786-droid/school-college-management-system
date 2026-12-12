import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateFinanceCashPosition,
  buildFeeCollectionActivity,
  calculateFeeCollectionStats,
  calculatePayrollNet,
  buildVerifiedFeeCollectionFilter,
  getPayrollStatus,
  isValidIsoDate,
  isValidPaymentIdempotencyKey,
  reconcilePayrollLedger,
} from './financeUtils.ts';
import { sumPayrollPayments } from '../src/utils/finance.ts';

test('accepts valid ISO calendar dates including leap days', () => {
  assert.equal(isValidIsoDate('2024-02-29'), true);
  assert.equal(isValidIsoDate('2026-11-12'), true);
});

test('rejects impossible or malformed calendar dates', () => {
  assert.equal(isValidIsoDate('2025-02-29'), false);
  assert.equal(isValidIsoDate('2026-04-31'), false);
  assert.equal(isValidIsoDate('2026-13-01'), false);
  assert.equal(isValidIsoDate('12-11-2026'), false);
});

test('calculates net salary and rejects deductions above gross salary', () => {
  assert.equal(calculatePayrollNet({ basicSalary: 100000, allowances: 5000, deductions: 10000 }), 95000);
  assert.throws(() => calculatePayrollNet({ basicSalary: 100000, allowances: 0, deductions: 100001 }), RangeError);
  assert.throws(() => calculatePayrollNet({ basicSalary: -1 }), RangeError);
});

test('derives payroll status from paid amount', () => {
  assert.equal(getPayrollStatus(50000, 0), 'Unpaid');
  assert.equal(getPayrollStatus(50000, 12500), 'Partially Paid');
  assert.equal(getPayrollStatus(50000, 50000), 'Paid');
});

test('cash position uses actual salary paid and avoids counting unpaid payroll as cash outflow', () => {
  assert.deepEqual(calculateFinanceCashPosition({
    verifiedFeeCollections: 150000,
    operatingExpenses: 30000,
    payrollPaid: 40000,
  }), {
    verifiedFeeCollections: 150000,
    operatingExpenses: 30000,
    payrollPaid: 40000,
    totalOutflow: 70000,
    netCashIndicator: 80000,
  });
  assert.throws(() => calculateFinanceCashPosition({
    verifiedFeeCollections: 100,
    operatingExpenses: -1,
    payrollPaid: 0,
  }), RangeError);
});


test('cash payroll reporting follows actual payment dates rather than salary periods', () => {
  const records = [
    {
      paid_amount: 30000,
      payment_history: [
        { amount: 10000, payment_date: '2026-10-31' },
        { amount: 20000, payment_date: '2026-11-02' },
      ],
    },
    {
      paid_amount: 5000,
      payment_date: '2026-11-12',
      payment_history: [],
    },
  ];

  assert.equal(sumPayrollPayments(records, '2026-10'), 10000);
  assert.equal(sumPayrollPayments(records, '2026-11'), 25000);
  assert.equal(sumPayrollPayments(records), 35000);
  assert.throws(() => sumPayrollPayments(records, '2026-13'), RangeError);
});

test('validates stable payroll payment request keys', () => {
  assert.equal(isValidPaymentIdempotencyKey('payment-req-123456'), true);
  assert.equal(isValidPaymentIdempotencyKey('a'.repeat(100)), true);
  assert.equal(isValidPaymentIdempotencyKey('short'), false);
  assert.equal(isValidPaymentIdempotencyKey('bad key value'), false);
  assert.equal(isValidPaymentIdempotencyKey('x'.repeat(101)), false);
  assert.equal(isValidPaymentIdempotencyKey(null), false);
});

test('fee collection reporting includes only settled and verified payment records', () => {
  assert.deepEqual(buildVerifiedFeeCollectionFilter(), {
    status: { $in: ['Paid', 'Partially Refunded', 'Refunded'] },
    verification_status: 'Verified',
  });
});


import { reconcileFeeLedger } from './feeLedgerReconciliation.ts';

test('reconciles voucher balances, payment/refund histories, and audit links without findings', () => {
  const snapshot = {
    fee_id: 'VCH-LEDGER-1',
    total_amount: 10000,
    paid_amount: 7000,
    pending_amount: 3000,
    payment_history: [
      { receipt_no: 'REC-LEDGER-1', amount: 5000 },
      { receipt_no: 'REC-LEDGER-2', amount: 5000 },
    ],
    refund_history: [
      { refund_id: 'REF-LEDGER-1', payment_reference: 'PAY-LEDGER-1', amount: 3000 },
    ],
    payments: [
      {
        id: 'payment-mongo-id-1',
        fee_id: 'VCH-LEDGER-1',
        payment_reference: 'PAY-LEDGER-1',
        receipt_no: 'REC-LEDGER-1',
        amount: 5000,
        refunded_amount: 3000,
        status: 'Partially Refunded',
        verification_status: 'Verified',
        verified_at: '2026-12-01T10:00:00.000Z',
      },
      {
        id: 'payment-mongo-id-2',
        fee_id: 'VCH-LEDGER-1',
        payment_reference: 'PAY-LEDGER-2',
        receipt_no: 'REC-LEDGER-2',
        amount: 5000,
        refunded_amount: 0,
        status: 'Paid',
        verification_status: 'Verified',
        verified_at: '2026-12-01T10:05:00.000Z',
      },
    ],
    refunds: [
      {
        refund_id: 'REF-LEDGER-1',
        payment_id: 'payment-mongo-id-1',
        payment_reference: 'PAY-LEDGER-1',
        fee_id: 'VCH-LEDGER-1',
        amount: 3000,
      },
    ],
    audit_logs: [
      { action: 'Approved Fee Payment', target_type: 'FeePayment', target_id: 'PAY-LEDGER-1' },
      { action: 'Approved Fee Payment', target_type: 'FeePayment', target_id: 'PAY-LEDGER-2' },
      { action: 'Issued Fee Refund', target_type: 'FeePayment', target_id: 'payment-mongo-id-1' },
    ],
  };

  assert.deepEqual(reconcileFeeLedger(snapshot), []);
});

test('detects ledger balance, refund, history, and audit inconsistencies', () => {
  const findings = reconcileFeeLedger({
    fee_id: 'VCH-LEDGER-BAD',
    total_amount: 10000,
    paid_amount: 9000,
    pending_amount: 500,
    payment_history: [],
    refund_history: [],
    payments: [{
      id: 'payment-mongo-id-bad',
      fee_id: 'VCH-LEDGER-BAD',
      payment_reference: 'PAY-LEDGER-BAD',
      receipt_no: 'REC-LEDGER-BAD',
      amount: 5000,
      refunded_amount: 1000,
      status: 'Partially Refunded',
      verification_status: 'Verified',
    }],
    refunds: [{
      refund_id: 'REF-LEDGER-BAD',
      payment_id: 'payment-mongo-id-bad',
      payment_reference: 'PAY-LEDGER-BAD',
      fee_id: 'VCH-LEDGER-BAD',
      amount: 500,
    }],
    audit_logs: [],
  });

  const codes = findings.map(finding => finding.code);
  assert.ok(codes.includes('payment_refund_total_mismatch'));
  assert.ok(codes.includes('refund_audit_count_mismatch'));
  assert.ok(codes.includes('payment_audit_count_mismatch'));
  assert.ok(codes.includes('voucher_paid_total_mismatch'));
  assert.ok(codes.includes('voucher_pending_total_mismatch'));
  assert.ok(codes.includes('payment_history_mismatch'));
  assert.ok(codes.includes('refund_history_mismatch'));
});


test('fee collection reports subtract refunds on their actual issue dates', () => {
  const stats = calculateFeeCollectionStats([
    { date: '2026-11-30', amount: 1000, refunded_amount: 300 },
    { date: '2026-12-02', amount: 500, refunded_amount: 0 },
    { date: '2026-12-12', amount: 250, refunded_amount: 100 },
  ], [
    { amount: 300, created_at: new Date('2026-12-02T09:30:00.000Z') },
    { amount: 100, created_at: new Date('2026-12-12T11:15:00.000Z') },
    { amount: 50, created_at: new Date('2026-11-30T08:00:00.000Z') },
  ], new Date('2026-12-12T18:00:00.000Z'));

  assert.deepEqual(stats, {
    total_collected: 1350,
    today_collected: 150,
    monthly_collected: 350,
  });
});

test('fee collection reporting preserves refund outflows when they exceed same-day receipts', () => {
  const stats = calculateFeeCollectionStats([
    { date: '2026-12-12', amount: 200, refunded_amount: 200 },
  ], [
    { amount: 300, created_at: '2026-12-12T10:00:00.000Z' },
  ], new Date('2026-12-12T18:00:00.000Z'));

  assert.equal(stats.total_collected, 0);
  assert.equal(stats.today_collected, -100);
  assert.equal(stats.monthly_collected, -100);
});

test('fee collection reporting rejects an invalid reporting date', () => {
  assert.throws(
    () => calculateFeeCollectionStats([], [], new Date('invalid')),
    RangeError,
  );
});

test('finance collection activity records refunds on refund issue dates, including refunds against older receipts', () => {
  const activity = buildFeeCollectionActivity([
    {
      id: 'payment-november',
      date: '2026-11-30',
      amount: 1000,
      method: 'Bank Transfer',
      receipt_no: 'REC-100',
      student_id: 'std-100',
      student_name: 'Test Student',
      class_name: 'Class 8',
      fee_month: 'November',
      year: 2026,
      verification_status: 'Verified',
    },
    {
      id: 'payment-december',
      date: '2026-12-12',
      amount: 500,
      method: 'Cash',
      receipt_no: 'REC-101',
      student_id: 'std-101',
      student_name: 'Another Student',
      class_name: 'Class 9',
      fee_month: 'December',
      year: 2026,
      verification_status: 'Verified',
    },
  ], [
    {
      refund_id: 'refund-december',
      payment_id: 'payment-november',
      amount: 300,
      created_at: '2026-12-02T09:30:00.000Z',
    },
  ]);

  assert.deepEqual(activity.map(row => ({
    id: row.id,
    date: row.date,
    amount: row.amount,
    transaction_type: row.transaction_type,
    class_name: row.class_name,
  })), [
    { id: 'payment-december', date: '2026-12-12', amount: 500, transaction_type: 'payment', class_name: 'Class 9' },
    { id: 'refund-december', date: '2026-12-02', amount: -300, transaction_type: 'refund', class_name: 'Class 8' },
    { id: 'payment-november', date: '2026-11-30', amount: 1000, transaction_type: 'payment', class_name: 'Class 8' },
  ]);
  assert.equal(activity.reduce((sum, row) => sum + row.amount, 0), 1200);
});

test('finance collection activity ignores orphaned, invalid-date and non-positive refunds', () => {
  const activity = buildFeeCollectionActivity([{
    id: 'payment-1',
    date: '2026-12-12',
    amount: 100,
    method: 'Cash',
    receipt_no: 'REC-1',
    student_id: 'std-1',
    student_name: 'Student',
    class_name: 'Class 1',
    fee_month: 'December',
    year: 2026,
    verification_status: 'Verified',
  }], [
    { refund_id: 'orphan', payment_id: 'missing', amount: 10, created_at: '2026-12-12T10:00:00.000Z' },
    { refund_id: 'bad-date', payment_id: 'payment-1', amount: 10, created_at: 'invalid' },
    { refund_id: 'zero', payment_id: 'payment-1', amount: 0, created_at: '2026-12-12T10:00:00.000Z' },
  ]);

  assert.equal(activity.length, 1);
  assert.equal(activity[0].amount, 100);
});

test('reconciles counter-collected payments against their Fee voucher audit events', () => {
  const findings = reconcileFeeLedger({
    fee_id: 'VCH-COUNTER-1',
    total_amount: 5000,
    paid_amount: 2000,
    pending_amount: 3000,
    payment_history: [{ receipt_no: 'REC-COUNTER-1', amount: 2000 }],
    refund_history: [],
    payments: [{
      id: 'payment-counter-1',
      fee_id: 'VCH-COUNTER-1',
      payment_reference: 'REC-COUNTER-1',
      receipt_no: 'REC-COUNTER-1',
      amount: 2000,
      refunded_amount: 0,
      status: 'Paid',
      verification_status: 'Verified',
    }],
    refunds: [],
    audit_logs: [{
      action: 'Recorded Fee Payment',
      target_type: 'Fee',
      target_id: 'VCH-COUNTER-1',
      details: 'Amount: PKR 2000, Receipt: REC-COUNTER-1',
    }],
  });
  assert.deepEqual(findings, []);
});

test('treats vouchers with only embedded legacy payment history as a supported legacy ledger', () => {
  const findings = reconcileFeeLedger({
    fee_id: 'VCH-LEGACY-1',
    total_amount: 5000,
    paid_amount: 1500,
    pending_amount: 3500,
    payment_history: [{ receipt_no: 'REC-LEGACY-1', amount: 2000 }],
    refund_history: [{
      refund_id: 'REF-LEGACY-1',
      payment_reference: 'REC-LEGACY-1',
      amount: 500,
    }],
    payments: [],
    refunds: [],
    audit_logs: [],
  });
  assert.deepEqual(findings.map(finding => finding.code), ['legacy_fee_payment_history_only']);
});

test('flags refunds greater than the payment amount and invalid payment amounts', () => {
  const findings = reconcileFeeLedger({
    fee_id: 'VCH-OVER-REFUND',
    total_amount: 1000,
    paid_amount: 0,
    pending_amount: 1000,
    payment_history: [],
    refund_history: [],
    payments: [{
      id: 'payment-over-refund',
      fee_id: 'VCH-OVER-REFUND',
      payment_reference: 'PAY-OVER-REFUND',
      amount: 100,
      refunded_amount: 120,
      status: 'Refunded',
      verification_status: 'Verified',
      verified_at: '2026-12-01T10:00:00.000Z',
    }],
    refunds: [{
      refund_id: 'REF-OVER-REFUND',
      payment_id: 'payment-over-refund',
      payment_reference: 'PAY-OVER-REFUND',
      fee_id: 'VCH-OVER-REFUND',
      amount: 120,
    }],
    audit_logs: [{
      action: 'Issued Fee Refund',
      target_type: 'FeePayment',
      target_id: 'payment-over-refund',
    }],
  });
  const codes = findings.map(finding => finding.code);
  assert.ok(codes.includes('invalid_payment_refunded_amount'));
  assert.ok(codes.includes('refunds_exceed_payment_amount'));
});

test('reconciles payroll salary arithmetic, payment history and status', () => {
  assert.deepEqual(reconcilePayrollLedger({
    record_id: 'PAYROLL-OK',
    basic_salary: 50000,
    allowances: 5000,
    deductions: 2000,
    net_salary: 53000,
    paid_amount: 20000,
    status: 'Partially Paid',
    payment_history: [{ amount: 10000 }, { amount: 10000 }],
  }), []);

  const findings = reconcilePayrollLedger({
    record_id: 'PAYROLL-BAD',
    basic_salary: 50000,
    allowances: 5000,
    deductions: 2000,
    net_salary: 54000,
    paid_amount: 55000,
    status: 'Unpaid',
    payment_history: [{ amount: 40000 }],
  });
  const codes = findings.map(finding => finding.code);
  assert.ok(codes.includes('payroll_net_salary_mismatch'));
  assert.ok(codes.includes('payroll_overpayment'));
  assert.ok(codes.includes('payroll_payment_history_mismatch'));
  assert.ok(codes.includes('payroll_status_mismatch'));
});
