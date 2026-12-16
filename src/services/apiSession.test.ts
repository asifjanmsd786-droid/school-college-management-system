import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { shouldClearAuthSession } from '../context/authSessionPolicy';

const apiSource = readFileSync(new URL('./api.ts', import.meta.url), 'utf8');

test('API requests include credentials so the HttpOnly session cookie is sent', () => {
  assert.match(apiSource, /credentials:\s*'include'/);
});

test('session establishment validates the cookie before using the ephemeral bearer fallback', () => {
  const sessionFlowStart = apiSource.indexOf('export async function establishAuthenticatedSession');
  const sessionFlowEnd = apiSource.indexOf('\\nexport const api', sessionFlowStart);
  assert.ok(sessionFlowStart >= 0 && sessionFlowEnd > sessionFlowStart, 'session establishment function should exist');
  const sessionFlow = apiSource.slice(sessionFlowStart, sessionFlowEnd);
  assert.match(sessionFlow, /removeStoredToken\\(\\);[\\s\\S]*?try\\s*\\{[\\s\\S]*?request<[^>]+>\\('\\/auth\\/me'\\)/);
  assert.match(sessionFlow, /catch \\(cookieErr\\)[\\s\\S]*?if \\(!fallbackToken\\)[\\s\\S]*?setStoredToken\\(fallbackToken\\)[\\s\\S]*?request<[^>]+>\\('\\/auth\\/me'\\)/);
});

test('fallback bearer tokens use tab-scoped session storage rather than persistent local storage', () => {
  assert.match(apiSource, /const EPHEMERAL_FALLBACK_KEY = 'shawan_ephemeral_bearer_fallback'/);
  assert.match(apiSource, /Authorization.*Bearer/);
  assert.match(apiSource, /window\.sessionStorage\.getItem\(EPHEMERAL_FALLBACK_KEY\)/);
  assert.doesNotMatch(apiSource, /localStorage\.setItem\(LEGACY_LOCALSTORAGE_TOKEN_KEY/);
});

test('only definitive authentication failures clear the restored session', () => {
  assert.equal(shouldClearAuthSession({ status: 401 }), true);
  assert.equal(shouldClearAuthSession({ status: 403 }), true);
  assert.equal(shouldClearAuthSession({ status: 503 }), false);
  assert.equal(shouldClearAuthSession({ status: 500 }), false);
  assert.equal(shouldClearAuthSession(new TypeError('Failed to fetch')), false);
  assert.equal(shouldClearAuthSession(new Error('temporary network failure')), false);
});
