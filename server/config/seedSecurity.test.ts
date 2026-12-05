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
