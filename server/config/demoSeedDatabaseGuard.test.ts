import assert from 'node:assert/strict';
import test from 'node:test';
import { assertDemoSeedDatabaseIsEmpty } from './demoSeedDatabaseGuard.ts';

test('allows demo seeding only when all application collections are empty', () => {
  assert.doesNotThrow(() => assertDemoSeedDatabaseIsEmpty([]));
  assert.doesNotThrow(() => assertDemoSeedDatabaseIsEmpty(['system.profile']));
});

test('refuses demo seeding when any application collection contains records', () => {
  assert.throws(
    () => assertDemoSeedDatabaseIsEmpty(['users', 'students']),
    /Refusing to seed a non-empty database/,
  );
});

test('reports the existing collection names without mutating them', () => {
  assert.throws(
    () => assertDemoSeedDatabaseIsEmpty(['students', 'users', 'students']),
    /students, users/,
  );
});
