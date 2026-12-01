import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const routes = readFileSync(new URL('./routes.ts', import.meta.url), 'utf8');

test('parent child unlink recomputes the primary child from the live transactional parent record', () => {
  const start = routes.indexOf("router.post('/parents/unlink-child'");
  const end = routes.indexOf('// Parent directory & profile CRUD', start);
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /session\.withTransaction\(async \(\) =>/);
  assert.match(route, /UserModel\.findOne\(\{[\s\S]*_id: userDoc\._id,[\s\S]*role: 'parent',[\s\S]*\}\)\.session\(session\)/);
  assert.match(route, /const currentLinkedIds = Array\.isArray\(currentParentUser\.linked_student_ids\)/);
  assert.match(route, /const filteredIds = currentLinkedIds\.filter/);
  assert.match(route, /nextActiveChildId =[\s\S]*currentParentUser\.linked_id/);
    assert.match(route, /UserModel\.updateOne\(\s*\{\s*_id:\s*userDoc\._id,\s*role:\s*'parent'\s*\}/);
  assert.match(route, /userUpdate\.matchedCount !== 1/);
  assert.match(route, /ownershipConfirmed = true/);
  assert.doesNotMatch(route, /const filteredIds = \(userDoc\.linked_student_ids/);
});
