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
console.log(JSON.stringify({
  counts: report.metadata?.vulnerabilities || {},
  vulnerabilities,
}, null, 2));
