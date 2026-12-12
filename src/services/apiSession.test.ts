import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const apiSource = readFileSync(new URL('./api.ts', import.meta.url), 'utf8');

test('API requests include credentials so the HttpOnly session cookie is sent', () => {
  assert.match(apiSource, /credentials:\s*'include'/);
});

test('session establishment validates the cookie before using the ephemeral bearer fallback', () => {
  const sessionFlow = apiSource.match(/export async function establishAuthenticatedSession[\s\S]*?\n}\n/);
  assert.ok(sessionFlow, 'session establishment function should exist');
  assert.match(sessionFlow[0], /removeStoredToken\(\);[\s\S]*?try\s*\{[\s\S]*?request<[^>]+>\('\/auth\/me'\)/);
  assert.match(sessionFlow[0], /catch \(cookieErr\)[\s\S]*?if \(!fallbackToken\)[\s\S]*?setStoredToken\(fallbackToken\)[\s\S]*?request<[^>]+>\('\/auth\/me'\)/);
});

test('fallback bearer tokens use tab-scoped session storage rather than persistent local storage', () => {
  assert.match(apiSource, /const EPHEMERAL_FALLBACK_KEY = 'shawan_ephemeral_bearer_fallback'/);
  assert.match(apiSource, /Authorization.*Bearer/);
  assert.match(apiSource, /window\.sessionStorage\.getItem\(EPHEMERAL_FALLBACK_KEY\)/);
  assert.doesNotMatch(apiSource, /localStorage\.setItem\(LEGACY_LOCALSTORAGE_TOKEN_KEY/);
});
