import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSimulatedSmsResult, DEFAULT_PAYMENT_SETTINGS } from './smsNotificationService.ts';

test('default payment gateways remain disabled until verified provider credentials are configured', () => {
  assert.equal(DEFAULT_PAYMENT_SETTINGS.gateways.jazzcash_enabled, false);
  assert.equal(DEFAULT_PAYMENT_SETTINGS.gateways.easypaisa_enabled, false);
  assert.equal(DEFAULT_PAYMENT_SETTINGS.gateways.raast_enabled, false);
});

test('simulated SMS result never claims a message was sent or delivered', () => {
  const result = buildSimulatedSmsResult('+92 300 0000000', '2026-12-10T00:00:00.000Z', 'Payment received');
  assert.equal(result.sent, false);
  assert.equal(result.status, 'Simulated');
  assert.match(result.message, /no SMS was sent/i);
  assert.match(result.message, /Payment received/);
  assert.equal(result.destination_phone, '+92 300 0000000');
  assert.equal(result.timestamp, '2026-12-10T00:00:00.000Z');
});
