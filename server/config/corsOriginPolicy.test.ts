import test from 'node:test';
import assert from 'node:assert/strict';
import { isAllowedProductionOrigin, normalizeOrigin } from './corsOriginPolicy.ts';

test('allows the exact production Vercel frontend origin', () => {
  assert.equal(isAllowedProductionOrigin('https://school-college-management-system-phi.vercel.app', []), true);
});

test('does not trust arbitrary project-like Vercel preview subdomains', () => {
  assert.equal(isAllowedProductionOrigin('https://school-college-management-system-git-feature-user.vercel.app', []), false);
});

test('allows an explicitly configured preview origin', () => {
  assert.equal(isAllowedProductionOrigin('https://approved-preview.example.vercel.app', ['https://approved-preview.example.vercel.app']), true);
});

test('normalizes configured origin casing, quotes, and trailing slash', () => {
  assert.equal(normalizeOrigin(" 'HTTPS://APP.EXAMPLE.COM/' "), 'https://app.example.com');
  assert.equal(isAllowedProductionOrigin('https://app.example.com', [" 'HTTPS://APP.EXAMPLE.COM/' "]), true);
});

test('rejects an empty origin', () => {
  assert.equal(isAllowedProductionOrigin('   ', ['https://app.example.com']), false);
});
