import assert from 'node:assert/strict';
import test from 'node:test';
import { detectInquiryIntent } from './inquiryIntent.ts';

test('attendance request in message overrides an old fee-related subject', () => {
  assert.deepEqual(
    detectInquiryIntent('Fee Structure & Concession', 'Send me attandance complete record'),
    { intent: 'attendance_inquiry', isFeeInquiry: false }
  );
});

test('attendance spelling variants and common attendance terms are recognized', () => {
  for (const message of [
    'Please share attendance record',
    'Send attandance complete record',
    'Show attendence report',
    'When was my child absent?',
    'Please share late arrival details',
  ]) {
    assert.equal(detectInquiryIntent('General Inquiry', message).intent, 'attendance_inquiry');
  }
});

test('a real fee request remains a fee inquiry', () => {
  assert.deepEqual(
    detectInquiryIntent('Fee Structure & Concession', 'Please send current fee voucher and balance'),
    { intent: 'fee_inquiry', isFeeInquiry: true }
  );
});
