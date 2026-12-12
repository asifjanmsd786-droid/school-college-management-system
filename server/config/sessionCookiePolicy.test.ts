import test from 'node:test';
import assert from 'node:assert/strict';
import { getSessionCookiePolicy } from './sessionCookiePolicy.ts';

test('production HTTPS uses cross-site compatible Secure cookies', () => {
  assert.deepEqual(getSessionCookiePolicy(true, true), {
    sameSite: 'None',
    secure: true,
  });
});

test('production HTTP never emits an insecure SameSite=None cookie', () => {
  assert.deepEqual(getSessionCookiePolicy(true, false), {
    sameSite: 'Lax',
    secure: false,
  });
});

test('development keeps local cookies usable without Secure', () => {
  assert.deepEqual(getSessionCookiePolicy(false, true), {
    sameSite: 'Lax',
    secure: false,
  });
});
