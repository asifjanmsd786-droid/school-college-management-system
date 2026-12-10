import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { FeeRefundModel } from './models/FeeRefund.ts';
import { summarizeRefundAdjustedCollections } from './refundAccounting.ts';

const validRefund = {
  refund_reference: 'REF-TEST-0001',
  idempotency_key: 'admin-1-request-1',
  payment_id: 'payment-object-id',
  payment_reference: 'PAY-TEST-0001',
  original_receipt_no: 'REC-TEST-0001',
  fee_id: 'VCH-TEST-0001',
  student_id: 'STU-TEST-0001',
  refund_amount: 250.5,
  currency: 'PKR',
  reason: 'Duplicate fee collection',
  requested_by_id: 'ADMIN-TEST-0001',
  requested_by_name: 'Integration Admin',
  requested_by_role: 'admin',
};

test('fee refund model accepts a valid pending refund without claiming disbursement', async () => {
  const refund = new FeeRefundModel(validRefund);
  await assert.doesNotReject(refund.validate());
  assert.equal(refund.disbursement_status, 'Not Ready');
  const prematureDisbursement = new FeeRefundModel({ ...validRefund, disbursement_status: 'Pending' });
  await assert.rejects(prematureDisbursement.validate());
  assert.equal(refund.disbursement_reference, undefined);
});

test('fee refund model rejects non-positive, non-finite, and over-precision amounts', async () => {
  for (const refund_amount of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 12.345]) {
    const refund = new FeeRefundModel({ ...validRefund, refund_amount });
    await assert.rejects(refund.validate());
  }
});

test('fee refund model requires a bounded reason and an authorized administrator role', async () => {
  await assert.rejects(new FeeRefundModel({ ...validRefund, reason: '  ' }).validate());
  await assert.rejects(new FeeRefundModel({ ...validRefund, reason: 'x'.repeat(1001) }).validate());
  await assert.rejects(new FeeRefundModel({ ...validRefund, requested_by_role: 'parent' }).validate());
});

test('refund approval requires reviewer metadata and rejection requires a reason', async () => {
  const pending = new FeeRefundModel(validRefund);
  await assert.doesNotReject(pending.validate());
  assert.equal(pending.approval_status, 'Pending');

  const incompleteApproval = new FeeRefundModel({ ...validRefund, approval_status: 'Approved' });
  await assert.rejects(incompleteApproval.validate());

  const approved = {
    approval_status: 'Approved',
    reviewed_by_id: 'ADMIN-REVIEWER-0001',
    reviewed_by_name: 'Review Admin',
    reviewed_by_role: 'admin',
    reviewed_at: new Date('2026-12-02T09:00:00.000Z'),
  };
  const rejectedWithoutReason = new FeeRefundModel({ ...validRefund, ...approved, approval_status: 'Rejected' });
  await assert.rejects(rejectedWithoutReason.validate());

  const rejected = new FeeRefundModel({ ...validRefund, ...approved, approval_status: 'Rejected', rejection_reason: 'Insufficient supporting evidence' });
  await assert.doesNotReject(rejected.validate());
});

test('completed refund disbursement requires prior approval, method, external reference, and timestamp', async () => {
  const incomplete = new FeeRefundModel({ ...validRefund, disbursement_status: 'Completed' });
  await assert.rejects(incomplete.validate());

  const complete = new FeeRefundModel({
    ...validRefund,
    approval_status: 'Approved',
    reviewed_by_id: 'ADMIN-REVIEWER-0001',
    reviewed_by_name: 'Review Admin',
    reviewed_by_role: 'admin',
    reviewed_at: new Date('2026-12-02T09:00:00.000Z'),
    disbursement_status: 'Completed',
    disbursement_method: 'Bank Transfer',
    disbursement_reference: 'BANK-RETURN-REF-001',
    disbursed_at: new Date('2026-12-02T10:00:00.000Z'),
    disbursed_by_id: 'ADMIN-DISBURSE-0001',
    disbursed_by_name: 'Disbursement Admin',
    disbursed_by_role: 'admin',
  });
  await assert.doesNotReject(complete.validate());
});

test('fee refund request identity and amount fields are immutable while disbursement can progress', () => {
  const refund = new FeeRefundModel(validRefund);
  const indexes = FeeRefundModel.schema.indexes();
  const indexNames = indexes.map(([, options]) => options.name);

  assert.equal(FeeRefundModel.schema.path('refund_amount')?.options.immutable, true);
  assert.equal(FeeRefundModel.schema.path('payment_id')?.options.immutable, true);
  assert.equal(FeeRefundModel.schema.path('reason')?.options.immutable, true);
  assert.equal(FeeRefundModel.schema.path('approval_status')?.options.immutable, undefined);
  assert.equal(FeeRefundModel.schema.path('reviewed_by_id')?.options.immutable, undefined);
  assert.equal(FeeRefundModel.schema.path('disbursement_status')?.options.immutable, undefined);
  assert.ok(indexNames.includes('fee_refund_reference_unique'));
  assert.ok(indexNames.includes('fee_refund_payment_idempotency_unique'));
  assert.ok(indexNames.includes('fee_refund_payment_history'));
  assert.ok(indexNames.includes('fee_refund_voucher_history'));
  assert.equal(refund.payment_id, validRefund.payment_id);
});


test('refund-adjusted collection analytics separates gross, approved refunds, and net', () => {
  const summary = summarizeRefundAdjustedCollections([
    { amount: 1000, refunded_amount: 250, status: 'Paid', verification_status: 'Verified', date: '2026-12-02' },
    { amount: 500, refunded_amount: 500, status: 'Refunded', verification_status: 'Verified', date: '2026-12-01' },
    { amount: 200, refunded_amount: 0, status: 'Pending Verification', date: '2026-12-02' },
  ], [
    { refund_amount: 250, approval_status: 'Approved', reviewed_at: new Date('2026-12-02T11:00:00.000Z') },
    { refund_amount: 500, approval_status: 'Approved', reviewed_at: new Date('2026-11-30T11:00:00.000Z') },
    { refund_amount: 75, approval_status: 'Pending', reviewed_at: new Date('2026-12-02T12:00:00.000Z') },
  ], '2026-12-02');

  assert.deepEqual(summary, {
    gross_collected: 1500,
    approved_refunds: 750,
    net_collected: 750,
    today_gross_collected: 1000,
    today_refunds: 250,
    today_net_collected: 750,
    monthly_gross_collected: 1500,
    monthly_refunds: 250,
    monthly_net_collected: 1250,
  });
});

test('refund-adjusted collection analytics excludes unverified payments and pending/rejected refunds', () => {
  const summary = summarizeRefundAdjustedCollections([
    { amount: 900, status: 'Paid', verification_status: 'Pending', date: '2026-12-02' },
    { amount: 300, status: 'Rejected', date: '2026-12-02' },
  ], [
    { refund_amount: 100, approval_status: 'Pending', reviewed_at: new Date('2026-12-02T11:00:00.000Z') },
    { refund_amount: 50, approval_status: 'Rejected', reviewed_at: new Date('2026-12-02T11:00:00.000Z') },
  ], '2026-12-02');

  assert.equal(summary.gross_collected, 0);
  assert.equal(summary.approved_refunds, 0);
  assert.equal(summary.net_collected, 0);
});


test('admin refund API requires independent review and transaction-backed accounting', () => {
  const routes = readFileSync(new URL('./routes.ts', import.meta.url), 'utf8');
  const model = readFileSync(new URL('./models/FeeRefund.ts', import.meta.url), 'utf8');
  assert.ok(routes.includes("router.get('/admin/refunds'"));
  assert.ok(routes.includes("router.post('/admin/refunds'"));
  assert.ok(routes.includes("router.post('/admin/refunds/:id/approve'"));
  assert.ok(routes.includes("router.post('/admin/refunds/:id/reject'"));
  assert.ok(routes.includes("router.post('/admin/refunds/:id/disburse'"));
  assert.ok(model.includes("existing.disbursement_status === 'Completed'"));
  assert.ok(model.includes('A completed refund record is immutable and cannot be updated'));
  assert.ok(model.includes("FeeRefundSchema.pre('updateOne', guardRefundQueryUpdate)"));
  assert.ok(model.includes("if (this.getOptions().upsert)"));
  assert.ok(model.includes('Fee refund upserts are not supported; create a validated refund document'));
  assert.ok(model.includes('immutableRefundFields'));
  assert.ok(model.includes('Fee refund identity, amount, and request details are immutable'));
  assert.ok(model.includes("path.split('.')[0]"));
  assert.ok(model.includes("FeeRefundSchema.pre('deleteOne', guardCompletedRefundDeletion)"));
  assert.ok(model.includes("FeeRefundSchema.pre('deleteMany', guardCompletedRefundBulkDeletion)"));
  assert.ok(model.includes("FeeRefundSchema.pre('findOneAndDelete', guardCompletedRefundDeletion)"));
  assert.ok(model.includes("FeeRefundSchema.pre('findOneAndRemove', guardCompletedRefundDeletion)"));
  assert.ok(model.includes("FeeRefundSchema.pre('bulkWrite'"));
  assert.ok(model.includes('Bulk refund writes are not supported; use validated refund lifecycle operations'));
  assert.ok(model.includes("$and: [this.getQuery(), { disbursement_status: 'Completed' }]"));
  assert.ok(model.includes("A completed refund record is immutable and cannot be deleted"));
  assert.ok(model.includes("FeeRefundSchema.pre('updateMany', rejectUnsafeBulkRefundWrite)"));
  assert.ok(model.includes("FeeRefundSchema.pre('replaceOne', rejectUnsafeBulkRefundWrite)"));
  assert.ok(routes.includes('The requester and approving reviewer cannot record the disbursement.'));
  assert.ok(routes.includes('This records an administrator-confirmed external return; it does not initiate a transfer.'));
  assert.ok(routes.includes('Requester cannot approve their own refund request.'));
  assert.ok(routes.includes("message.includes('Requester cannot approve their own refund request') ? 403"));
  const accounting = readFileSync(new URL('./refundAccounting.ts', import.meta.url), 'utf8');
  assert.ok(accounting.includes("String(pendingRefund.requested_by_id) === reviewerId"));
  assert.ok(routes.includes('Requester cannot reject their own refund request.'));
  assert.ok(routes.includes('Refund approval requires MongoDB transaction support'));
  assert.ok(routes.includes('approveRefundInTransaction(id'));
  assert.ok(routes.includes('Idempotency key was already used for a different refund request.'));
  assert.ok(routes.includes('No payment or voucher balance was changed.'));
});



test('admin refund management UI is wired to the authenticated review API', () => {
  const dashboard = readFileSync(new URL('../src/components/AdminDashboard.tsx', import.meta.url), 'utf8');
  const panel = readFileSync(new URL('../src/components/AdminRefundManagement.tsx', import.meta.url), 'utf8');
  const apiClient = readFileSync(new URL('../src/services/api.ts', import.meta.url), 'utf8');
  assert.ok(dashboard.includes("id: 'refund-management', label: 'Refund Management'"));
  assert.ok(dashboard.includes("activeSection === 'refund-management' && <AdminRefundManagement />"));
  assert.ok(panel.includes("api.getAdminRefundRequests('all')"));
  assert.ok(panel.includes("filter === 'all' ? rows : rows.filter(row => row.approval_status === filter)"));
  assert.ok(panel.includes("api.approveAdminRefund(row.id)"));
  assert.ok(panel.includes("api.rejectAdminRefund(row.id, reason)"));
  assert.ok(panel.includes('Requester cannot review their own refund request.'));
  assert.ok(panel.includes('Approval is not proof of disbursement.'));
  assert.ok(panel.includes('api.completeAdminRefundDisbursement(row.id'));
  assert.ok(panel.includes('}, []);'));
  assert.ok(panel.includes('Confirm funds returned'));
  assert.ok(panel.includes('Only after cash/bank/mobile-wallet funds have already been returned.') || panel.includes('already been returned.'));
  assert.ok(apiClient.includes("'/admin/refunds?status='"));
  assert.ok(apiClient.includes("'/admin/refunds/' + encodeURIComponent(id) + '/approve'"));
  assert.ok(apiClient.includes("'/admin/refunds/' + encodeURIComponent(id) + '/reject'"));
  assert.ok(apiClient.includes("'/admin/refunds/' + encodeURIComponent(id) + '/disburse'"));
});


test('parent and student refund history requires current database ownership', () => {
  const routes = readFileSync(new URL('./routes.ts', import.meta.url), 'utf8');
  const accessService = readFileSync(new URL('./refundHistoryAccess.ts', import.meta.url), 'utf8');
  const routeStart = routes.indexOf("router.get('/parent/refunds/history'");
  const routeEnd = routes.indexOf('// 5. Admin Payments Management', routeStart);
  assert.ok(routeStart >= 0 && routeEnd > routeStart);
  const historyRoute = routes.slice(routeStart, routeEnd);

  assert.ok(historyRoute.includes("res.setHeader('Cache-Control', 'no-store')"));
  assert.ok(historyRoute.includes('getCurrentLinkedStudentIdsForParent(user)'));
  assert.ok(historyRoute.includes("{ user_id: user.id }"));
  assert.ok(historyRoute.includes("{ user_id: { $in: [null, ''] }, email: user.email.toLowerCase() }"));
  assert.ok(historyRoute.includes("FeeRefundModel.find({ student_id: { $in: studentIds } })"));
  assert.ok(historyRoute.includes("return res.status(403).json({ error: 'Access denied: Refund history is available only to parents and students.' })"));

  assert.ok(accessService.includes('export async function getCurrentLinkedStudentIdsForParent'));
  assert.ok(accessService.includes('UserModel.findOne({'));
  assert.ok(accessService.includes("role: 'parent'"));
  assert.ok(accessService.includes("status: 'active'"));
  assert.ok(accessService.includes('StudentModel.find({'));
  assert.ok(accessService.includes('parent_user_id: { $in: ownerIds }'));
  assert.doesNotMatch(accessService, /ParentModel\.findOne/);
  assert.ok(accessService.includes('StudentModel.find({ parent_user_id: user.id })'));
  assert.ok(accessService.includes('parentDoc.linked_students'));
  assert.ok(!accessService.includes('user.linked_id'));
  assert.ok(!accessService.includes('user.linked_student_ids'));
  assert.ok(routes.includes("import { getCurrentLinkedStudentIdsForParent } from './refundHistoryAccess.ts'"));
});
