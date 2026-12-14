import assert from 'node:assert/strict';
import test from 'node:test';
import { getPublicDatabaseMessage } from './publicDatabaseMessage';

test('does not expose internal database errors or connection details', () => {
  const message = getPublicDatabaseMessage({
    connected: false,
    database: { state: 'error' },
    error: 'MongoServerError: authentication failed for mongodb+srv://private-host',
  });

  assert.equal(
    message,
    'School services are temporarily unavailable. Please try again later or contact the school system administrator.',
  );
  assert.equal(message?.includes('MongoServerError'), false);
  assert.equal(message?.includes('private-host'), false);
});

test('shows a neutral startup message while the database is connecting', () => {
  assert.equal(
    getPublicDatabaseMessage({ connected: false, database: { state: 'connecting' } }),
    'School services are starting. Please wait a moment and try again.',
  );
});

test('returns null when the database is healthy or health data is absent', () => {
  assert.equal(getPublicDatabaseMessage({ connected: true }), null);
  assert.equal(getPublicDatabaseMessage(null), null);
  assert.equal(getPublicDatabaseMessage('unavailable'), null);
});
