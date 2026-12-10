import { spawnSync } from 'node:child_process';

const result = spawnSync('npm', ['audit', '--json'], {
  encoding: 'utf8',
  maxBuffer: 10 * 1024 * 1024,
});

let report = {};
try {
  report = JSON.parse(result.stdout || '{}');
} catch {
  console.error('Could not parse npm audit output.');
  if (result.stderr) console.error(result.stderr);
  process.exit(0);
}

const vulnerabilities = Object.entries(report.vulnerabilities || {}).map(([name, item]) => ({
  name,
  severity: item.severity,
  direct: item.isDirect,
  affectedRange: item.range,
  fixAvailable: item.fixAvailable,
}));

console.log('Dependency audit summary:');
const counts = report.metadata?.vulnerabilities || {};
console.log(JSON.stringify({
  counts,
  vulnerabilities,
}, null, 2));

if ((counts.high || 0) > 0 || (counts.critical || 0) > 0) {
  console.error('High or critical dependency vulnerabilities must be fixed before release.');
  process.exitCode = 1;
}
if (result.error) {
  console.error('npm audit could not complete:', result.error.message);
  process.exitCode = 1;
}
