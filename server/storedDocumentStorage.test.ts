import assert from 'node:assert/strict';
import test from 'node:test';
import { StoredDocumentModel } from './models/StoredDocument.ts';

test('StoredDocument supports MongoDB-backed binary storage without selecting bytes by default', () => {
  const schema = StoredDocumentModel.schema;
  const storageBackend = schema.path('storage_backend') as any;
  const relativePath = schema.path('relative_path') as any;
  const data = schema.path('data') as any;

  assert.deepEqual(storageBackend.options.enum, ['local_fs', 'mongodb']);
  assert.equal(relativePath.isRequired, false);
  assert.equal(data.options.select, false);
  assert.ok(data);
});

test('StoredDocument accepts MongoDB binary data and keeps the local filesystem default', () => {
  const bytes = Buffer.from('preview-storage-test');
  const doc = new StoredDocumentModel({
    filename: 'preview_test.png',
    original_name: 'preview.png',
    mime_type: 'image/png',
    size_bytes: bytes.length,
    visibility: 'public',
    category: 'school_media',
    uploaded_by_user_id: 'test-user',
    uploaded_by_role: 'admin',
    data: bytes,
    storage_backend: 'mongodb',
  });

  assert.equal(doc.storage_backend, 'mongodb');
  assert.ok(Buffer.from(doc.data as Buffer).equals(bytes));

  const localDoc = new StoredDocumentModel({
    filename: 'local_test.png',
    original_name: 'local.png',
    mime_type: 'image/png',
    size_bytes: 1,
    visibility: 'public',
    category: 'school_media',
    uploaded_by_user_id: 'test-user',
    uploaded_by_role: 'admin',
    relative_path: 'local_test.png',
  });
  assert.equal(localDoc.storage_backend, 'local_fs');
});
