import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const seedSource = readFileSync(new URL('../../scripts/seed-demo-data.ts', import.meta.url), 'utf8');

test('demo fixtures are blocked in production and MongoDB Atlas before a database connection', () => {
  const guard = seedSource.indexOf('if (isProductionEnvironment() || isAtlasUri)');
  const connect = seedSource.indexOf('await connectDB()');
  assert.ok(guard >= 0 && connect > guard, 'production/Atlas guard must run before connecting to MongoDB');
  assert.match(seedSource, /configuredMongoUri\.startsWith\('mongodb\+srv:\/\/'\)/);
  assert.match(seedSource, /configuredMongoUri\.includes\('\.mongodb\.net'\)/);
});

test('demo seed CLI does not force-bypass the explicit opt-in guard', () => {
  assert.match(seedSource, /seedDemoDatabase\(\)\s*\n\s*\.then/);
  assert.doesNotMatch(seedSource, /seedDemoDatabase\(\{\s*force:/);
});
