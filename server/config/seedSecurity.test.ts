import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const seedSource = readFileSync(new URL('./seed.ts', import.meta.url), 'utf8');
const gitignore = readFileSync(new URL('../../.gitignore', import.meta.url), 'utf8');

test('local legacy database export is excluded from version control', () => {
  assert.match(gitignore, /^data\/db\.json$/m);
});

test('legacy seeding never creates a privileged account with a built-in password', () => {
  assert.doesNotMatch(seedSource, /hashSync\s*\(/);
  assert.doesNotMatch(seedSource, /bcryptjs/);
});

test('production and Atlas always block local seed import despite legacy overrides', () => {
  assert.match(seedSource, /isProductionEnvironment\(\) \|\| isAtlasClusterUri/);
  assert.match(seedSource, /DISABLE_AUTO_SEED === 'true'/);
});

test('legacy import requires an explicitly configured external file path', () => {
  assert.match(seedSource, /process\.env\.DB_FILE_PATH \? path\.resolve\(process\.env\.DB_FILE_PATH\) : null/);
});
