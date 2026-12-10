import assert from 'node:assert/strict';
import test from 'node:test';
import { FeePaymentModel } from './FeePayment.ts';

test('fee payment schema supports an explicit simulated SMS status', () => {
  const smsStatusPath = FeePaymentModel.schema.path('sms_status') as any;
  assert.ok(smsStatusPath.enumValues.includes('Simulated'));
});
