import assert from 'node:assert/strict';
import test from 'node:test';
import {
  resolveFeePaymentLifecycleStatus,
  resolveFeePaymentVerificationStatus,
} from './FeePayment.ts';

test('legacy verified payments without lifecycle status remain Paid', () => {
  const legacy = { verification_status: 'Verified' };
  assert.equal(resolveFeePaymentLifecycleStatus(legacy), 'Paid');
  assert.equal(resolveFeePaymentVerificationStatus(legacy), 'Verified');
});

test('legacy rejected payments without lifecycle status remain Rejected', () => {
  const legacy = { verification_status: 'Rejected' };
  assert.equal(resolveFeePaymentLifecycleStatus(legacy), 'Rejected');
  assert.equal(resolveFeePaymentVerificationStatus(legacy), 'Rejected');
});

test('unverified legacy records are not silently promoted to Paid', () => {
  const legacy = {};
  assert.equal(resolveFeePaymentLifecycleStatus(legacy), 'Pending Verification');
  assert.equal(resolveFeePaymentVerificationStatus(legacy), 'Pending');
});
