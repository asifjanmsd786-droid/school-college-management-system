import assert from 'node:assert/strict';
import test from 'node:test';
import { isAdminBootstrapEnabled } from './adminBootstrapPolicy.ts';

test('admin bootstrap is disabled by default', () => {
  assert.equal(isAdminBootstrapEnabled({}, true), false);
});

test('admin bootstrap requires explicit opt-in and production mode', () => {
  assert.equal(isAdminBootstrapEnabled({ ADMIN_BOOTSTRAP_ON_START: 'true' }, false), false);
  assert.equal(isAdminBootstrapEnabled({ ADMIN_BOOTSTRAP_ON_START: 'false' }, true), false);
  assert.equal(isAdminBootstrapEnabled({ ADMIN_BOOTSTRAP_ON_START: 'true' }, true), true);
});
