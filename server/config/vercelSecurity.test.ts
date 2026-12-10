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
