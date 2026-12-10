import test from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { createDemoSeedPasswordHashes } from './demoSeedPasswords.ts';

const validPasswords = {
  DEMO_TEACHER_PASSWORD: 'Teacher-Local-Only-2026!',
  DEMO_PARENT_PASSWORD: 'Parent-Local-Only-2026!',
  DEMO_STUDENT_PASSWORD: 'Student-Local-Only-2026!',
};

test('demo seeding requires three unique strong role passwords', () => {
  const hashes = createDemoSeedPasswordHashes(validPasswords);
  assert.ok(bcrypt.compareSync(validPasswords.DEMO_TEACHER_PASSWORD, hashes.teacher));
  assert.ok(bcrypt.compareSync(validPasswords.DEMO_PARENT_PASSWORD, hashes.parent));
  assert.ok(bcrypt.compareSync(validPasswords.DEMO_STUDENT_PASSWORD, hashes.student));
  assert.equal(new Set(Object.values(hashes)).size, 3);
});

test('demo seeding rejects missing or short role passwords', () => {
  assert.throws(() => createDemoSeedPasswordHashes({ ...validPasswords, DEMO_PARENT_PASSWORD: '' }), /DEMO_PARENT_PASSWORD/);
  assert.throws(() => createDemoSeedPasswordHashes({ ...validPasswords, DEMO_STUDENT_PASSWORD: 'short' }), /DEMO_STUDENT_PASSWORD/);
});

test('demo seeding rejects a shared password across roles', () => {
  assert.throws(() => createDemoSeedPasswordHashes({
    DEMO_TEACHER_PASSWORD: 'Same-Local-Password-2026!',
    DEMO_PARENT_PASSWORD: 'Same-Local-Password-2026!',
    DEMO_STUDENT_PASSWORD: 'Different-Local-Password-2026!',
  }), /must be different/);
});
