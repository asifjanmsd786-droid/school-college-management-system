import mongoose from 'mongoose';
import type { Document } from 'mongodb';

process.env.NODE_ENV = 'production';

const auditStartedAt = new Date();
type AuditCheck = { collection: string; label: string; pipeline: Document[] };

const checks: AuditCheck[] = [
  {
    collection: 'students',
    label: 'Duplicate non-empty admission numbers',
    pipeline: [
      { $match: { admission_no: { $type: 'string', $ne: '' } } },
      { $group: { _id: '$admission_no', count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
    ],
  },
  {
    collection: 'students',
    label: 'Duplicate class, section and roll-number combinations',
    pipeline: [
      { $match: { roll_no: { $type: 'string', $ne: '' } } },
      { $group: { _id: { class_name: '$class_name', section: '$section', roll_no: '$roll_no' }, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
    ],
  },
  {
    collection: 'attendances',
    label: 'Attendance rows without a matching student',
    pipeline: [
      { $lookup: {
        from: 'students',
        let: { studentKey: { $toString: '$student_id' } },
        pipeline: [
          { $match: { $expr: { $and: [
            { $ne: ['$studentKey', null] },
            { $ne: ['$studentKey', ''] },
            { $or: [
              { $eq: [{ $ifNull: ['$record_id', ''] }, '$studentKey'] },
              { $eq: [{ $ifNull: ['$admission_no', ''] }, '$studentKey'] },
              { $eq: [{ $toString: '$_id' }, '$studentKey'] },
            ] },
          ] } } },
          { $limit: 1 },
        ],
        as: 'matchedStudent',
      } },
      { $match: { matchedStudent: { $eq: [] } } },
      { $count: 'count' },
    ],
  },
  {
    collection: 'fees',
    label: 'Fee vouchers without a matching student',
    pipeline: [
      { $lookup: {
        from: 'students',
        let: { studentKey: { $toString: '$student_id' } },
        pipeline: [
          { $match: { $expr: { $and: [
            { $ne: ['$studentKey', null] },
            { $ne: ['$studentKey', ''] },
            { $or: [
              { $eq: [{ $ifNull: ['$record_id', ''] }, '$studentKey'] },
              { $eq: [{ $ifNull: ['$admission_no', ''] }, '$studentKey'] },
              { $eq: [{ $toString: '$_id' }, '$studentKey'] },
            ] },
          ] } } },
          { $limit: 1 },
        ],
        as: 'matchedStudent',
      } },
      { $match: { matchedStudent: { $eq: [] } } },
      { $count: 'count' },
    ],
  },
  {
    collection: 'parents',
    label: 'Parent-child links without a matching student',
    pipeline: [
      { $unwind: { path: '$linked_students', preserveNullAndEmptyArrays: false } },
      { $lookup: {
        from: 'students',
        let: { studentKey: { $toString: '$linked_students' } },
        pipeline: [
          { $match: { $expr: { $and: [
            { $ne: ['$studentKey', null] },
            { $ne: ['$studentKey', ''] },
            { $or: [
              { $eq: [{ $ifNull: ['$record_id', ''] }, '$studentKey'] },
              { $eq: [{ $ifNull: ['$admission_no', ''] }, '$studentKey'] },
              { $eq: [{ $toString: '$_id' }, '$studentKey'] },
            ] },
          ] } } },
          { $limit: 1 },
        ],
        as: 'matchedStudent',
      } },
      { $match: { matchedStudent: { $eq: [] } } },
      { $count: 'count' },
    ],
  },
  {
    collection: 'feepayments',
    label: 'Fee payments without a matching voucher',
    pipeline: [
      { $lookup: {
        from: 'fees',
        let: { feeKey: { $toString: '$fee_id' } },
        pipeline: [
          { $match: { $expr: { $or: [
            { $eq: [{ $ifNull: ['$voucher_id', ''] }, '$$feeKey'] },
            { $eq: [{ $toString: '$_id' }, '$$feeKey'] },
          ] } } },
          { $limit: 1 },
        ],
        as: 'matchedFee',
      } },
      { $match: { matchedFee: { $eq: [] } } },
      { $count: 'count' },
    ],
  },
  {
    collection: 'feerefunds',
    label: 'Refunds without a matching payment',
    pipeline: [
      { $lookup: {
        from: 'feepayments',
        let: { paymentKey: { $toString: '$payment_id' }, paymentReference: '$payment_reference' },
        pipeline: [
          { $match: { $expr: { $and: [
            { $or: [
              { $and: [{ $ne: ['$paymentKey', null] }, { $eq: [{ $toString: '$_id' }, '$paymentKey'] }] },
              { $and: [{ $ne: ['$paymentReference', null] }, { $ne: ['$paymentReference', ''] }, { $eq: ['$payment_reference', '$paymentReference'] }] },
            ] },
          ] } } },
          { $limit: 1 },
        ],
        as: 'matchedPayment',
      } },
      { $match: { matchedPayment: { $eq: [] } } },
      { $count: 'count' },
    ],
  },
  {
    collection: 'fees',
    label: 'Fee voucher paid/pending arithmetic mismatches',
    pipeline: [
      { $match: { $expr: { $ne: [
        { $round: [{ $subtract: ['$total_amount', '$paid_amount'] }, 2] },
        { $round: ['$pending_amount', 2] },
      ] } } },
      { $count: 'count' },
    ],
  },
  {
    collection: 'attendances',
    label: 'Duplicate attendance rows for the same student and date',
    pipeline: [
      { $group: { _id: { student_id: '$student_id', date: '$date' }, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
      { $count: 'count' },
    ],
  },
  {
    collection: 'fees',
    label: 'Duplicate non-empty voucher IDs',
    pipeline: [
      { $match: { voucher_id: { $type: 'string', $ne: '' } } },
      { $group: { _id: '$voucher_id', count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
      { $count: 'count' },
    ],
  },
  {
    collection: 'feepayments',
    label: 'Duplicate payment references',
    pipeline: [
      { $match: { payment_reference: { $type: 'string', $ne: '' } } },
      { $group: { _id: '$payment_reference', count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
      { $count: 'count' },
    ],
  },
];

async function runReadOnlyReconciliation(): Promise<void> {
  if (!process.env.MONGODB_URI?.trim()) {
    throw new Error('MONGODB_URI is required. Configure it locally; never paste it into chat or commit it.');
  }
  const { connectDB } = await import('../server/config/db.ts');
  await connectDB();

  if (mongoose.connection.name !== 'school_management') {
    throw new Error(
      `Refusing to reconcile database "${mongoose.connection.name}". Expected "school_management".`,
    );
  }
  const database = mongoose.connection.db;
  if (!database) throw new Error('MongoDB connection is ready but the database handle is unavailable.');

  console.log(`Read-only reconciliation started: ${auditStartedAt.toISOString()}`);
  console.log(`Database target: ${mongoose.connection.name}`);
  console.log('READ-ONLY: this script performs aggregate reads only; it never inserts, updates, deletes, or changes indexes.');

  const existingCollections = new Set(
    (await database.listCollections({}, { nameOnly: true }).toArray()).map(collection => collection.name),
  );
  let totalFindingRows = 0;

  for (const check of checks) {
    if (!existingCollections.has(check.collection)) {
      console.log(`[SKIPPED] ${check.label}: collection "${check.collection}" is not present.`);
      continue;
    }
    const result = await database.collection(check.collection)
      .aggregate(check.pipeline, { maxTimeMS: 30000, allowDiskUse: false })
      .toArray();
    const count = Number(result[0]?.count || 0);
    totalFindingRows += count;
    console.log(`[${count === 0 ? 'CLEAN' : 'REVIEW REQUIRED'}] ${check.label}: ${count}`);
  }

  console.log(`Reconciliation finished. Total finding rows: ${totalFindingRows}.`);
  console.log('No school records or database indexes were modified.');
}

runReadOnlyReconciliation()
  .catch(async error => {
    const { sanitizeErrorMessage } = await import('../server/config/db.ts');
    const message = error instanceof Error ? error.message : String(error);
    console.error('[Read-only reconciliation failed]', sanitizeErrorMessage(message));
    process.exitCode = 1;
  })
  .finally(async () => {
    if (mongoose.connection.readyState !== 0) await mongoose.connection.close(false);
  });
