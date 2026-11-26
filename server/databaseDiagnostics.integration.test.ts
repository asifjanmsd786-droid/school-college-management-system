import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import { router } from './routes.ts';
import { generateToken } from './auth.ts';
import { UserModel } from './models/User.ts';

const TEST_DATABASE_NAME = 'school_management_integration_test';
const mongoUri = process.env.MONGODB_TEST_URI || '';
const TEST_JWT_SECRET = 'diagnostics-local-integration-secret-32-chars-minimum';

let server: any;
let baseUrl = '';
const tokens: Record<string, string> = {};

function makeToken(user: { record_id: string; email: string; name: string; role: 'super_admin' | 'admin' | 'teacher' | 'student' | 'parent' }) {
  return generateToken({ id: user.record_id, email: user.email, name: user.name, role: user.role });
}

async function request(path: string, token?: string) {
  const response = await fetch(baseUrl + path, {
    headers: token ? { Authorization: 'Bearer ' + token } : {},
  });
  const raw = await response.text();
  let body: any = null;
  try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
  return { status: response.status, body, cacheControl: response.headers.get('cache-control') || '' };
}

before(async () => {
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  if (!mongoUri) throw new Error('MONGODB_TEST_URI is required for diagnostics HTTP integration tests.');
  const parsed = new URL(mongoUri);
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || parsed.pathname.replace(/^\//, '') !== TEST_DATABASE_NAME) {
    throw new Error('Diagnostics tests may only use the isolated localhost integration database. Refusing any other MongoDB target.');
  }
  if (TEST_JWT_SECRET.length < 32) throw new Error('Dedicated integration JWT secret is too short.');

  await mongoose.connect(mongoUri);
  await mongoose.connection.db!.dropDatabase();
  await UserModel.init();

  const users = await UserModel.create([
    { record_id: 'DIAG-SUPER', email: 'diag-super@example.test', password_hash: 'integration-only', name: 'Diagnostics Super Admin', role: 'super_admin', status: 'active' },
    { record_id: 'DIAG-ADMIN', email: 'diag-admin@example.test', password_hash: 'integration-only', name: 'Diagnostics Admin', role: 'admin', status: 'active' },
    { record_id: 'DIAG-TEACHER', email: 'diag-teacher@example.test', password_hash: 'integration-only', name: 'Diagnostics Teacher', role: 'teacher', status: 'active' },
    { record_id: 'DIAG-STUDENT', email: 'diag-student@example.test', password_hash: 'integration-only', name: 'Diagnostics Student', role: 'student', status: 'active' },
    { record_id: 'DIAG-PARENT', email: 'diag-parent@example.test', password_hash: 'integration-only', name: 'Diagnostics Parent', role: 'parent', status: 'active' },
  ]);
  for (const user of users) tokens[user.role + (user.role === 'admin' ? '-ordinary' : '')] = makeToken(user as any);

  const app = express();
  app.use('/api', router);
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  baseUrl = 'http://127.0.0.1:' + server.address().port + '/api';
});

after(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close((error: Error | undefined) => error ? reject(error) : resolve()));
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.db!.dropDatabase();
    await mongoose.disconnect();
  }
});

test('HTTP diagnostics endpoint permits only live admin and super-admin accounts', async () => {
  const anonymous = await request('/mongodb/status');
  assert.equal(anonymous.status, 401);
  assert.match(anonymous.cacheControl, /no-store/i);

  for (const role of ['student', 'teacher', 'parent']) {
    const denied = await request('/mongodb/status', tokens[role]);
    assert.equal(denied.status, 403, role + ' must not access database diagnostics');
    assert.match(denied.cacheControl, /no-store/i);
  }

  for (const role of ['admin', 'super_admin']) {
    const allowed = await request('/mongodb/status', tokens[role === 'admin' ? 'admin-ordinary' : 'super_admin']);
    assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
    assert.equal(allowed.body.connected, true);
    assert.equal(allowed.body.state, 'connected');
    assert.equal(allowed.body.databaseName, TEST_DATABASE_NAME);
    assert.match(allowed.cacheControl, /no-store/i);
  }

  const originalNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    const productionView = await request('/mongodb/status', tokens['admin-ordinary']);
    assert.equal(productionView.status, 200, JSON.stringify(productionView.body));
    assert.equal(productionView.body.host, 'configured-cluster');
    assert.equal(productionView.body.uriMasked, 'Configured');

    // Even when the Mongo driver fails, production diagnostics must not expose raw driver text.
    const database = mongoose.connection.db!;
    const originalAdmin = database.admin.bind(database);
    (database as any).admin = () => ({
      ping: async () => { throw new Error('driver failure: mongodb://private-user:private-password@db.example.test/school'); },
    });
    try {
      const failedProductionView = await request('/mongodb/status', tokens['admin-ordinary']);
      assert.equal(failedProductionView.status, 200);
      assert.equal(failedProductionView.body.error, 'Database diagnostics are temporarily unavailable.');
      assert.equal(failedProductionView.body.host, 'configured-cluster');
      assert.equal(failedProductionView.body.uriMasked, 'Configured');
      assert.doesNotMatch(JSON.stringify(failedProductionView.body), /private-password|db\.example\.test/i);
    } finally {
      (database as any).admin = originalAdmin;
    }
  } finally {
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
  }
});
