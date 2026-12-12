import express, { type Response } from 'express';
import mongoose from 'mongoose';
import { authenticateToken, requireRole, type AuthenticatedRequest } from './auth.ts';
import { ExpenseModel, PayrollModel, AuditLogModel, FeeModel, FeePaymentModel, FeeRefundModel, TeacherModel } from './models/index.ts';
import { buildFeeCollectionActivity, calculatePayrollNet, getPayrollStatus, isValidIsoDate, isValidPaymentIdempotencyKey, reconcilePayrollLedger } from './financeUtils.ts';
import { reconcileFeeLedger } from './feeLedgerReconciliation.ts';

export const financeRouter = express.Router();
financeRouter.use(authenticateToken, requireRole(['super_admin', 'admin']));

function dbReady(res: Response): boolean {
  if (mongoose.connection.readyState === 1) return true;
  res.status(503).json({ error: 'Finance service is temporarily unavailable because the database is offline. No changes were saved.' });
  return false;
}

function audit(req: AuthenticatedRequest, action: string, targetType: string, targetId: string, details: string) {
  return AuditLogModel.create({
    user_id: req.user?.id || 'unknown',
    user_name: req.user?.name || 'Administrator',
    user_role: req.user?.role || 'admin',
    action,
    target_type: targetType,
    target_id: targetId,
    details,
    timestamp: new Date().toISOString(),
  });
}

function cleanText(value: unknown, max = 160): string {
  return String(value ?? '').trim().slice(0, max);
}

financeRouter.get('/expenses', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  try {
    const filter: Record<string, any> = {};
    const from = cleanText(req.query.from, 32);
    const to = cleanText(req.query.to, 32);
    if ((from && !isValidIsoDate(from)) || (to && !isValidIsoDate(to))) {
      return res.status(400).json({ error: 'Expense date filters must use real calendar dates in YYYY-MM-DD format.' });
    }
    if (from && to && from > to) {
      return res.status(400).json({ error: 'Expense start date cannot be later than the end date.' });
    }
    if (from || to) {
      filter.expense_date = {};
      if (from) filter.expense_date.$gte = from;
      if (to) filter.expense_date.$lte = to;
    }
    if (req.query.category) filter.category = cleanText(req.query.category, 40);
    const rows = await ExpenseModel.find(filter).sort({ expense_date: -1, created_at: -1 }).limit(2000).lean();
    return res.json(rows.map(row => ({ ...row, id: row.record_id })));
  } catch {
    return res.status(500).json({ error: 'Unable to load expense records.' });
  }
});


/**
 * Read-only financial ledger reconciliation. It compares voucher balances,
 * authoritative verified payment/refund records, embedded histories and audit events.
 */
financeRouter.get('/reconciliation', async (_req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  try {
    const [fees, payments, refunds, auditLogs, expenses, payroll] = await Promise.all([
      FeeModel.find({}).select('voucher_id _id total_amount paid_amount pending_amount payment_history refund_history').lean(),
      FeePaymentModel.find({}).select('_id fee_id payment_reference receipt_no amount refunded_amount status verification_status verified_at').lean(),
      FeeRefundModel.find({}).select('refund_id payment_id payment_reference fee_id amount').lean(),
      AuditLogModel.find({
        action: { $in: ['Approved Fee Payment', 'Issued Fee Refund', 'Recorded Fee Payment'] },
        target_type: { $in: ['FeePayment', 'Fee'] },
      }).select('action target_type target_id details').lean(),
      ExpenseModel.find({}).select('amount category').lean(),
      PayrollModel.find({}).select('record_id basic_salary allowances deductions net_salary paid_amount status payment_date payment_history').lean(),
    ]);

    const feeIds = new Set(fees.flatMap(fee => [String(fee.voucher_id || ''), String(fee._id)]));
    const paymentById = new Map(payments.map(payment => [String(payment._id), payment]));
    const findings = fees.flatMap(fee => {
      const feeId = String(fee.voucher_id || fee._id);
      const acceptedIds = new Set([feeId, String(fee._id)]);
      const feePayments = payments.filter(payment => acceptedIds.has(String(payment.fee_id)));
      const feePaymentIds = new Set(feePayments.map(payment => String(payment._id)));
      const feeRefunds = refunds.filter(refund =>
        acceptedIds.has(String(refund.fee_id)) || feePaymentIds.has(String(refund.payment_id)),
      );
      const feePaymentReferences = new Set(feePayments.map(payment => String(payment.payment_reference || '')));
      const feeAuditLogs = auditLogs.filter(log =>
        (log.target_type === 'Fee' && String(log.target_id || '') === feeId) ||
        (log.target_type === 'FeePayment' && feePaymentReferences.has(String(log.target_id || ''))) ||
        (log.target_type === 'FeePayment' && feePaymentIds.has(String(log.target_id || ''))),
      );
      const normalizedPayments = feePayments.map(payment => ({
        id: String(payment._id),
        fee_id: feeId,
        payment_reference: String(payment.payment_reference || ''),
        receipt_no: String(payment.receipt_no || ''),
        amount: Number(payment.amount),
        refunded_amount: Number(payment.refunded_amount || 0),
        status: String(payment.status || ''),
        verification_status: String(payment.verification_status || ''),
        ...(payment.verified_at ? { verified_at: String(payment.verified_at) } : {}),
      }));
      const normalizedRefunds = feeRefunds.map(refund => ({
        refund_id: String(refund.refund_id || ''),
        payment_id: String(refund.payment_id || ''),
        payment_reference: String(refund.payment_reference || ''),
        fee_id: feeId,
        amount: Number(refund.amount),
      }));
      return reconcileFeeLedger({
        fee_id: feeId,
        total_amount: Number(fee.total_amount || 0),
        paid_amount: Number(fee.paid_amount || 0),
        pending_amount: Number(fee.pending_amount || 0),
        payment_history: (fee.payment_history || []).map((entry: { receipt_no?: string; amount?: number }) => ({
          receipt_no: String(entry.receipt_no || ''),
          amount: Number(entry.amount || 0),
        })),
        refund_history: (fee.refund_history || []).map((entry: { refund_id?: string; payment_reference?: string; amount?: number }) => ({
          refund_id: String(entry.refund_id || ''),
          payment_reference: String(entry.payment_reference || ''),
          amount: Number(entry.amount || 0),
        })),
        payments: normalizedPayments,
        refunds: normalizedRefunds,
        audit_logs: feeAuditLogs.map(log => ({
          action: String(log.action || ''),
          target_type: String(log.target_type || ''),
          target_id: String(log.target_id || ''),
          details: String(log.details || ''),
        })),
      }).map(finding => ({ ...finding, fee_id: feeId }));
    });

    const orphanPayments = payments.filter(payment => !feeIds.has(String(payment.fee_id)));
    for (const payment of orphanPayments) {
      findings.push({
        fee_id: String(payment.fee_id || ''),
        code: 'orphan_payment_record',
        severity: 'error',
        message: `Payment ${payment.payment_reference} references a fee voucher that does not exist.`,
      });
    }

    const orphanRefunds = refunds.filter(refund => {
      const payment = paymentById.get(String(refund.payment_id));
      return !payment || !feeIds.has(String(refund.fee_id)) || payment.fee_id !== refund.fee_id;
    });
    for (const refund of orphanRefunds) {
      findings.push({
        fee_id: String(refund.fee_id || ''),
        code: 'orphan_refund_record',
        severity: 'error',
        message: `Refund ${refund.refund_id} does not consistently link to an existing payment and fee voucher.`,
      });
    }

    const payrollFindings = payroll.flatMap(record =>
      reconcilePayrollLedger({
        record_id: String(record.record_id || ''),
        basic_salary: Number(record.basic_salary || 0),
        allowances: Number(record.allowances || 0),
        deductions: Number(record.deductions || 0),
        net_salary: Number(record.net_salary || 0),
        paid_amount: Number(record.paid_amount || 0),
        status: String(record.status || ''),
        payment_history: (record.payment_history || []).map((payment: { amount?: number }) => ({
          amount: Number(payment.amount),
        })),
      }).map(finding => ({
        fee_id: `Payroll:${String(record.record_id || '')}`,
        ...finding,
      })),
    );
    findings.push(...payrollFindings);

    const roundMoney = (value: number) => Number(value.toFixed(2));
    const verifiedPayments = payments.filter(payment =>
      payment.verification_status === 'Verified' &&
      ['Paid', 'Partially Refunded', 'Refunded'].includes(payment.status),
    );
    const verifiedPaymentIds = new Set(verifiedPayments.map(payment => String(payment._id)));
    const verifiedRefunds = refunds.filter(refund => verifiedPaymentIds.has(String(refund.payment_id)));
    const billed = fees.reduce((sum, fee) => sum + Number(fee.total_amount || 0), 0);
    const voucherPaid = fees.reduce((sum, fee) => sum + Number(fee.paid_amount || 0), 0);
    const voucherPending = fees.reduce((sum, fee) => sum + Number(fee.pending_amount || 0), 0);
    const feesWithLedgerPayments = new Set(payments.map(payment => String(payment.fee_id)));
    const legacyOnlyFees = fees.filter(fee =>
      !feesWithLedgerPayments.has(String(fee.voucher_id || fee._id)) &&
      !feesWithLedgerPayments.has(String(fee._id)) &&
      Array.isArray(fee.payment_history) &&
      fee.payment_history.length > 0,
    );
    const legacyEmbeddedNet = legacyOnlyFees.reduce((sum, fee) =>
      sum +
      (fee.payment_history || []).reduce((paymentSum: number, entry: { amount?: number }) => paymentSum + Number(entry.amount || 0), 0) -
      (fee.refund_history || []).reduce((refundSum: number, entry: { amount?: number }) => refundSum + Number(entry.amount || 0), 0),
    0);
    const grossCollections = verifiedPayments.reduce((sum, payment) => sum + Number(payment.amount || 0), 0);
    const refundTotal = verifiedRefunds.reduce((sum, refund) => sum + Number(refund.amount || 0), 0);
    const ledgerNetCollections = grossCollections - refundTotal;
    const expenseTotal = expenses.reduce((sum, expense) => sum + Number(expense.amount || 0), 0);
    const operatingExpenses = expenses
      .filter(expense => expense.category !== 'Salaries')
      .reduce((sum, expense) => sum + Number(expense.amount || 0), 0);
    const payrollNetCommitted = payroll.reduce((sum, record) => sum + Number(record.net_salary || 0), 0);
    const payrollOutstanding = payroll.reduce((sum, record) =>
      sum + Math.max(0, Number(record.net_salary || 0) - Number(record.paid_amount || 0)),
    0);
    const payrollPaid = payroll.reduce((sum, record) => {
      const history = Array.isArray(record.payment_history) ? record.payment_history : [];
      const paid = history.length > 0
        ? history.reduce((paymentSum: number, payment: { amount?: number }) => paymentSum + Number(payment.amount || 0), 0)
        : Number(record.paid_amount || 0);
      return sum + paid;
    }, 0);
    const errors = findings.filter(finding => finding.severity === 'error').length;
    const warnings = findings.filter(finding => finding.severity === 'warning').length;

    return res.json({
      generated_at: new Date().toISOString(),
      summary: {
        fee_vouchers: fees.length,
        total_billed: roundMoney(billed),
        voucher_paid_amount: roundMoney(voucherPaid),
        voucher_pending_amount: roundMoney(voucherPending),
        legacy_only_vouchers: legacyOnlyFees.length,
        legacy_embedded_net: roundMoney(legacyEmbeddedNet),
        verified_payments: verifiedPayments.length,
        verified_payment_gross: roundMoney(grossCollections),
        verified_refunds: verifiedRefunds.length,
        verified_refund_total: roundMoney(refundTotal),
        verified_ledger_net: roundMoney(ledgerNetCollections),
        voucher_vs_ledger_difference: roundMoney(voucherPaid - ledgerNetCollections),
        expenses: expenses.length,
        expense_total: roundMoney(expenseTotal),
        operating_expenses: roundMoney(operatingExpenses),
        payroll_records: payroll.length,
        payroll_net_committed: roundMoney(payrollNetCommitted),
        payroll_outstanding: roundMoney(payrollOutstanding),
        payroll_paid: roundMoney(payrollPaid),
        cash_outflow: roundMoney(operatingExpenses + payrollPaid),
        cash_position: roundMoney(ledgerNetCollections - operatingExpenses - payrollPaid),
        pending_verification_payments: payments.filter(payment => payment.verification_status === 'Pending').length,
        rejected_payments: payments.filter(payment => payment.verification_status === 'Rejected').length,
      },
      findings: findings.slice(0, 500),
      findings_truncated: findings.length > 500,
      finding_counts: { errors, warnings, total: findings.length },
    });
  } catch {
    return res.status(500).json({ error: 'Unable to reconcile the financial ledger.' });
  }
});

financeRouter.get('/collections', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  try {
    const filter: Record<string, any> = {
      status: { $in: ['Paid', 'Partially Refunded', 'Refunded'] },
      verification_status: 'Verified',
    };
    const month = cleanText(req.query.month, 7);
    let refundDateFilter: Record<string, Date> | undefined;
    if (month) {
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
        return res.status(400).json({ error: 'Month must use YYYY-MM format.' });
      }
      const [year, monthNumber] = month.split('-').map(Number);
      const monthStart = new Date(Date.UTC(year, monthNumber - 1, 1));
      const nextMonthStart = new Date(Date.UTC(year, monthNumber, 1));
      const nextMonthKey = nextMonthStart.toISOString().slice(0, 10);
      refundDateFilter = { $gte: monthStart, $lt: nextMonthStart };
      const refundsInMonth = await FeeRefundModel.find({ created_at: refundDateFilter })
        .select('payment_id')
        .lean();
      const refundedPaymentIds = refundsInMonth.map(refund => refund.payment_id);
      filter.$or = [
        { date: { $gte: `${month}-01`, $lt: nextMonthKey } },
        { _id: { $in: refundedPaymentIds } },
      ];
    }
    if (req.query.class_name) filter.class_name = cleanText(req.query.class_name, 100);

    const rows = await FeePaymentModel.find(filter)
      .sort({ date: -1, created_at: -1 })
      .limit(5000)
      .lean();
    const paymentIds = rows.map(row => String(row._id));
    const refundFilter: Record<string, unknown> = { payment_id: { $in: paymentIds } };
    if (refundDateFilter) refundFilter.created_at = refundDateFilter;
    const refunds = paymentIds.length
      ? await FeeRefundModel.find(refundFilter).sort({ created_at: -1 }).lean()
      : [];

    const activity = buildFeeCollectionActivity(
      rows.map(row => ({
        id: String(row._id),
        date: String(row.date || ''),
        amount: Number(row.amount || 0),
        method: String(row.method || ''),
        receipt_no: String(row.receipt_no || ''),
        student_id: String(row.student_id || ''),
        student_name: String(row.student_name || ''),
        class_name: String(row.class_name || ''),
        fee_month: String(row.fee_month || ''),
        year: typeof row.year === 'number' ? row.year : null,
        verification_status: 'Verified' as const,
      })),
      refunds.map(refund => ({
        refund_id: refund.refund_id,
        payment_id: refund.payment_id,
        amount: Number(refund.amount || 0),
        created_at: refund.created_at,
      })),
    );
    return res.json(activity);
  } catch {
    return res.status(500).json({ error: 'Unable to load verified fee collections.' });
  }
});

financeRouter.post('/expenses', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  try {
    const title = cleanText(req.body?.title);
    const category = cleanText(req.body?.category, 40);
    const amount = Number(req.body?.amount);
    const roundedAmount = Number.isFinite(amount) ? Number(amount.toFixed(2)) : Number.NaN;
    const expenseDate = cleanText(req.body?.expense_date, 10);
    const allowedCategories = ['Utilities', 'Salaries', 'Maintenance', 'Supplies', 'Transport', 'Events', 'Other'];
    const allowedMethods = ['Cash', 'Bank Transfer', 'Cheque', 'JazzCash', 'Easypaisa', 'Other'];
    const method = cleanText(req.body?.payment_method || 'Cash', 30);
    if (!title || !allowedCategories.includes(category) || !Number.isFinite(roundedAmount) || roundedAmount < 0.01 || !isValidIsoDate(expenseDate) || !allowedMethods.includes(method)) {
      return res.status(400).json({ error: 'Provide a valid title, category, amount of at least PKR 0.01, date and payment method.' });
    }
    const now = new Date().toISOString();
    const recordId = `exp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const row = await ExpenseModel.create({
      record_id: recordId, title, category, amount: roundedAmount, expense_date: expenseDate,
      payment_method: method, reference: cleanText(req.body?.reference, 100), notes: cleanText(req.body?.notes, 1000),
      created_by: req.user?.id || 'unknown', created_by_name: req.user?.name || 'Administrator',
      created_at: now, updated_at: now,
    });
    await audit(req, 'FINANCE_EXPENSE_CREATED', 'Expense', recordId, `Created ${category} expense: PKR ${amount}`);
    return res.status(201).json({ ...row.toObject(), id: recordId });
  } catch (err: any) {
    return res.status(500).json({ error: err?.code === 11000 ? 'Duplicate expense record.' : 'Unable to save expense record.' });
  }
});

financeRouter.put('/expenses/:id', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  try {
    const updates: Record<string, any> = {};
    if (req.body?.title !== undefined) updates.title = cleanText(req.body.title);
    if (req.body?.category !== undefined) updates.category = cleanText(req.body.category, 40);
    if (req.body?.amount !== undefined) {
      const rawAmount = Number(req.body.amount);
      updates.amount = Number.isFinite(rawAmount) ? Number(rawAmount.toFixed(2)) : Number.NaN;
    }
    if (req.body?.expense_date !== undefined) updates.expense_date = cleanText(req.body.expense_date, 10);
    if (req.body?.payment_method !== undefined) updates.payment_method = cleanText(req.body.payment_method, 30);
    if (req.body?.reference !== undefined) updates.reference = cleanText(req.body.reference, 100);
    if (req.body?.notes !== undefined) updates.notes = cleanText(req.body.notes, 1000);
    const allowedCategories = ['Utilities', 'Salaries', 'Maintenance', 'Supplies', 'Transport', 'Events', 'Other'];
    const allowedMethods = ['Cash', 'Bank Transfer', 'Cheque', 'JazzCash', 'Easypaisa', 'Other'];
    if (updates.title !== undefined && !updates.title) return res.status(400).json({ error: 'Expense title cannot be empty.' });
    if (updates.category !== undefined && !allowedCategories.includes(updates.category)) return res.status(400).json({ error: 'Choose a supported expense category.' });
    if (updates.payment_method !== undefined && !allowedMethods.includes(updates.payment_method)) return res.status(400).json({ error: 'Choose a supported payment method.' });
    if (updates.amount !== undefined && (!Number.isFinite(updates.amount) || updates.amount < 0.01)) return res.status(400).json({ error: 'Expense amount must be at least PKR 0.01.' });
    if (updates.expense_date !== undefined && !isValidIsoDate(updates.expense_date)) return res.status(400).json({ error: 'Expense date must use a real calendar date in YYYY-MM-DD format.' });
    updates.updated_at = new Date().toISOString();
    const row = await ExpenseModel.findOneAndUpdate({ record_id: req.params.id }, { $set: updates }, { returnDocument: 'after', runValidators: true }).lean();
    if (!row) return res.status(404).json({ error: 'Expense record not found.' });
    await audit(req, 'FINANCE_EXPENSE_UPDATED', 'Expense', req.params.id, 'Updated expense record.');
    return res.json({ ...row, id: row.record_id });
  } catch {
    return res.status(400).json({ error: 'Unable to update expense. Check the supplied values.' });
  }
});

financeRouter.delete('/expenses/:id', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  try {
    const row = await ExpenseModel.findOneAndDelete({ record_id: req.params.id }).lean();
    if (!row) return res.status(404).json({ error: 'Expense record not found.' });
    await audit(req, 'FINANCE_EXPENSE_DELETED', 'Expense', req.params.id, `Deleted expense record ${row.title} for PKR ${row.amount}.`);
    return res.json({ success: true, message: 'Expense record deleted.' });
  } catch {
    return res.status(500).json({ error: 'Unable to delete expense record.' });
  }
});

financeRouter.get('/payroll', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  try {
    const filter: Record<string, any> = {};
    const year = cleanText(req.query.year, 8);
    const month = cleanText(req.query.month, 4);
    const status = cleanText(req.query.status, 30);
    if (year && (!/^\d{4}$/.test(year) || Number(year) < 2020 || Number(year) > 2100)) {
      return res.status(400).json({ error: 'Payroll year must be a four-digit year between 2020 and 2100.' });
    }
    if (month && !/^(0?[1-9]|1[0-2])$/.test(month)) {
      return res.status(400).json({ error: 'Payroll month must be between 1 and 12.' });
    }
    if (status && !['Unpaid', 'Partially Paid', 'Paid'].includes(status)) {
      return res.status(400).json({ error: 'Choose a supported payroll status.' });
    }
    if (year) filter.salary_year = Number(year);
    if (month) filter.salary_month = Number(month);
    if (status) filter.status = status;
    const rows = await PayrollModel.find(filter).sort({ salary_year: -1, salary_month: -1, staff_name: 1 }).limit(2000).lean();
    return res.json(rows.map(row => ({ ...row, id: row.record_id })));
  } catch {
    return res.status(500).json({ error: 'Unable to load payroll records.' });
  }
});

financeRouter.post('/payroll', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  try {
    const staffId = cleanText(req.body?.staff_id, 100);
    const staffName = cleanText(req.body?.staff_name, 120);
    const designation = cleanText(req.body?.designation, 100);
    const month = Number(req.body?.salary_month);
    const year = Number(req.body?.salary_year);
    const basic = Number(req.body?.basic_salary);
    const allowances = Number(req.body?.allowances || 0);
    const deductions = Number(req.body?.deductions || 0);
    if (!staffId || !staffName || !designation || !Number.isInteger(month) || month < 1 || month > 12 || !Number.isInteger(year) || year < 2020 || year > 2100 ||
      ![basic, allowances, deductions].every(Number.isFinite) || basic < 0 || allowances < 0 || deductions < 0 || deductions > basic + allowances) {
      return res.status(400).json({ error: 'Provide valid staff details, salary period and non-negative salary amounts. Deductions cannot exceed gross salary.' });
    }
    const staffClauses: Record<string, any>[] = [{ record_id: staffId }];
    if (mongoose.Types.ObjectId.isValid(staffId) && /^[a-fA-F0-9]{24}$/.test(staffId)) {
      staffClauses.push({ _id: new mongoose.Types.ObjectId(staffId) });
    }
    const staffDoc = await TeacherModel.findOne({ $or: staffClauses }).lean();
    if (!staffDoc) return res.status(404).json({ error: 'Select an existing staff member from the staff directory.' });
    if (staffDoc.status !== 'Active') return res.status(400).json({ error: 'Payroll can only be created for active staff members.' });
    const authoritativeStaffName = String(staffDoc.name || staffName);
    const authoritativeDesignation = String(staffDoc.subject || designation);
    const now = new Date().toISOString();
    const recordId = `pay_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const net = calculatePayrollNet({ basicSalary: basic, allowances, deductions });
    const row = await PayrollModel.create({
      record_id: recordId, staff_id: staffId, staff_name: authoritativeStaffName, designation: authoritativeDesignation, salary_month: month, salary_year: year,
      basic_salary: basic, allowances, deductions, net_salary: net, paid_amount: 0, status: 'Unpaid',
      notes: cleanText(req.body?.notes, 1000), created_by: req.user?.id || 'unknown', created_at: now, updated_at: now,
    });
    await audit(req, 'PAYROLL_RECORD_CREATED', 'Payroll', recordId, `Created payroll for ${authoritativeStaffName}: PKR ${net}`);
    return res.status(201).json({ ...row.toObject(), id: recordId });
  } catch (err: any) {
    if (err?.code === 11000) return res.status(409).json({ error: 'A salary record already exists for this staff member and month.' });
    return res.status(500).json({ error: 'Unable to create payroll record.' });
  }
});

financeRouter.post('/payroll/:id/payment', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  try {
    const amount = Number(req.body?.amount);
    const roundedAmount = Number.isFinite(amount) ? Number(amount.toFixed(2)) : Number.NaN;
    const paymentDate = cleanText(req.body?.payment_date, 10);
    const method = cleanText(req.body?.payment_method, 30);
    const idempotencyKey = cleanText(req.body?.idempotency_key, 100);
    const methods = ['Cash', 'Bank Transfer', 'Cheque', 'JazzCash', 'Easypaisa', 'Other'];
    if (!Number.isFinite(roundedAmount) || roundedAmount < 0.01 || !isValidIsoDate(paymentDate) || !methods.includes(method) ||
      !isValidPaymentIdempotencyKey(idempotencyKey)) {
      return res.status(400).json({ error: 'Provide a payment amount of at least PKR 0.01, valid date, payment method and unique payment request key.' });
    }
    const existing = await PayrollModel.findOne({ record_id: req.params.id });
    if (!existing) return res.status(404).json({ error: 'Payroll record not found.' });
    const alreadyRecorded = existing.payment_history?.some((payment: any) => payment.idempotency_key === idempotencyKey);
    if (alreadyRecorded) return res.status(409).json({ error: 'This payment request was already recorded. Refresh payroll; do not submit it again.' });
    const previousPaid = Number(existing.paid_amount || 0);
    const remaining = Number(existing.net_salary || 0) - previousPaid;
    if (roundedAmount > remaining) return res.status(400).json({ error: 'Payment exceeds the remaining salary balance.' });
    const nextPaid = Number((previousPaid + roundedAmount).toFixed(2));
    const now = new Date().toISOString();
    const updated = await PayrollModel.findOneAndUpdate(
      {
        record_id: req.params.id,
        paid_amount: previousPaid,
        net_salary: existing.net_salary,
        payment_history: { $not: { $elemMatch: { idempotency_key: idempotencyKey } } },
      },
      {
        $inc: { paid_amount: roundedAmount },
        $push: { payment_history: { amount: roundedAmount, payment_date: paymentDate, payment_method: method, recorded_by: req.user?.id || 'unknown', recorded_at: now, idempotency_key: idempotencyKey } },
        $set: { payment_date: paymentDate, payment_method: method, status: getPayrollStatus(Number(existing.net_salary), nextPaid), updated_at: now },
      },
      { returnDocument: 'after', runValidators: true }
    );
    if (!updated) {
      const latest = await PayrollModel.findOne({ record_id: req.params.id }).select('payment_history').lean();
      const alreadyRecorded = latest?.payment_history?.some((payment: any) => payment.idempotency_key === idempotencyKey);
      if (alreadyRecorded) return res.status(409).json({ error: 'This payment request was already recorded. Refresh payroll; do not submit it again.' });
      return res.status(409).json({ error: 'This salary record changed during payment. Refresh the payroll and retry with a new payment request.' });
    }
    await audit(req, 'PAYROLL_PAYMENT_RECORDED', 'Payroll', updated.record_id, `Recorded PKR ${roundedAmount} for ${updated.staff_name}; total paid PKR ${updated.paid_amount}.`);
    return res.json({ ...updated.toObject(), id: updated.record_id });
  } catch {
    return res.status(500).json({ error: 'Unable to record salary payment.' });
  }
});
