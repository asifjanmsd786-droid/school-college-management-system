import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const vercelConfig = JSON.parse(readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8'));
const headers = vercelConfig.headers.flatMap((entry: any) => entry.headers || []);
const permissions = headers.find((entry: any) => entry.key === 'Permissions-Policy')?.value || '';

test('same-origin QR attendance can request camera access without enabling microphone or location', () => {
  assert.match(permissions, /camera=\(self\)/);
  assert.match(permissions, /microphone=\(\)/);
  assert.match(permissions, /geolocation=\(\)/);
});

const serverSource = readFileSync(new URL('../../server.ts', import.meta.url), 'utf8');

test('production CORS trusts exact Vercel origins rather than project-name prefixes', () => {
  assert.match(serverSource, /school-college-managment-system-tpc\.vercel\.app/);
  assert.match(serverSource, /allowedDefaultOrigins\.includes\(normalizedOrigin\)/);
  assert.doesNotMatch(serverSource, /school-college\[-_\]\?managment/);
});

test('Vercel SPA deep links use the bundled public index while assets are served from the CDN', () => {
  assert.match(serverSource, /process\.env\.VERCEL === '1'[\s\S]*path\.resolve\(__dirname, 'public'\)/);
  assert.match(serverSource, /res\.sendFile\(path\.resolve\(frontendOutputDir, 'index\.html'\)\)/);
  assert.match(serverSource, /app\.get\('\*'/);
  assert.match(readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8'), /"includeFiles": "public\/index\.html"/);
});

const appSource = readFileSync(new URL('../../src/App.tsx', import.meta.url), 'utf8');

test('public database diagnostics avoid exposing account names or recommending broad network/admin access', () => {
  assert.equal(appSource.includes('0.0.0.0/0'), false);
  assert.equal(appSource.includes('Atlas admin'), false);
  assert.equal(appSource.includes('shawan_prod_app'), false);
  assert.match(appSource, /allowlist only the hosting provider outbound IP addresses/i);
  assert.match(appSource, /minimum required read.*write permissions on the school database only/i);
  assert.equal(appSource.includes('${healthData.error}'), false);
});
