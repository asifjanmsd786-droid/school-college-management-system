import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesAllowedFileSignature } from './uploadFileSignature.ts';

test('accepts matching JPEG, PNG, WebP, and PDF signatures', () => {
  assert.equal(matchesAllowedFileSignature('image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0x00])), true);
  assert.equal(
    matchesAllowedFileSignature('image/png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    true
  );
  assert.equal(matchesAllowedFileSignature('image/webp', Buffer.from('RIFF0000WEBP', 'ascii')), true);
  assert.equal(matchesAllowedFileSignature('application/pdf', Buffer.from('%PDF-1.7', 'ascii')), true);
});

test('rejects spoofed, truncated, and unsupported file signatures', () => {
  assert.equal(matchesAllowedFileSignature('image/png', Buffer.from('<script>alert(1)</script>')), false);
  assert.equal(matchesAllowedFileSignature('image/jpeg', Buffer.from([0xff, 0xd8])), false);
  assert.equal(matchesAllowedFileSignature('image/webp', Buffer.from('RIFF0000NOPE', 'ascii')), false);
  assert.equal(matchesAllowedFileSignature('application/pdf', Buffer.from('%PD', 'ascii')), false);
  assert.equal(matchesAllowedFileSignature('text/html', Buffer.from('<html>')), false);
});

import { isCanonicalBase64 } from './uploadFileSignature.ts';

test('accepts canonical base64 and rejects malformed or non-canonical payloads', () => {
  assert.equal(isCanonicalBase64(Buffer.from('hello').toString('base64')), true);
  assert.equal(isCanonicalBase64(Buffer.from([0xff, 0xd8, 0xff]).toString('base64')), true);
  assert.equal(isCanonicalBase64(''), false);
  assert.equal(isCanonicalBase64('aGVsbG8'), false);
  assert.equal(isCanonicalBase64('aGVs bG8='), false);
  assert.equal(isCanonicalBase64('aGVsbG8==='), false);
});
