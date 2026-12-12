import test from 'node:test';
import assert from 'node:assert/strict';
import { canTrackInquiry, createInquiryReference, isSecureInquiryReference } from './contactTrackerSecurity.ts';

test('new inquiry references use cryptographically secure 128-bit tokens', () => {
  const first = createInquiryReference(new Date('2026-06-01T00:00:00.000Z'));
  const second = createInquiryReference(new Date('2026-06-01T00:00:00.000Z'));
  assert.match(first, /^INQ-2026-[A-F0-9]{32}$/);
  assert.notEqual(first, second);
  assert.equal(isSecureInquiryReference(first), true);
  assert.equal(isSecureInquiryReference('INQ-2026-1234'), false);
});

test('email-backed inquiries require the exact submission email', () => {
  const identity = {
    referenceNo: 'INQ-2026-1234',
    storedEmail: 'Parent@Example.com',
  };
  assert.equal(canTrackInquiry({ ...identity, suppliedEmail: 'parent@example.com' }), true);
  assert.equal(canTrackInquiry({ ...identity, suppliedEmail: 'other@example.com' }), false);
  assert.equal(canTrackInquiry({ ...identity, suppliedEmail: '' }), false);
  assert.equal(canTrackInquiry(identity), false);
});

test('legacy inquiries without email cannot be tracked using guessable references', () => {
  assert.equal(canTrackInquiry({ referenceNo: 'INQ-2026-1234' }), false);
  assert.equal(canTrackInquiry({ referenceNo: 'msg_1730000000000_1234' }), false);
});

test('new no-email inquiries remain trackable using their unguessable reference', () => {
  assert.equal(
    canTrackInquiry({ referenceNo: 'INQ-2026-0123456789ABCDEF0123456789ABCDEF' }),
    true
  );
});
