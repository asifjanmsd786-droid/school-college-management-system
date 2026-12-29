import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import test, { before, after } from 'node:test';
import express from 'express';
import mongoose from 'mongoose';
import { router } from './routes.ts';
import { generateToken } from './auth.ts';
import { UserModel } from './models/User.ts';
import { StudentModel } from './models/Student.ts';
import { StoredDocumentModel } from './models/StoredDocument.ts';

const TEST_DATABASE_NAME = `school_mgmt_upload_storage_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: Server | null = null;
let baseUrl = '';

function studentToken(user: { record_id: string; email: string; name: string }, studentId: string): string {
  return generateToken({
    id: user.record_id,
    email: user.email,
    role: 'student',
    name: user.name,
    linked_id: studentId,
    linked_student_ids: [],
  });
}

async function request(pathname: string, auth: string, body: unknown) {
  const response = await fetch(baseUrl + pathname, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + auth,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  const raw = await response.text();
  let parsed: unknown = null;
  try {
    parsed = raw ? JSON.parse(raw) as unknown : null;
  } catch {
    parsed = raw;
  }
  return { status: response.status, body: parsed };
}

before(async () => {
  if (!mongoUri) throw new Error('MONGODB_TEST_URI is required for the upload storage integration suite.');
  const parsed = new URL(mongoUri);
  if (
    !['127.0.0.1', 'localhost'].includes(parsed.hostname) ||
    parsed.pathname.replace(/^\\/+/, '') !== 'school_management_integration_test'
  ) {
    throw new Error('Upload storage tests may only use the isolated localhost integration database. Refusing any other MongoDB target.');
  }
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    throw new Error('A dedicated test JWT_SECRET is required.');
  }

  parsed.pathname = `/${TEST_DATABASE_NAME}`;
  await mongoose.connect(parsed.toString());
  await Promise.all([UserModel.init(), StudentModel.init(), StoredDocumentModel.init()]);

  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use(router);
  const listeningServer = app.listen(0, '127.0.0.1');
  server = listeningServer;
  await new Promise<void>((resolve, reject) => {
    listeningServer.once('listening', resolve);
    listeningServer.once('error', reject);
  });
  const address = listeningServer.address();
  if (!address || typeof address === 'string') throw new Error('Upload storage test server did not expose a TCP address.');
  baseUrl = 'http://127.0.0.1:' + address.port;
});

after(async () => {
  const activeServer = server;
  if (activeServer) {
    await new Promise<void>((resolve, reject) => {
      activeServer.close((error: Error | undefined) => error ? reject(error) : resolve());
    });
  }
  if (mongoose.connection.readyState === 1) await mongoose.disconnect();
});

test('private student upload persists bytes and metadata and can be read back with authentication', async () => {
  const user = await UserModel.create({
    record_id: 'UPLOAD-STUDENT-USER',
    email: 'upload-student@example.test',
    password_hash: 'integration-only',
    name: 'Upload Student',
    role: 'student',
    status: 'active',
    linked_id: 'UPLOAD-STUDENT',
  });
  const student = await StudentModel.create({
    record_id: 'UPLOAD-STUDENT',
    user_id: user.record_id,
    admission_no: 'UPLOAD-ADM-001',
    roll_no: 'UPLOAD-001',
    full_name: 'Upload Student',
    father_name: 'Test Parent',
    gender: 'Male',
    class_name: 'Class 10th',
    section: 'A',
    academic_status: 'Active',
  });

  const storageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'shawan-upload-storage-'));
  const previousStorageDir = process.env.UPLOAD_STORAGE_DIR;
  process.env.UPLOAD_STORAGE_DIR = storageRoot;
  const token = studentToken(
    { record_id: user.record_id!, email: user.email!, name: user.name },
    student.record_id!,
  );
  const fileBytes = Buffer.from('%PDF-1.7\\nShawan isolated upload persistence test\\n', 'ascii');

  try {
    const upload = await request('/upload', token, {
      filename: 'student-document.pdf',
      dataUrl: 'data:application/pdf;base64,' + fileBytes.toString('base64'),
      category: 'student_document',
      visibility: 'private',
      student_id: student.record_id,
    });

    assert.equal(upload.status, 201);
    const uploadBody = upload.body as {
      filename: string;
      url: string;
      visibility: string;
      category: string;
    };
    assert.equal(uploadBody.visibility, 'private');
    assert.equal(uploadBody.category, 'student_document');
    assert.equal(uploadBody.url, '/api/documents/' + uploadBody.filename);

    const savedPath = path.join(storageRoot, 'private', uploadBody.filename);
    assert.deepEqual(fs.readFileSync(savedPath), fileBytes);

    const metadata = await StoredDocumentModel.findOne({ filename: uploadBody.filename }).lean();
    assert.ok(metadata);
    assert.equal(metadata.visibility, 'private');
    assert.equal(metadata.storage_backend, 'local_fs');
    assert.equal(metadata.relative_path, 'private/' + uploadBody.filename);
    assert.equal(metadata.student_id, student.record_id);
    assert.equal(metadata.size_bytes, fileBytes.length);

    const unauthorizedDownload = await fetch(baseUrl + '/documents/' + uploadBody.filename);
    assert.equal(unauthorizedDownload.status, 401);

    const download = await fetch(baseUrl + '/documents/' + uploadBody.filename, {
      headers: { Authorization: 'Bearer ' + token },
    });
    assert.equal(download.status, 200);
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), fileBytes);
  } finally {
    if (previousStorageDir === undefined) delete process.env.UPLOAD_STORAGE_DIR;
    else process.env.UPLOAD_STORAGE_DIR = previousStorageDir;
    fs.rmSync(storageRoot, { recursive: true, force: true });
  }
});
