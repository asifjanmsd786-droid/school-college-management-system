import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const routes = readFileSync(new URL('./routes.ts', import.meta.url), 'utf8');

test('Express API route method and path pairs are registered only once', () => {
  const registrations = new Map<string, number[]>();
  const pattern = /router\.(get|post|put|patch|delete)\(\s*(['"`])([^'"`]+)\2/g;
  for (const match of routes.matchAll(pattern)) {
    const key = match[1].toUpperCase() + ' ' + match[3];
    const line = routes.slice(0, match.index).split('\n').length;
    const lines = registrations.get(key) || [];
    lines.push(line);
    registrations.set(key, lines);
  }
  const duplicates = [...registrations.entries()].filter(([, lines]) => lines.length > 1);
  assert.deepEqual(
    duplicates,
    [],
    'Duplicate Express route registrations can shadow later handlers: ' +
      duplicates.map(([route, lines]) => route + ' at lines ' + lines.join(', ')).join('; '),
  );
});
