import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

const seederUrl = new URL('../scripts/seed-demo-data.ts', import.meta.url);

test('demo seed provisions both administrator roles without embedding passwords', async () => {
  const source = await readFile(seederUrl, 'utf8');
  assert.match(source, /role: 'super_admin'/);
  assert.match(source, /role: 'admin'/);
  assert.match(source, /DEMO_SEED_PASSWORD/);
  assert.match(source, /DEMO_SUPER_ADMIN_EMAIL/);
  assert.match(source, /DEMO_ADMIN_EMAIL/);
  assert.doesNotMatch(source, /AdminPassword123!|Password123!/);
});

test('demo seed covers library, transport, homework, teacher tasks and finance', async () => {
  const source = await readFile(seederUrl, 'utf8');
  for (const model of ['LibraryBookModel', 'LibraryLoanModel', 'TransportVehicleModel', 'TransportRouteModel', 'TransportAssignmentModel', 'TeacherTaskModel', 'HomeworkModel', 'PayrollModel', 'ExpenseModel']) {
    assert.match(source, new RegExp(model));
  }
});

test('demo seed keeps QR credentials ephemeral and does not persist token secrets', async () => {
  const source = await readFile(seederUrl, 'utf8');
  assert.doesNotMatch(source, /QrAttendanceTokenModel/);
  assert.doesNotMatch(source, /qr_token_secret|qr_token_value|signed_qr_token/);
});
