import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const roots = ['server', 'src'];
const testFiles = [];

async function collect(directory) {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return;
    throw error;
  }

  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      await collect(fullPath);
      continue;
    }
    if (
      entry.isFile() &&
      entry.name.endsWith('.test.ts') &&
      !entry.name.endsWith('.integration.test.ts')
    ) {
      testFiles.push(fullPath);
    }
  }
}

for (const root of roots) {
  await collect(root);
}

testFiles.sort();

if (testFiles.length === 0) {
  console.error('No unit test files were discovered under server/ or src/.');
  process.exit(1);
}

console.log(`Running ${testFiles.length} discovered unit test files:`);
for (const file of testFiles) console.log(`  - ${file}`);

const result = spawnSync(
  process.execPath,
  ['--import', 'tsx', '--test', ...testFiles],
  { stdio: 'inherit' },
);

if (result.error) throw result.error;
process.exit(result.status ?? 1);
