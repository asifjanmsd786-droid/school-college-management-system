import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import { router } from './routes.ts';
import { generateToken } from './auth.ts';
import { UserModel } from './models/User.ts';
import { InventoryItemModel, InventoryMovementModel } from './models/Inventory.ts';
import { AuditLogModel } from './models/AuditLog.ts';

const BASE_TEST_DATABASE_NAME = 'school_management_integration_test';
const TEST_DATABASE_NAME = `${BASE_TEST_DATABASE_NAME}_inventory_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: any;
let baseUrl = '';

function token(user: { id: string; email: string; role: 'admin' | 'super_admin' | 'teacher'; name: string }) {
  return generateToken({ ...user, linked_student_ids: [] });
}

async function request(path: string, auth: string, init: { method?: string; body?: unknown } = {}) {
  const response = await fetch(baseUrl + path, {
    method: init.method || 'GET',
    headers: { Authorization: 'Bearer ' + auth, ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const raw = await response.text();
  let body: any = null;
  try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
  return { status: response.status, body, cacheControl: response.headers.get('cache-control') || '' };
}

before(async () => {
  if (!mongoUri) throw new Error('MONGODB_TEST_URI is required for the real MongoDB integration suite.');
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error('A dedicated 32+ character test JWT_SECRET is required.');
  const parsed = new URL(mongoUri);
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || parsed.pathname.replace(/^\//, '') !== BASE_TEST_DATABASE_NAME) {
    throw new Error('Inventory tests may only use localhost and the isolated integration-test database.');
  }
  parsed.pathname = '/' + TEST_DATABASE_NAME;
  await mongoose.connect(parsed.toString());
  // Reset only this PID-scoped disposable database before creating test indexes.
  await mongoose.connection.db!.dropDatabase();
  await Promise.all([UserModel.init(), InventoryItemModel.init(), InventoryMovementModel.init(), AuditLogModel.init()]);
  await Promise.all([InventoryItemModel.createIndexes(),InventoryMovementModel.createIndexes()]);
  const app = express();
  app.use(express.json());
  app.use(router);
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  baseUrl = 'http://127.0.0.1:' + server.address().port;
});

after(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close((error: Error | undefined) => error ? reject(error) : resolve()));
  if (mongoose.connection.readyState === 1) {
      // Drop only the PID-scoped database after the isolated test server has closed.
      await mongoose.connection.db!.dropDatabase();
      await mongoose.disconnect();
  }
});

test('real MongoDB: admin access, opening stock ledger, atomic stock-out guard, movements, archive and audit trail', async () => {
  const admin = await UserModel.create({
    record_id: 'INVENTORY-ADMIN', email: 'inventory-admin@example.test', password_hash: 'integration-only',
    name: 'Inventory Admin', role: 'admin', status: 'active',
  });
  const teacher = await UserModel.create({
    record_id: 'INVENTORY-TEACHER', email: 'inventory-teacher@example.test', password_hash: 'integration-only',
    name: 'Inventory Teacher', role: 'teacher', status: 'active',
  });
  const adminToken = token({ id: admin.record_id!, email: admin.email, role: 'admin', name: admin.name });
  const teacherToken = token({ id: teacher.record_id!, email: teacher.email, role: 'teacher', name: teacher.name });

  const unauthenticated = await fetch(baseUrl + '/inventory/items');
  assert.equal(unauthenticated.status, 401, 'Inventory endpoints must require authentication.');
  const teacherDenied = await request('/inventory/items', teacherToken);
  assert.equal(teacherDenied.status, 403);
  const teacherCannotCreate = await request('/inventory/items', teacherToken, {
    method: 'POST', body: { name: 'Forbidden item', category: 'Testing', unit: 'pcs', quantity_on_hand: 1, reorder_level: 0 },
  });
  assert.equal(teacherCannotCreate.status, 403, 'Non-admin roles must not create inventory items.');

  const invalidItem = await request('/inventory/items', adminToken, {
    method: 'POST',
    body: { name: 'Invalid', category: 'Stationery', unit: 'pcs', quantity_on_hand: 1.5, reorder_level: 2 },
  });
  assert.equal(invalidItem.status, 400);

  const created = await request('/inventory/items', adminToken, {
    method: 'POST',
    body: { name: 'Exercise Books', category: 'Stationery', unit: 'pcs', quantity_on_hand: 10, reorder_level: 3, location: 'Store Room' },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const itemId = created.body.item_id;
  assert.equal(created.body.quantity_on_hand, 10);
  assert.equal(created.body.low_stock, false);
  assert.equal(await InventoryMovementModel.countDocuments({ item_id: itemId }), 1, 'Opening stock must have a movement record.');

  const maxBalanceItem = await request('/inventory/items', adminToken, {
    method: 'POST',
    body: { name: 'Maximum Balance Test', category: 'Testing', unit: 'pcs', quantity_on_hand: Number.MAX_SAFE_INTEGER, reorder_level: 0 },
  });
  assert.equal(maxBalanceItem.status, 201, JSON.stringify(maxBalanceItem.body));
  const overflowMovement = await request('/inventory/items/' + maxBalanceItem.body.item_id + '/movements', adminToken, {
    method: 'POST',
    body: { movement_type: 'Stock In', quantity: 1, reason: 'Must not exceed safe integer balance' },
  });
  assert.equal(overflowMovement.status, 409);
  const maxBalanceStored = await InventoryItemModel.findOne({ item_id: maxBalanceItem.body.item_id }).lean();
  assert.equal(maxBalanceStored?.quantity_on_hand, Number.MAX_SAFE_INTEGER);

  const invalidMovement = await request('/inventory/items/' + itemId + '/movements', adminToken, {
    method: 'POST', body: { movement_type: 'Stock Out', quantity: 1.25, reason: 'Fractional stock is invalid' },
  });
  assert.equal(invalidMovement.status, 400);

  // A movement insert failure must roll back the quantity change.
  const openingMovementCount = await InventoryMovementModel.countDocuments({ item_id: itemId });
  const originalMovementCreate = (InventoryMovementModel as any).create;
  (InventoryMovementModel as any).create = async () => { throw new Error('simulated movement insert failure'); };
  try {
    const failedMovement = await request('/inventory/items/' + itemId + '/movements', adminToken, {
      method: 'POST', body: { movement_type: 'Stock In', quantity: 2, reason: 'Failure injection' },
    });
    assert.equal(failedMovement.status, 500);
  } finally {
    (InventoryMovementModel as any).create = originalMovementCreate;
  }
  let afterFailure = await InventoryItemModel.findOne({ item_id: itemId }).lean();
  assert.equal(afterFailure?.quantity_on_hand, 10, 'Failed movement insert must not change stock.');
  assert.equal(await InventoryMovementModel.countDocuments({ item_id: itemId }), openingMovementCount);

  // An audit failure must roll back both the stock update and movement ledger insert.
  const originalAuditCreate = (AuditLogModel as any).create;
  (AuditLogModel as any).create = async () => { throw new Error('simulated audit insert failure'); };
  try {
    const failedAudit = await request('/inventory/items/' + itemId + '/movements', adminToken, {
      method: 'POST', body: { movement_type: 'Stock In', quantity: 2, reason: 'Audit failure injection' },
    });
    assert.equal(failedAudit.status, 500);
  } finally {
    (AuditLogModel as any).create = originalAuditCreate;
  }
  afterFailure = await InventoryItemModel.findOne({ item_id: itemId }).lean();
  assert.equal(afterFailure?.quantity_on_hand, 10, 'Failed audit insert must roll back stock.');
  assert.equal(await InventoryMovementModel.countDocuments({ item_id: itemId }), openingMovementCount, 'Failed audit insert must roll back movement history.');

  // Two concurrent stock-outs must not both spend the same available units.
  const concurrent = await Promise.all([
    request('/inventory/items/' + itemId + '/movements', adminToken, { method: 'POST', body: { movement_type: 'Stock Out', quantity: 7, reason: 'Concurrent issue A' } }),
    request('/inventory/items/' + itemId + '/movements', adminToken, { method: 'POST', body: { movement_type: 'Stock Out', quantity: 7, reason: 'Concurrent issue B' } }),
  ]);
  assert.deepEqual(concurrent.map(result => result.status).sort(), [201, 409]);
  let stored = await InventoryItemModel.findOne({ item_id: itemId }).lean();
  assert.equal(stored?.quantity_on_hand, 3);
  assert.ok((stored?.quantity_on_hand ?? -1) >= 0);
  assert.equal(await InventoryMovementModel.countDocuments({ item_id: itemId }), 2);

  const insufficient = await request('/inventory/items/' + itemId + '/movements', adminToken, {
    method: 'POST', body: { movement_type: 'Stock Out', quantity: 4, reason: 'Exceeds available stock' },
  });
  assert.equal(insufficient.status, 409);
  stored = await InventoryItemModel.findOne({ item_id: itemId }).lean();
  assert.equal(stored?.quantity_on_hand, 3);

  const stockIn = await request('/inventory/items/' + itemId + '/movements', adminToken, {
    method: 'POST', body: { movement_type: 'Stock In', quantity: 5, reason: 'New purchase', reference: 'PO-TEST-001' },
  });
  assert.equal(stockIn.status, 201, JSON.stringify(stockIn.body));
  assert.equal(stockIn.body.item.quantity_on_hand, 8);

  const updated = await request('/inventory/items/' + itemId, adminToken, {
    method: 'PATCH', body: { name: 'Exercise Books - Updated', reorder_level: 8 },
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  assert.equal(updated.body.low_stock, true);

  const archiveWithStock = await request('/inventory/items/' + itemId, adminToken, { method: 'DELETE' });
  assert.equal(archiveWithStock.status, 409, 'Items with remaining stock cannot be hidden from active inventory.');
  const reconcileStock = await request('/inventory/items/' + itemId + '/movements', adminToken, {
    method: 'POST', body: { movement_type: 'Stock Out', quantity: 8, reason: 'Final stock reconciliation before archive' },
  });
  assert.equal(reconcileStock.status, 201);
  assert.equal(reconcileStock.body.item.quantity_on_hand, 0);

  // Archival and its audit event must commit or roll back together.
  const originalArchiveAuditCreate = (AuditLogModel as any).create;
  (AuditLogModel as any).create = async () => { throw new Error('simulated archive audit failure'); };
  try {
    const failedArchive = await request('/inventory/items/' + itemId, adminToken, { method: 'DELETE' });
    assert.equal(failedArchive.status, 500);
    const itemAfterFailedArchive = await InventoryItemModel.findOne({ item_id: itemId }).lean();
    assert.equal(itemAfterFailedArchive?.active, true, 'Failed archive audit must roll back the archive flag.');
  } finally {
    (AuditLogModel as any).create = originalArchiveAuditCreate;
  }

  const history = await request('/inventory/movements?item_id=' + encodeURIComponent(itemId), adminToken);
  assert.equal(history.status, 200);
  assert.match(history.cacheControl,/no-store/i);
  assert.equal(history.body.items.length, 4);
  assert.equal(history.body.total, 4);
  assert.ok(history.body.items.every((movement: any) => movement.item_id === itemId));
  const pageOne = await request('/inventory/movements?item_id=' + encodeURIComponent(itemId) + '&page=1&limit=2', adminToken);
  const pageTwo = await request('/inventory/movements?item_id=' + encodeURIComponent(itemId) + '&page=2&limit=2', adminToken);
  assert.equal(pageOne.body.items.length, 2);
  assert.equal(pageTwo.body.items.length, 2);
  assert.equal(pageOne.body.has_more, true);
  assert.equal(pageTwo.body.has_more, false);
  assert.equal(new Set([...pageOne.body.items, ...pageTwo.body.items].map((row: any) => row.movement_id)).size, 4);
  const invalidPage = await request('/inventory/movements?page=0', adminToken);
  assert.equal(invalidPage.status, 400);

  const archived = await request('/inventory/items/' + itemId, adminToken, { method: 'DELETE' });
  assert.equal(archived.status, 200);
  const activeItems = await request('/inventory/items', adminToken);
  assert.equal(activeItems.status, 200);
  assert.match(activeItems.cacheControl,/no-store/i);
  assert.equal(activeItems.body.some((item: any) => item.item_id === itemId), false);
  const historyAfterArchive = await request('/inventory/movements?item_id=' + encodeURIComponent(itemId), adminToken);
  assert.equal(historyAfterArchive.body.items.length, 4, 'Archiving must preserve movement history.');

  const movementAfterArchive = await request('/inventory/items/' + itemId + '/movements', adminToken, {
    method: 'POST', body: { movement_type: 'Stock In', quantity: 1, reason: 'Must not change archived item' },
  });
  assert.equal(movementAfterArchive.status, 404);

  const audits = await AuditLogModel.find({ target_type: 'Inventory', target_id: itemId }).lean();
  assert.ok(audits.some(row => row.action === 'Created inventory item'));
  assert.ok(audits.some(row => row.action === 'Stock Out'));
  assert.ok(audits.some(row => row.action === 'Stock In'));
  assert.ok(audits.some(row => row.action === 'Archived inventory item'));
});
