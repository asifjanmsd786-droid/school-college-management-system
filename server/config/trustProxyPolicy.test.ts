import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveTrustProxySetting } from './trustProxyPolicy.ts';

test('defaults to one trusted proxy hop when TRUST_PROXY is unset', () => {
  assert.deepEqual(resolveTrustProxySetting(undefined), { value: 1, usedDefault: false });
});

test('supports explicit boolean trust proxy settings', () => {
  assert.deepEqual(resolveTrustProxySetting(' true '), { value: true, usedDefault: false });
  assert.deepEqual(resolveTrustProxySetting('FALSE'), { value: false, usedDefault: false });
});

test('accepts bounded non-negative integer hop counts', () => {
  for (const hops of [0, 1, 2, 10]) {
    assert.deepEqual(resolveTrustProxySetting(String(hops)), { value: hops, usedDefault: false });
  }
});

test('rejects negative, fractional, and unbounded hop counts', () => {
  for (const invalid of ['-1', '1.5', '11', '999999999999999999999']) {
    assert.deepEqual(resolveTrustProxySetting(invalid), { value: 1, usedDefault: true });
  }
});

test('rejects Infinity, NaN, and arbitrary strings instead of trusting all proxies', () => {
  for (const invalid of ['Infinity', 'NaN', 'all', 'yes']) {
    assert.deepEqual(resolveTrustProxySetting(invalid), { value: 1, usedDefault: true });
  }
});
