import test from 'node:test';
import assert from 'node:assert/strict';
import { getJwtSecret } from './auth.ts';

test('JWT signing requires an explicit unique secret of at least 32 characters in every environment', () => {
  const previousSecret = process.env.JWT_SECRET;
  const previousNodeEnv = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'development';
    delete process.env.JWT_SECRET;
    assert.throws(getJwtSecret, /JWT_SECRET is missing or empty/);

    process.env.JWT_SECRET = 'replace_with_minimum_32_character_cryptographic_secret';
    assert.throws(getJwtSecret, /placeholder JWT_SECRET values are prohibited/);

    process.env.JWT_SECRET = 'too-short-secret';
    assert.throws(getJwtSecret, /minimum 32 characters/);

    process.env.JWT_SECRET = 'unit-test-secret-that-is-unique-and-long-enough-2026';
    assert.equal(getJwtSecret(), process.env.JWT_SECRET);
  } finally {
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  }
});
