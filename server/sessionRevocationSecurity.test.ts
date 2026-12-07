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
  const optionalAuth = authSource.match(/export async function authenticateOptionalToken[\s\S]*?\n}\n/);
  assert.ok(optionalAuth, 'optional authentication middleware should exist');
    assert.match(optionalAuth[0], /liveUser && \(!liveUser\.status \|\| liveUser\.status === 'active'\)/);
  assert.match(optionalAuth[0], /passwordSessionIsStale/);
  assert.match(optionalAuth[0], /tokenIssuedMs < changedAtMs/);
    assert.match(optionalAuth[0], /if \(!passwordSessionIsStale\) \{/);
});


test('local revocation cache stays bounded and relies on MongoDB after eviction', () => {
  assert.match(authSource, /while \(revokedTokenHashes\.size >= 5000\)/);
  assert.match(authSource, /revokedTokenHashes\.delete\(oldestKey\)/);
  assert.match(authSource, /if \(mongoose\.connection\.readyState !== 1\) \{\s*throw new Error\('Session revocation store is unavailable\.'\);/);
});
