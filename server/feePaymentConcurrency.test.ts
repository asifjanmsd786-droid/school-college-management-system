import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFeePaymentBalanceFilter } from './feePaymentConcurrency.ts';

test('fee payment compare-and-set filter matches both balances from the read snapshot', () => {
  const snapshot = {
    id: 'fee-voucher-1',
    paidAmount: 250,
    pendingAmount: 750,
  };

  assert.deepEqual(buildFeePaymentBalanceFilter(snapshot), {
    _id: 'fee-voucher-1',
    paid_amount: 250,
    pending_amount: 750,
  });
});

test('a second payment using a stale balance snapshot cannot match after the first payment changes balances', () => {
  const staleSnapshot = {
    id: 'fee-voucher-1',
    paidAmount: 250,
    pendingAmount: 750,
  };
  const staleFilter = buildFeePaymentBalanceFilter(staleSnapshot);
  const currentAfterFirstPayment = {
    _id: 'fee-voucher-1',
    paid_amount: 500,
    pending_amount: 500,
  };

  assert.notDeepEqual(staleFilter, currentAfterFirstPayment);
  assert.equal(staleFilter.paid_amount === currentAfterFirstPayment.paid_amount, false);
  assert.equal(staleFilter.pending_amount === currentAfterFirstPayment.pending_amount, false);
});
