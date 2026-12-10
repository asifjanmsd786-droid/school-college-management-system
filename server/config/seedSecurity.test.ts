import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const seedSource = readFileSync(new URL('./seed.ts', import.meta.url), 'utf8');
const demoSeedSource = readFileSync(new URL('../../scripts/seed-demo-data.ts', import.meta.url), 'utf8');
const gitignore = readFileSync(new URL('../../.gitignore', import.meta.url), 'utf8');

test('local legacy database export is excluded from version control', () => {
  assert.match(gitignore, /^data\/db\.json$/m);
});

test('legacy seeding never creates a privileged account with a built-in password', () => {
  assert.doesNotMatch(seedSource, /hashSync\s*\(/);
  assert.doesNotMatch(seedSource, /bcryptjs/);
});

test('production and remote MongoDB always block local seed import despite legacy overrides', () => {
  assert.match(seedSource, /isProductionEnvironment\(\) \|\| !isLoopbackMongoUri/);
  assert.match(seedSource, /parsedMongoUri\.protocol === 'mongodb:'/);
  assert.match(seedSource, /\['localhost', '127\.0\.0\.1', '::1'\]\.includes\(host\)/);
  assert.match(seedSource, /DISABLE_AUTO_SEED === 'true'/);
});

test('legacy import requires an explicitly configured external file path', () => {
  assert.match(seedSource, /process\.env\.DB_FILE_PATH \? path\.resolve\(process\.env\.DB_FILE_PATH\) : null/);
});

test('demo seed accounts have no built-in passwords and require the local password helper', () => {
  assert.doesNotMatch(demoSeedSource, /hashSync\s*\(\s*['"][^'"]+['"]/);
  assert.match(demoSeedSource, /createDemoSeedPasswordHashes\(process\.env\)/);
  assert.match(demoSeedSource, /isProductionEnvironment\(\) \|\| !isLoopbackMongoUri/);
});
