import { readdirSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

function collectIntegrationTests(directory) {
  const found = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      found.push(...collectIntegrationTests(fullPath));
    } else if (entry.isFile() && entry.name.endsWith('.integration.test.ts')) {
      found.push(fullPath);
    }
  }
  return found.sort();
}

const tests = collectIntegrationTests('server');
if (tests.length === 0) {
  console.error('No MongoDB integration test files were found under server/.');
  process.exit(1);
}
console.log(`Running ${tests.length} MongoDB integration test files sequentially.`);
const result = spawnSync(process.execPath, ['--import', 'tsx', '--test', '--test-concurrency=1', ...tests], {
  stdio: 'inherit',
});
process.exit(result.status ?? 1);
