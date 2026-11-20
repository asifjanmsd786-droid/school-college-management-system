import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';
import { router } from './routes.ts';
import { requireRole } from './auth.ts';

async function withApiServer(run: (baseUrl: string) => Promise<void>) {
  const app = express();
  app.use('/api', router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}/api`;

  try {
    await run(baseUrl);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
}

test('public health endpoint returns generic readiness without database diagnostics', async () => {
  await withApiServer(async baseUrl => {
    const response = await fetch(`${baseUrl}/health`);
    const body = await response.json() as Record<string, unknown>;

    assert.ok(response.status === 200 || response.status === 503);
    assert.equal(body.status, response.status === 200 ? 'ok' : 'degraded');
    assert.equal(body.service, 'api');
    assert.equal(typeof body.timestamp, 'string');

    for (const sensitiveKey of [
      'database',
      'databaseName',
      'host',
      'uriMasked',
      'error',
      'storage',
      'usersCount',
      'superAdminCount',
      'collections',
      'collectionsCount',
      'latencyMs',
    ]) {
      assert.equal(Object.hasOwn(body, sensitiveKey), false, `unexpected public field: ${sensitiveKey}`);
    }
  });
});

test('database status endpoint rejects requests without an authenticated session', async () => {
  await withApiServer(async baseUrl => {
    const response = await fetch(`${baseUrl}/mongodb/status`);
    const body = await response.json() as Record<string, unknown>;

    assert.equal(response.status, 401);
    assert.match(String(body.error), /authentication required/i);
    assert.equal(Object.hasOwn(body, 'host'), false);
    assert.equal(Object.hasOwn(body, 'databaseName'), false);
    assert.equal(Object.hasOwn(body, 'collections'), false);
    assert.match(response.headers.get('cache-control') ?? '', /no-store/i);
  });
});

test('database diagnostics role gate denies student and teacher roles', () => {
  for (const role of ['student', 'teacher']) {
    let statusCode = 200;
    let nextCalled = false;
    const req = { user: { role } } as any;
    const res = {
      status(code: number) { statusCode = code; return this; },
      json(_body: unknown) { return this; },
    } as any;

    requireRole(['admin', 'super_admin'])(req, res, () => { nextCalled = true; });

    assert.equal(statusCode, 403, `${role} should be forbidden`);
    assert.equal(nextCalled, false, `${role} must not pass the diagnostics role gate`);
  }
});

test('database diagnostics role gate permits admin and super-admin roles', () => {
  for (const role of ['admin', 'super_admin']) {
    let nextCalled = false;
    const req = { user: { role } } as any;
    const res = {
      status(_code: number) { return this; },
      json(_body: unknown) { return this; },
    } as any;

    requireRole(['admin', 'super_admin'])(req, res, () => { nextCalled = true; });

    assert.equal(nextCalled, true, `${role} should pass the diagnostics role gate`);
  }
});
