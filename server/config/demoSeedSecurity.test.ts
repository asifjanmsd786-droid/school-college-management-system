import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const seedSource = readFileSync(new URL('../../scripts/seed-demo-data.ts', import.meta.url), 'utf8');

test('demo fixture seeding is blocked in production before connecting to MongoDB', () => {
  const productionGuard = seedSource.indexOf('if (isProductionEnvironment())');
  const connect = seedSource.indexOf('await connectDB()');
  assert.ok(productionGuard >= 0 && connect > productionGuard, 'production guard must run before any database connection');
  assert.match(seedSource, /Demo data seeding is permanently disabled in production/);
});

test('demo seed CLI does not force-bypass the explicit opt-in guard', () => {
  assert.match(seedSource, /seedDemoDatabase\(\)\s*\n\s*\.then/);
  assert.doesNotMatch(seedSource, /seedDemoDatabase\(\{\s*force:\s*true\s*\}\)/);
});
