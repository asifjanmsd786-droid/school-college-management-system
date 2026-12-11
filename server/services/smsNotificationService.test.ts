import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_PAYMENT_SETTINGS,
  buildSimulatedSmsResult,
  enforceUnverifiedPaymentGatewaysDisabled,
  sanitizeConfiguredBankAccounts,
  sanitizePaymentInstructions,
  validateBankDepositSettings,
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

test('legacy fabricated payment instructions are replaced but owner-written instructions are retained', () => {
  assert.equal(
    sanitizePaymentInstructions('Please deposit the fee into our official Askari Bank or Bank of Khyber account. After deposit, upload or submit the deposit slip / transaction ID via this portal. Your receipt will be verified and stamped within 24 business hours.'),
    DEFAULT_PAYMENT_SETTINGS.policies.payment_instructions
  );
  assert.equal(sanitizePaymentInstructions('Visit the accounts office for verified payment instructions.'), 'Visit the accounts office for verified payment instructions.');
});

test('bank deposits are blocked until an active official account is configured', () => {
  assert.deepEqual(validateBankDepositSettings({ bank_accounts: [] }, 'Example Bank'), {
    status: 503,
    error: 'Bank deposit submissions are unavailable until the school configures an active official collection account.',
  });
  assert.deepEqual(validateBankDepositSettings({
    bank_accounts: [{ bank_name: 'Example Bank', active: false }],
  }, 'Example Bank')?.status, 503);
});

test('bank deposit submissions must select an active configured bank or explicit transfer option', () => {
  const settings = { bank_accounts: [{ bank_name: 'Example Bank', active: true }] };
  assert.equal(validateBankDepositSettings(settings, '')?.status, 400);
  assert.equal(validateBankDepositSettings(settings, 'Unknown Bank')?.status, 400);
  assert.equal(validateBankDepositSettings(settings, 'Example Bank'), null);
  assert.equal(validateBankDepositSettings(settings, 'Other Bank / Online Transfer'), null);
});

test('legacy placeholder bank accounts are filtered while complete owner-configured accounts remain', () => {
  const safe = sanitizeConfiguredBankAccounts([
    {
      bank_name: 'Askari Bank Limited',
      account_title: 'Shawan School & College Paharpur',
      account_number: '0142100897654',
      iban: 'PK45ASCM0142100897654001',
      branch: 'Paharpur Branch',
      active: true,
    },
    {
      bank_name: 'Example Bank',
      account_title: 'School Collection Account',
      account_number: '1234567890',
      iban: 'PK00EXMP1234567890123456',
      branch: 'Paharpur Branch',
      active: true,
    },
    {
      bank_name: 'Example Bank',
      account_title: 'Legacy Placeholder Number',
      account_number: '0142100897654',
      iban: 'PK00EXMP1234567890123456',
      branch: 'Paharpur Branch',
      active: true,
    },
    {
      bank_name: 'Example Bank',
      account_title: 'Invalid Account',
      account_number: '9999999999',
      iban: 'NOT-A-VALID-IBAN',
      branch: 'Paharpur Branch',
      active: true,
    },
  ]);
  assert.deepEqual(safe, [{
    bank_name: 'Example Bank',
    account_title: 'School Collection Account',
    account_number: '1234567890',
    iban: 'PK00EXMP1234567890123456',
    branch: 'Paharpur Branch',
    active: true,
  }]);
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
    mode: 'Sandbox',
  });
});
