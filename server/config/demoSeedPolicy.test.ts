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

const validAtlasTestEnvironment = {
  NODE_ENV: 'test',
  RAILWAY_ENVIRONMENT_NAME: 'test',
  MONGODB_URI: 'mongodb+srv://test-user:masked@cluster0.example.mongodb.net/school_management_integration_test?retryWrites=true&w=majority',
  ENABLE_DEMO_SEED: 'true',
  DEMO_SEED_PASSWORD: 'IntegrationOnlyDemoPassword123!',
};

test('allows explicitly enabled demo seeding for a local database', () => {
  assert.deepEqual(getDemoSeedPolicy(validLocalEnvironment), { allowed: true });
});

test('allows Atlas only for explicitly designated integration-test or demo databases in test mode', () => {
  assert.deepEqual(getDemoSeedPolicy(validAtlasTestEnvironment), { allowed: true });
  assert.deepEqual(getDemoSeedPolicy({
    ...validAtlasTestEnvironment,
    MONGODB_URI: validAtlasTestEnvironment.MONGODB_URI.replace(
      'school_management_integration_test', 'school_management_demo'
    ),
    RAILWAY_ENVIRONMENT_NAME: 'demo',
  }), { allowed: true });
});

test('blocks production even when demo seeding is explicitly enabled', () => {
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

test('blocks Atlas targets other than the explicitly designated test and demo databases', () => {
  for (const databaseName of ['school_management', 'school_management_production', 'other_db']) {
    assert.equal(
      getDemoSeedPolicy({
        ...validAtlasTestEnvironment,
        MONGODB_URI: validAtlasTestEnvironment.MONGODB_URI.replace(
          'school_management_integration_test',
          databaseName
        ),
      }).allowed,
      false
    );
  }
});

test('blocks Atlas in development mode and Atlas URIs without an explicit database path', () => {
  assert.equal(getDemoSeedPolicy({ ...validAtlasTestEnvironment, NODE_ENV: 'development' }).allowed, false);
  assert.equal(
    getDemoSeedPolicy({
      ...validAtlasTestEnvironment,
      MONGODB_URI: 'mongodb+srv://test-user:masked@cluster0.example.mongodb.net/?retryWrites=true',
    }).allowed,
    false
  );
});

test('requires explicit opt-in and a strong demo-only password', () => {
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
