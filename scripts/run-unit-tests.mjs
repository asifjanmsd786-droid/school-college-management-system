import { readdirSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

function collectUnitTests(directory) {
  const found = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      found.push(...collectUnitTests(fullPath));
    } else if (entry.isFile() && entry.name.endsWith('.test.ts') && !entry.name.endsWith('.integration.test.ts')) {
      found.push(fullPath);
    }
  }
  return found;
}

const testFiles = collectUnitTests('server').sort();
if (testFiles.length === 0) {
  console.error('No server unit test files were found.');
  process.exitCode = 1;
} else {
  const result = spawnSync(process.execPath, ['--import', 'tsx', '--test', ...testFiles], { stdio: 'inherit' });
  if (result.error) {
    console.error('Unable to start the Node.js test runner:', result.error.message);
    process.exitCode = 1;
  } else {
    process.exitCode = result.status ?? 1;
  }
}
