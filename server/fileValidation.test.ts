import assert from 'node:assert/strict';
import test from 'node:test';
import { hasValidUploadSignature } from './fileValidation.ts';

test('accepts supported upload buffers when the declared MIME type matches the file signature', () => {
  assert.equal(hasValidUploadSignature('image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0x00])), true);
  assert.equal(hasValidUploadSignature('image/png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), true);
  assert.equal(hasValidUploadSignature('image/webp', Buffer.from('RIFF0000WEBP')), true);
  assert.equal(hasValidUploadSignature('application/pdf', Buffer.from('%PDF-1.7')), true);
});

test('rejects mismatched, unsupported, empty, and non-buffer upload content', () => {
  const html = Buffer.from('<script>alert(1)</script>');
  assert.equal(hasValidUploadSignature('image/png', html), false);
  assert.equal(hasValidUploadSignature('image/jpeg', Buffer.from('%PDF-1.7')), false);
  assert.equal(hasValidUploadSignature('image/svg+xml', html), false);
  assert.equal(hasValidUploadSignature('image/png', Buffer.alloc(0)), false);
  assert.equal(hasValidUploadSignature('image/png', null as unknown as Buffer), false);
});
