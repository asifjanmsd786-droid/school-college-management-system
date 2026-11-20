import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';
import { router } from './routes.ts';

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
