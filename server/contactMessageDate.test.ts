import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeInquiryTimestamp } from './models/ContactMessage.ts';

test('normalizes valid inquiry reply timestamps to ISO strings', () => {
  assert.equal(
    normalizeInquiryTimestamp('2026-12-13T12:30:00.000Z'),
    '2026-12-13T12:30:00.000Z'
  );
});

test('does not emit Invalid Date for malformed or missing reply timestamps', () => {
  assert.equal(normalizeInquiryTimestamp('not-a-date'), undefined);
  assert.equal(normalizeInquiryTimestamp(''), undefined);
  assert.equal(normalizeInquiryTimestamp(undefined), undefined);
});
