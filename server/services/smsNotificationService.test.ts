import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_PAYMENT_SETTINGS,
  buildSimulatedSmsResult,
  enforceUnverifiedPaymentGatewaysDisabled,
} from './smsNotificationService.ts';

test('unverified mobile-wallet gateways are disabled by default', () => {
  assert.equal(DEFAULT_PAYMENT_SETTINGS.gateways.jazzcash_enabled, false);
  assert.equal(DEFAULT_PAYMENT_SETTINGS.gateways.easypaisa_enabled, false);
  assert.equal(DEFAULT_PAYMENT_SETTINGS.gateways.raast_enabled, false);
});

test('payment settings never publish placeholder bank or mobile-wallet account details', () => {
  assert.deepEqual(DEFAULT_PAYMENT_SETTINGS.bank_accounts, []);
  assert.deepEqual(DEFAULT_PAYMENT_SETTINGS.wallets, []);
  assert.match(DEFAULT_PAYMENT_SETTINGS.policies.payment_instructions, /must configure and verify/i);
  assert.doesNotMatch(DEFAULT_PAYMENT_SETTINGS.policies.payment_instructions, /Askari Bank|Bank of Khyber/);
});

test('simulated SMS never reports delivery or a successful send', () => {
  const result = buildSimulatedSmsResult('  +923001234567  ', '2026-12-09T00:00:00.000Z');
  assert.equal(result.sent, false);
  assert.equal(result.status, 'Simulated');
  assert.equal(result.destination_phone, '+923001234567');
  assert.match(result.message, /no SMS was sent/i);
  assert.equal(result.timestamp, '2026-12-09T00:00:00.000Z');
});

test('simulated SMS result does not expose a destination when none is provided', () => {
  const result = buildSimulatedSmsResult(undefined, '2026-12-09T00:00:00.000Z');
  assert.equal(result.sent, false);
  assert.equal(result.status, 'Simulated');
  assert.equal('destination_phone' in result, false);
});

test('saved admin settings cannot turn unverified gateways back on', () => {
  const safe = enforceUnverifiedPaymentGatewaysDisabled({
    jazzcash_enabled: true,
    easypaisa_enabled: true,
    raast_enabled: true,
    mode: 'Live',
  });
  assert.deepEqual(safe, {
    jazzcash_enabled: false,
    easypaisa_enabled: false,
    raast_enabled: false,
    mode: 'Live',
  });
});
