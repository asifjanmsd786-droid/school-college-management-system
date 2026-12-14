import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyGeminiProviderError,
  getAiProviderStatus,
  valOrNa,
} from './services/aiAssistantService.ts';

test('missing school values are never replaced with invented facts', () => {
  for (const value of [null, undefined, '', '  ', 'n/a', 'undefined', 'null', 'none']) {
    assert.equal(valOrNa(value), 'Not available in database.');
  }
  assert.equal(valOrNa('Class IX'), 'Class IX');
});

test('transient Gemini provider failures are classified as retryable', () => {
  assert.equal(classifyGeminiProviderError({ status: 429, message: 'quota' }).retryable, true);
  assert.equal(classifyGeminiProviderError({ status: 503, message: 'unavailable' }).retryable, true);
  assert.equal(classifyGeminiProviderError({ message: 'request timed out' }).retryable, true);
});

test('authentication and rejected requests are not mislabeled as temporary outages', () => {
  assert.equal(classifyGeminiProviderError({ status: 401, message: 'unauthorized' }).code, 'AUTH_ERROR');
  assert.equal(classifyGeminiProviderError({ status: 400, message: 'invalid request' }).code, 'REQUEST_REJECTED');
});

test('missing Gemini configuration is reported as unavailable, never verified', () => {
  const previous = process.env.GEMINI_API_KEY;
  try {
    delete process.env.GEMINI_API_KEY;
    const status = getAiProviderStatus();
    assert.equal(status.configured, false);
    assert.equal(status.verified, false);
    assert.equal(status.available, false);
    assert.equal(status.errorCode, 'NOT_CONFIGURED');
  } finally {
    if (previous === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previous;
  }
});
