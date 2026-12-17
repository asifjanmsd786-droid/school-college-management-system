import test from 'node:test';
import assert from 'node:assert/strict';
import { getSmsProviderBlockMessage } from './smsNotificationService.ts';

test('simulated SMS provider is always described as not sent or delivered', () => {
  assert.match(getSmsProviderBlockMessage('simulated'), /No SMS was sent or delivered/);
});

test('unknown or unintegrated providers are never treated as a real delivery gateway', () => {
  for (const provider of ['twilio', 'vonage', 'unknown', '']) {
    assert.match(getSmsProviderBlockMessage(provider), /No supported real SMS gateway is configured/);
    assert.doesNotMatch(getSmsProviderBlockMessage(provider), /\bSMS delivered\b|\bdelivered successfully\b|\bsent successfully\b/i);
  }
});
