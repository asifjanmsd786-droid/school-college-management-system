import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { resolveUploadsBaseDir } from './uploadStoragePolicy.ts';

test('production uploads default to the persistent Railway volume', () => {
  assert.equal(resolveUploadsBaseDir(undefined, true), path.resolve('/data/uploads'));
  assert.equal(resolveUploadsBaseDir('  ', true), path.resolve('/data/uploads'));
});

test('production accepts configured directories only inside /data/uploads', () => {
  assert.equal(resolveUploadsBaseDir('/data/uploads', true), path.resolve('/data/uploads'));
  assert.equal(resolveUploadsBaseDir('/data/uploads/private-media', true), path.resolve('/data/uploads/private-media'));
  assert.equal(resolveUploadsBaseDir('/data/uploads/../other', true), path.resolve('/data/uploads'));
  assert.equal(resolveUploadsBaseDir('/data', true), path.resolve('/data/uploads'));
  assert.equal(resolveUploadsBaseDir('/tmp/uploads', true), path.resolve('/data/uploads'));
  assert.equal(resolveUploadsBaseDir('uploads', true, '/app'), path.resolve('/data/uploads'));
});

test('development keeps its configurable local storage behavior', () => {
  assert.equal(resolveUploadsBaseDir(undefined, false, '/workspace'), path.resolve('/workspace/data/uploads'));
  assert.equal(resolveUploadsBaseDir('tmp/uploads', false, '/workspace'), path.resolve('/workspace/tmp/uploads'));
  assert.equal(resolveUploadsBaseDir('/tmp/uploads', false, '/workspace'), path.resolve('/tmp/uploads'));
});
