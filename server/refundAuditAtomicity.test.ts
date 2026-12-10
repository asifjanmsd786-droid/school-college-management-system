import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const routes = readFileSync(new URL('./routes.ts', import.meta.url), 'utf8');

const refundRoutes = [
  {
    name: 'create',
    start: "router.post('/admin/refunds'",
    end: "router.post('/admin/refunds/:id/approve'",
  },
  {
    name: 'approve',
    start: "router.post('/admin/refunds/:id/approve'",
    end: "router.post('/admin/refunds/:id/reject'",
  },
  {
    name: 'reject',
    start: "router.post('/admin/refunds/:id/reject'",
    end: "router.post('/admin/refunds/:id/disburse'",
  },
  {
    name: 'disburse',
    start: "router.post('/admin/refunds/:id/disburse'",
    end: '// 8. Admin Payment & SMS Configuration',
  },
];

test('every refund state transition commits its audit event in the same MongoDB transaction', () => {
  for (const entry of refundRoutes) {
    const start = routes.indexOf(entry.start);
    const end = routes.indexOf(entry.end, start);
    assert.ok(start >= 0 && end > start, entry.name + ' refund route should exist');
    const route = routes.slice(start, end);
    const transactionIndex = route.indexOf('session.withTransaction');
    const auditIndex = route.indexOf('recordMongoAudit');
    assert.ok(transactionIndex >= 0, entry.name + ' refund route must use a MongoDB transaction');
    assert.ok(auditIndex > transactionIndex, entry.name + ' audit must be written inside the transaction');
    assert.match(route.slice(auditIndex), /recordMongoAudit\([\s\S]*?,\s*session\s*\)/);
    assert.doesNotMatch(route, /catch\s*\(auditError\)/, entry.name + ' must not swallow audit failures');
    assert.match(route, /doesMongoSupportTransactions\(\)/, entry.name + ' must fail safely without transaction support');
  }
});
