import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const seedSource = readFileSync(new URL('../../scripts/seed-demo-data.ts', import.meta.url), 'utf8');

test('demo fixtures are restricted to loopback MongoDB before a database connection', () => {
  const guard = seedSource.indexOf('if (isProductionEnvironment() || !isLoopbackMongoUri)');
  const connect = seedSource.indexOf('await connectDB()');
  assert.ok(guard >= 0 && connect > guard, 'production/remote database guard must run before connecting to MongoDB');
  assert.match(seedSource, /parsedMongoUri\.protocol === 'mongodb:'/);
  assert.match(seedSource, /\['localhost', '127\.0\.0\.1', '::1'\]\.includes\(host\)/);
  assert.match(seedSource, /Demo data seeding is allowed only against a local loopback MongoDB instance/);
});

test('demo seed CLI does not force-bypass the explicit opt-in guard', () => {
  assert.match(seedSource, /seedDemoDatabase\(\)\s*\n\s*\.then/);
  assert.doesNotMatch(seedSource, /seedDemoDatabase\(\{\s*force:/);
});
