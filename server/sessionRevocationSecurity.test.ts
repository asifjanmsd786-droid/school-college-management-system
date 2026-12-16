import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const authSource = readFileSync(new URL('./auth.ts', import.meta.url), 'utf8');
const routesSource = readFileSync(new URL('./routes.ts', import.meta.url), 'utf8');

test('session revocation requires the shared MongoDB store', () => {
  assert.match(authSource, /if \(mongoose\.connection\.readyState !== 1\) \{\s*throw new Error\('Session revocation store is unavailable\.'\);/);
  assert.match(authSource, /await RevokedTokenModel\.updateOne\([\s\S]*?\{ upsert: true \}\s*\);/);
  assert.doesNotMatch(authSource, /L1 memory revocation remains active even if MongoDB experiences/);
});

test('protected authentication fails with 503 when revocation cannot be checked', () => {
  assert.match(authSource, /if \(await isTokenRevokedAsync\(token\)\)[\s\S]*?catch \{\s*return res\.status\(503\)/);
});

test('logout never reports success when durable revocation fails', () => {
  const logoutRoute = routesSource.match(/router\.post\('\/auth\/logout',[\s\S]*?\n\}\);/);
  assert.ok(logoutRoute, 'logout route should exist');
  assert.match(logoutRoute[0], /catch \{[\s\S]*?return res\.status\(503\)/);
  assert.match(logoutRoute[0], /return res\.json\(\{ message: 'Logged out successfully' \}\);/);
});


test('optional authentication does not attach stale or inactive identities', () => {
  const optionalAuthStart = authSource.indexOf('export async function authenticateOptionalToken');
  const optionalAuthEnd = authSource.indexOf('\\nexport ', optionalAuthStart + 1);
  assert.ok(optionalAuthStart >= 0, 'optional authentication middleware should exist');
  const optionalAuth = authSource.slice(optionalAuthStart, optionalAuthEnd > optionalAuthStart ? optionalAuthEnd : undefined);
  assert.match(optionalAuth, /liveUser && \\(!liveUser\\.status \\|\\| liveUser\\.status === 'active'\\)/);
  assert.match(optionalAuth, /passwordSessionIsStale/);
  assert.match(optionalAuth, /tokenIssuedMs < changedAtMs/);
  assert.match(optionalAuth, /if \\(!passwordSessionIsStale\\) \\{/);
});


test('local revocation cache stays bounded and relies on MongoDB after eviction', () => {
  assert.match(authSource, /while \(revokedTokenHashes\.size >= 5000\)/);
  assert.match(authSource, /revokedTokenHashes\.delete\(oldestKey\)/);
  assert.match(authSource, /if \(mongoose\.connection\.readyState !== 1\) \{\s*throw new Error\('Session revocation store is unavailable\.'\);/);
});


test('self-service password change invalidates older sessions before issuing a fresh token', () => {
  const changeRoute = routesSource.match(/router\.post\('\/auth\/change-password',[\s\S]*?\n\}\);/);
  assert.ok(changeRoute, 'change-password route should exist');
  assert.match(changeRoute[0], /userDoc\.password_changed_at = changedAt;[\s\S]*?await userDoc\.save\(\);/);
  assert.match(changeRoute[0], /await revokeToken\([\s\S]*?'password_changed'[\s\S]*?\);/);
  assert.match(changeRoute[0], /await new Promise\(r => setTimeout\(r, 2\)\);[\s\S]*?generateToken\(/);
});

test('self-service and admin password resets invalidate all previously issued sessions', () => {
  const selfReset = routesSource.match(/router\.post\('\/auth\/confirm-reset-password',[\s\S]*?\n\}\);/);
  const adminReset = routesSource.match(/router\.post\('\/auth\/reset-password',[\s\S]*?\n\}\);/);
  assert.ok(selfReset, 'confirm-reset-password route should exist');
  assert.ok(adminReset, 'admin reset-password route should exist');
  assert.match(selfReset[0], /userDoc\.password_changed_at = new Date\(\);[\s\S]*?await userDoc\.save\(\);/);
  assert.match(selfReset[0], /PasswordResetTokenModel\.updateMany\([\s\S]*?used_at: null/);
  assert.match(adminReset[0], /targetDoc\.password_changed_at = new Date\(\);[\s\S]*?await targetDoc\.save\(\);/);
  assert.match(authSource, /tokenIssuedMs < changedAtMs/);
});
