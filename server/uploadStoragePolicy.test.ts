import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  assertUploadsPathIsSafe,
  resolveUploadsBaseDir,
} from './uploadStoragePolicy.ts';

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

test('production accepts real directories within the persistent root', t => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'shawan-uploads-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
  const root = path.join(tempRoot, 'uploads');
  const child = path.join(root, 'private');
  fs.mkdirSync(child, { recursive: true });

  assert.doesNotThrow(() => assertUploadsPathIsSafe(root, true, root));
  assert.doesNotThrow(() => assertUploadsPathIsSafe(child, true, root));
});

test('production rejects a symlink inside uploads that escapes the persistent root', t => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'shawan-uploads-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
  const root = path.join(tempRoot, 'uploads');
  const outside = path.join(tempRoot, 'outside');
  const link = path.join(root, 'private');
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, link, 'dir');

  assert.throws(
    () => assertUploadsPathIsSafe(link, true, root),
    /outside the persistent uploads volume/
  );
});

test('production rejects a symlinked uploads root', t => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'shawan-uploads-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
  const realRoot = path.join(tempRoot, 'real-uploads');
  const linkedRoot = path.join(tempRoot, 'uploads-link');
  fs.mkdirSync(realRoot);
  fs.symlinkSync(realRoot, linkedRoot, 'dir');

  assert.throws(
    () => assertUploadsPathIsSafe(linkedRoot, true, linkedRoot),
    /must not be a symbolic link/
  );
});

test('development path validation remains a no-op', () => {
  assert.doesNotThrow(() => assertUploadsPathIsSafe('/tmp/outside-uploads', false, '/data/uploads'));
});
