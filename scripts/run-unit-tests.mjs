import { readdirSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

function collectUnitTests(directory) {
  const found = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      found.push(...collectUnitTests(fullPath));
    } else if (
      entry.isFile() &&
      entry.name.endsWith('.test.ts') &&
      !entry.name.endsWith('.integration.test.ts')
    ) {
      found.push(fullPath);
    }
  }
  return found.sort();
}

const tests = collectUnitTests('server');
if (tests.length === 0) {
  console.error('No unit test files were found under server/.');
  process.exit(1);
}
console.log(`Running ${tests.length} unit test files.`);
const result = spawnSync(process.execPath, ['--import', 'tsx', '--test', ...tests], {
  stdio: 'inherit',
});
process.exit(result.status ?? 1);
