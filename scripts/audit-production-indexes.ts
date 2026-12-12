import mongoose from 'mongoose';
import type { Document } from 'mongodb';
import { connectDB, sanitizeErrorMessage } from '../server/config/db.ts';

type AuditCheck = {
  collection: string;
  label: string;
  pipeline: Document[];
};

const auditStartedAt = new Date();

const checks: AuditCheck[] = [
  {
    collection: 'librarybooks',
    label: 'Duplicate library book_id values',
    pipeline: [
      { $group: { _id: '$book_id', count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
    ],
  },
  {
    collection: 'librarybooks',
    label: 'Duplicate non-empty library ISBN values',
    pipeline: [
      { $match: { isbn: { $type: 'string', $gt: '' } } },
      { $group: { _id: '$isbn', count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
    ],
  },
  {
    collection: 'libraryloans',
    label: 'Duplicate active issued loans for the same book and student',
    pipeline: [
      { $match: { status: 'Issued' } },
      { $group: { _id: { book_id: '$book_id', student_id: '$student_id' }, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
    ],
  },
  {
    collection: 'librarybooks',
    label: 'Library copy-count discrepancies',
    pipeline: [
      {
        $lookup: {
          from: 'libraryloans',
          let: { bookId: '$book_id' },
          pipeline: [
            { $match: { $expr: { $and: [{ $eq: ['$book_id', '$$bookId'] }, { $eq: ['$status', 'Issued'] }] } } },
            { $count: 'issued' },
          ],
          as: 'activeLoanCounts',
        },
      },
      { $set: { issuedCopies: { $ifNull: [{ $first: '$activeLoanCounts.issued' }, 0] } } },
      { $match: { $expr: { $ne: [{ $add: ['$available_copies', '$issuedCopies'] }, '$total_copies'] } } },
      { $project: { book_id: 1, title: 1, total_copies: 1, available_copies: 1, issuedCopies: 1 } },
    ],
  },
  {
    collection: 'transportroutes',
    label: 'Multiple active transport routes assigned to one vehicle',
    pipeline: [
      { $match: { active: true } },
      { $group: { _id: '$vehicle_id', route_ids: { $push: '$route_id' }, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
    ],
  },
  {
    collection: 'transportassignments',
    label: 'Multiple active transport assignments for one student',
    pipeline: [
      { $match: { status: 'Active' } },
      { $group: { _id: '$student_id', assignment_ids: { $push: '$assignment_id' }, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
    ],
  },
  {
    collection: 'qrattendancetokens',
    label: 'Multiple active (unexpired and unused) QR attendance tokens for one student',
    pipeline: [
      { $match: { is_used: false, expires_at: { $type: 'date', $gt: auditStartedAt } } },
      { $group: { _id: '$student_id', count: { $sum: 1 }, token_ids: { $push: '$_id' } } },
      { $match: { count: { $gt: 1 } } },
    ],
  },
  {
    collection: 'qrattendancetokens',
    label: 'Expired unused QR attendance tokens (diagnostic only)',
    pipeline: [
      { $match: { is_used: false, expires_at: { $type: 'date', $lte: auditStartedAt } } },
      { $group: { _id: '$student_id', count: { $sum: 1 }, token_ids: { $push: '$_id' }, latest_expiry: { $max: '$expires_at' } } },
    ],
  },
  {
    collection: 'qrattendancetokens',
    label: 'Unused QR attendance tokens with missing or invalid expiry (diagnostic only)',
    pipeline: [
      { $match: { is_used: false, expires_at: { $not: { $type: 'date' } } } },
      { $group: { _id: '$student_id', count: { $sum: 1 }, token_ids: { $push: '$_id' } } },
    ],
  },
  {
    collection: 'qrattendancetokens',
    label: 'Legacy QR attendance tokens with missing is_used field',
    pipeline: [
      { $match: { is_used: { $exists: false } } },
      { $project: { _id: 1, student_id: 1, expires_at: 1, created_at: 1 } },
    ],
  },
  {
    collection: 'attendances',
    label: 'Duplicate attendance rows for the same student and date',
    pipeline: [
      { $group: { _id: { student_id: '$student_id', date: '$date' }, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
    ],
  },
];

const targetCollections = [
  'librarybooks',
  'libraryloans',
  'transportvehicles',
  'transportroutes',
  'transportassignments',
  'qrattendancetokens',
  'attendances',
];

async function runReadOnlyAudit(): Promise<void> {
  await connectDB();
  if (mongoose.connection.name !== 'school_management') {
    throw new Error(
      `Refusing to audit database "${mongoose.connection.name}". Expected production database "school_management".`,
    );
  }
  const database = mongoose.connection.db;
  if (!database) {
    throw new Error('MongoDB connection is ready but the database handle is unavailable.');
  }

  console.log(`Connected database: ${mongoose.connection.name}`);
  console.log('READ-ONLY AUDIT: no documents or indexes will be changed.');

  const existingCollections = new Set(
    (await database.listCollections({}, { nameOnly: true }).toArray()).map(collection => collection.name),
  );

  console.log('\n=== Existing index inventory ===');
  for (const collectionName of targetCollections) {
    if (!existingCollections.has(collectionName)) {
      console.log(`\n${collectionName}: collection not present`);
      continue;
    }
    const indexes = await database.collection(collectionName).listIndexes().toArray();
    console.log(`\n${collectionName}:`);
    console.log(JSON.stringify(indexes, null, 2));
  }

  console.log('\n=== Data integrity preflight ===');
  let findingCount = 0;
  for (const check of checks) {
    if (!existingCollections.has(check.collection)) {
      console.log(`\n[SKIPPED - COLLECTION MISSING] ${check.label} (${check.collection})`);
      continue;
    }
    const findings = await database.collection(check.collection).aggregate(check.pipeline).toArray();
    findingCount += findings.length;
    console.log(`\n[${findings.length === 0 ? 'CLEAN' : 'REVIEW REQUIRED'}] ${check.label}`);
    if (findings.length > 0) {
      console.log(JSON.stringify(findings, null, 2));
    }
  }

  console.log(`\nAudit complete. Total returned finding rows: ${findingCount}.`);
  console.log('This script did not create, drop, rebuild, update, or delete any database data or indexes.');
}

runReadOnlyAudit()
  .catch(error => {
    const message = error instanceof Error ? error.message : String(error);
    console.error('[Index Audit Failed]', sanitizeErrorMessage(message));
    process.exitCode = 1;
  })
  .finally(async () => {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.connection.close(false);
    }
  });
