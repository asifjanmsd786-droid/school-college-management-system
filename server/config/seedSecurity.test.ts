import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const seedSource = readFileSync(new URL('./seed.ts', import.meta.url), 'utf8');
const gitignore = readFileSync(new URL('../../.gitignore', import.meta.url), 'utf8');

test('local database seed file is excluded from version control', () => {
  assert.match(gitignore, /^data\/db\.json$/m);
});

test('seed bootstrap never provisions a privileged account with a hardcoded default password', () => {
  assert.doesNotMatch(seedSource, /AdminPassword123!/);
  assert.match(seedSource, /secure super-admin bootstrap workflow/);
});

import { isLocalSeedBlocked } from './seed.ts';

test('production always blocks local seed import even when legacy override flags are set', () => {
  const keys = ['NODE_ENV', 'RAILWAY_ENVIRONMENT_NAME', 'MONGODB_URI', 'ALLOW_PRODUCTION_SEED', 'DISABLE_AUTO_SEED'] as const;
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  try {
    process.env.NODE_ENV = 'production';
    process.env.RAILWAY_ENVIRONMENT_NAME = 'production';
    process.env.MONGODB_URI = 'mongodb+srv://example.mongodb.net/school';
    process.env.ALLOW_PRODUCTION_SEED = 'true';
    process.env.DISABLE_AUTO_SEED = 'false';
    assert.equal(isLocalSeedBlocked(), true);
  } finally {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key]!;
    }
  }
});

test('Atlas local seed import cannot be enabled by ALLOW_PRODUCTION_SEED', () => {
  const keys = ['NODE_ENV', 'RAILWAY_ENVIRONMENT_NAME', 'MONGODB_URI', 'ALLOW_PRODUCTION_SEED', 'DISABLE_AUTO_SEED'] as const;
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  try {
    delete process.env.NODE_ENV;
    delete process.env.RAILWAY_ENVIRONMENT_NAME;
    process.env.MONGODB_URI = 'mongodb+srv://example.mongodb.net/school';
    process.env.ALLOW_PRODUCTION_SEED = 'true';
    process.env.DISABLE_AUTO_SEED = 'false';
    assert.equal(isLocalSeedBlocked(), true);
  } finally {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key]!;
    }
  }
});

test('explicit local test opt-in remains available for non-production databases', () => {
  const keys = ['NODE_ENV', 'RAILWAY_ENVIRONMENT_NAME', 'MONGODB_URI', 'ALLOW_PRODUCTION_SEED', 'DISABLE_AUTO_SEED'] as const;
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  try {
    delete process.env.NODE_ENV;
    delete process.env.RAILWAY_ENVIRONMENT_NAME;
    process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/school_test';
    delete process.env.ALLOW_PRODUCTION_SEED;
    process.env.DISABLE_AUTO_SEED = 'false';
    assert.equal(isLocalSeedBlocked(), false);
  } finally {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key]!;
    }
  }
});

const authRouteSource = readFileSync(new URL('../routes.ts', import.meta.url), 'utf8');

test('login never accepts a hardcoded demo password or bypasses bcrypt verification', () => {
  assert.doesNotMatch(authRouteSource, /ParentPassword123!/);
  assert.doesNotMatch(authRouteSource, /password_hash === '\$2b\$10\$/);
  assert.match(authRouteSource, /const passwordMatch = await bcrypt\.compare\(password, userDoc\.password_hash\)/);
});
