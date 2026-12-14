import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { reconciliationChecks } from '../scripts/reconcile-production-records.ts';

const baseDatabaseName = 'school_management_integration_test';
const auditDatabaseName = `school_mgmt_reconciliation_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
let connected = false;

before(async () => {
  if (!mongoUri) throw new Error('MONGODB_TEST_URI is required for isolated reconciliation tests.');
  const parsed = new URL(mongoUri);
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) ||
      parsed.pathname.replace(/^\//, '') !== baseDatabaseName) {
    throw new Error('Reconciliation tests may only use localhost and the isolated integration-test database.');
  }
  parsed.pathname = `/${auditDatabaseName}`;
  await mongoose.connect(parsed.toString());
  connected = true;
  const db = mongoose.connection.db;
  assert.ok(db);
  await db.dropDatabase();

  await db.collection('students').insertMany([
    { record_id: 'std-audit-1', admission_no: 'ADM-DUP', roll_no: '01', class_name: 'IX', section: 'A' },
    { record_id: 'std-audit-2', admission_no: 'ADM-DUP', roll_no: '01', class_name: 'IX', section: 'A' },
  ]);
  await db.collection('attendances').insertMany([
    { student_id: 'std-missing', date: '2026-12-01', status: 'Present' },
    { student_id: 'std-missing', date: '2026-12-01', status: 'Absent' },
  ]);
  await db.collection('fees').insertMany([
    { voucher_id: 'VOUCHER-DUP', student_id: 'std-missing', total_amount: 100, paid_amount: 20, pending_amount: 50 },
    { voucher_id: 'VOUCHER-DUP', student_id: 'std-audit-1', total_amount: 100, paid_amount: 100, pending_amount: 0 },
  ]);
  await db.collection('parents').insertOne({ linked_students: ['std-missing'] });
  await db.collection('feepayments').insertMany([
    { fee_id: 'fee-missing', payment_reference: 'PAY-DUP' },
    { fee_id: 'fee-missing', payment_reference: 'PAY-DUP' },
  ]);
  await db.collection('feerefunds').insertOne({ payment_id: 'payment-missing', payment_reference: 'REF-MISSING' });
  await db.collection('librarybooks').insertOne({ book_id: 'BOOK-AUDIT', total_copies: 2, available_copies: 3 });
  await db.collection('libraryloans').insertOne({ student_id: 'std-missing', book_id: 'book-missing' });
  await db.collection('transportvehicles').insertOne({ vehicle_id: 'VEHICLE-AUDIT' });
  await db.collection('transportroutes').insertOne({
    route_id: 'ROUTE-AUDIT',
    vehicle_id: 'vehicle-missing',
    active_assignments_count: 1,
  });
  await db.collection('transportassignments').insertOne({
    student_id: 'std-missing',
    route_id: 'route-missing',
    status: 'Active',
  });
  await db.collection('homeworks').insertOne({ homework_id: 'HOMEWORK-AUDIT' });
  await db.collection('homeworksubmissions').insertOne({
    student_id: 'std-missing',
    homework_id: 'homework-missing',
  });
  await db.collection('exams').insertOne({ record_id: 'EXAM-AUDIT' });
  await db.collection('results').insertOne({
    student_id: 'std-missing',
    exam_id: 'exam-missing',
  });
  await db.collection('teachers').insertOne({ record_id: 'TEACHER-AUDIT' });
  await db.collection('teacherassignments').insertOne({ teacher_id: 'teacher-missing' });
  await db.collection('enrollments').insertOne({ student_id: 'std-missing' });
});

after(async () => {
  if (!connected) return;
  const db = mongoose.connection.db;
  if (db) await db.dropDatabase();
  await mongoose.disconnect();
});

test('read-only reconciliation aggregation checks detect seeded cross-module inconsistencies', async () => {
  const db = mongoose.connection.db;
  assert.ok(db);
  const expectedFindingLabels = new Set([
    'Duplicate non-empty admission numbers',
    'Duplicate class, section and roll-number combinations',
    'Attendance rows without a matching student',
    'Fee vouchers without a matching student',
    'Parent-child links without a matching student',
    'Fee payments without a matching voucher',
    'Refunds without a matching payment',
    'Fee voucher paid/pending arithmetic mismatches',
    'Duplicate attendance rows for the same student and date',
    'Duplicate non-empty voucher IDs',
    'Duplicate payment references',
    'Library loans without a matching student',
    'Library loans without a matching book',
    'Library book available-copy counts outside total-copy bounds',
    'Transport assignments without a matching student',
    'Transport assignments without a matching route',
    'Transport routes without a matching vehicle',
    'Transport route active-assignment counter mismatches',
    'Homework submissions without a matching student',
    'Homework submissions without a matching homework task',
    'Exam results without a matching student',
    'Exam results without a matching exam',
    'Teacher assignments without a matching teacher',
    'Enrollments without a matching student',
  ]);

  const actualFindingLabels = new Set<string>();
  for (const check of reconciliationChecks) {
    const rows = await db.collection(check.collection)
      .aggregate(check.pipeline, { maxTimeMS: 30000, allowDiskUse: false })
      .toArray();
    const count = Number(rows[0]?.count || 0);
    if (count > 0) actualFindingLabels.add(check.label);
  }

  assert.deepEqual(
    [...actualFindingLabels].sort(),
    [...expectedFindingLabels].sort(),
    'every seeded data inconsistency should be found by the matching read-only check',
  );
});
