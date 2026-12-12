import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { getDemoSeedPolicy } from './demoSeedPolicy.ts';

const validLocalEnvironment = {
  NODE_ENV: 'development',
  RAILWAY_ENVIRONMENT_NAME: 'development',
  MONGODB_URI: 'mongodb://127.0.0.1:27017/school_management_dev',
  ENABLE_DEMO_SEED: 'true',
  DEMO_SEED_PASSWORD: 'LocalOnlyDemoPassword123!',
};

test('allows explicitly enabled demo seeding only for a local database', () => {
  assert.deepEqual(getDemoSeedPolicy(validLocalEnvironment), { allowed: true });
});

test('blocks demo seeding in production even when explicitly enabled', () => {
  assert.equal(
    getDemoSeedPolicy({ ...validLocalEnvironment, NODE_ENV: 'production' }).allowed,
    false
  );
});

test('blocks Railway production even if NODE_ENV is not production', () => {
  assert.equal(
    getDemoSeedPolicy({ ...validLocalEnvironment, NODE_ENV: 'test', RAILWAY_ENVIRONMENT_NAME: 'production' }).allowed,
    false
  );
});

test('blocks MongoDB Atlas demo seeding even when explicitly enabled', () => {
  assert.equal(
    getDemoSeedPolicy({ ...validLocalEnvironment, MONGODB_URI: 'mongodb+srv://cluster.example.mongodb.net/school' }).allowed,
    false
  );
});

test('requires explicit opt-in and a local demo password', () => {
  assert.equal(getDemoSeedPolicy({ ...validLocalEnvironment, ENABLE_DEMO_SEED: 'false' }).allowed, false);
  assert.equal(getDemoSeedPolicy({ ...validLocalEnvironment, DEMO_SEED_PASSWORD: '' }).allowed, false);
  assert.equal(getDemoSeedPolicy({ ...validLocalEnvironment, DEMO_SEED_PASSWORD: 'short' }).allowed, false);
});

test('legacy migration seed no longer embeds a default Super Admin credential', async () => {
  const source = await readFile(new URL('./seed.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /AdminPassword123!/);
  assert.doesNotMatch(source, /admin@shawanschool\.edu\.pk/);
});

test('demo seeder no longer embeds demo passwords or a force bypass', async () => {
  const source = await readFile(new URL('../../scripts/seed-demo-data.ts', import.meta.url), 'utf8');
  assert.match(source, /DEMO_SEED_PASSWORD/);
  assert.doesNotMatch(source, /TeacherPassword123!|ParentPassword123!|StudentPassword123!/);
  assert.doesNotMatch(source, /force:\s*true|process\.argv\.includes\('--force'\)/);
});
