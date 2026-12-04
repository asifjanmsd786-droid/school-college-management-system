import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const routes = readFileSync(new URL('./attendanceCorrectionRoutes.ts', import.meta.url), 'utf8');

const transactionHandlers = [
  {
    name: 'submit attendance correction',
    start: "attendanceCorrectionRouter.post(\n  '/student/attendance-corrections',",
    end: "attendanceCorrectionRouter.patch(\n  '/student/attendance-corrections/:id/cancel',",
  },
  {
    name: 'cancel attendance correction',
    start: "attendanceCorrectionRouter.patch(\n  '/student/attendance-corrections/:id/cancel',",
    end: "attendanceCorrectionRouter.get(\n  '/admin/attendance-corrections',",
  },
  {
    name: 'review attendance correction',
    start: "attendanceCorrectionRouter.patch(\n  '/admin/attendance-corrections/:id/review',",
    end: "attendanceCorrectionRouter.get(\n  '/admin/attendance-corrections/:id/audit',",
  },
];

for (const handler of transactionHandlers) {
  test(`${handler.name} checks MongoDB transaction support before opening a session`, () => {
    const start = routes.indexOf(handler.start);
    const end = routes.indexOf(handler.end, start);
    assert.ok(start >= 0 && end > start, `${handler.name} route must exist`);
    const route = routes.slice(start, end);
    const capabilityCheck = route.indexOf('ensureTransactionSupport(res)');
    const sessionStart = route.indexOf('mongoose.startSession()');
    assert.ok(capabilityCheck >= 0, 'transaction capability must be checked');
    assert.ok(sessionStart > capabilityCheck, 'capability check must precede session creation');
  });
}

test('attendance correction transaction guard detects replica sets and sharded clusters and returns 503 otherwise', () => {
  assert.match(routes, /admin\(\)\.command\(\{ hello: 1 \}\)/);
  assert.match(routes, /Boolean\(hello\?\.setName \|\| hello\?\.msg === 'isdbgrid'\)/);
  assert.match(routes, /status\(503\)[\s\S]*replica-set or sharded-cluster transaction support/);
});
