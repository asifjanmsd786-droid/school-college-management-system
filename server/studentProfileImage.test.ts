import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_STUDENT_PROFILE_IMAGE_BYTES, StudentProfileImageError, validateStudentProfileImage } from './studentProfileImage.ts';

const dataUrl = (mime: string, bytes: Buffer) => `data:image/${mime};base64,${bytes.toString('base64')}`;

test('student profile photo accepts JPEG, PNG and WebP signatures', () => {
  assert.match(validateStudentProfileImage(dataUrl('jpeg', Buffer.from([0xff, 0xd8, 0xff, 0x00]))), /^data:image\/jpeg;base64,/);
  assert.match(validateStudentProfileImage(dataUrl('png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))), /^data:image\/png;base64,/);
  assert.match(validateStudentProfileImage(dataUrl('webp', Buffer.from('RIFF0000WEBP'))), /^data:image\/webp;base64,/);
});

test('student profile photo rejects SVG, unsupported MIME and mismatched file signatures', () => {
  assert.throws(() => validateStudentProfileImage('data:image/svg+xml;base64,PHN2Zz4='), StudentProfileImageError);
  assert.throws(() => validateStudentProfileImage(dataUrl('png', Buffer.from([0xff, 0xd8, 0xff]))), StudentProfileImageError);
  assert.throws(() => validateStudentProfileImage('https://example.test/photo.jpg'), StudentProfileImageError);
});

test('student profile photo enforces the 2 MB decoded-image limit and allows removal', () => {
  assert.equal(validateStudentProfileImage(''), '');
  assert.equal(validateStudentProfileImage('   '), '');
  assert.throws(
    () => validateStudentProfileImage(dataUrl('jpeg', Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(MAX_STUDENT_PROFILE_IMAGE_BYTES)]))),
    StudentProfileImageError,
  );
});
