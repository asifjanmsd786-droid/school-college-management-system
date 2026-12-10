import { spawnSync } from 'node:child_process';

const result = spawnSync('npm', ['audit', '--json'], {
  encoding: 'utf8',
  maxBuffer: 10 * 1024 * 1024,
});

if (result.error) {
  console.error('npm audit could not start:', result.error.message);
  process.exit(1);
}

let report;
try {
  report = JSON.parse(result.stdout || '');
} catch {
  console.error('npm audit did not return valid JSON; dependency security status is unknown.');
  if (result.stderr) console.error(result.stderr);
  process.exit(1);
}

if (report.error) {
  console.error('npm audit reported an error:', report.error.summary || report.error.code || 'Unknown audit error');
  process.exit(1);
}

const vulnerabilities = Object.entries(report.vulnerabilities || {}).map(([name, item]) => ({
  name,
  severity: item.severity,
  direct: item.isDirect,
  affectedRange: item.range,
  fixAvailable: item.fixAvailable,
}));

const counts = report.metadata?.vulnerabilities;
if (!counts || typeof counts !== 'object') {
  console.error('npm audit response did not include vulnerability counts; dependency security status is unknown.');
  process.exit(1);
}

console.log('Dependency audit summary:');
console.log(JSON.stringify({
  counts,
  vulnerabilities,
}, null, 2));

if ((counts.high || 0) > 0 || (counts.critical || 0) > 0) {
  console.error('High or critical dependency vulnerabilities must be fixed before release.');
  process.exitCode = 1;
} else if (result.status !== 0 && !((counts.low || 0) + (counts.moderate || 0) > 0)) {
  console.error('npm audit exited unsuccessfully without a vulnerability report; dependency security status is unknown.');
  process.exitCode = 1;
}
