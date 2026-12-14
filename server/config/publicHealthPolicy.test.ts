import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPublicHealthResponse } from './publicHealthPolicy';

test('public health payload contains only service availability fields', () => {
  const response = buildPublicHealthResponse(false, 'error');

  assert.deepEqual(response, {
    status: 'degraded',
    connected: false,
    database: {
      connected: false,
      state: 'error',
    },
  });
  assert.equal('databaseName' in response.database, false);
  assert.equal('host' in response.database, false);
  assert.equal('usersCount' in response.database, false);
  assert.equal('error' in response, false);
});

test('healthy public health payload stays compatible with connection polling', () => {
  assert.deepEqual(buildPublicHealthResponse(true, 'connected'), {
    status: 'ok',
    connected: true,
    database: {
      connected: true,
      state: 'connected',
    },
  });
});
