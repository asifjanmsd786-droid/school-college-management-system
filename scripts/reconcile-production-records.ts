import mongoose from 'mongoose';
import type { Document } from 'mongodb';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

let previousNodeEnv: string | undefined;

const auditStartedAt = new Date();
type AuditCheck = { collection: string; label: string; pipeline: Document[] };

export const reconciliationChecks: AuditCheck[] = [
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
  {
    collection: 'libraryloans',
    label: 'Library loans without a matching student',
    pipeline: [
      { $lookup: {
        from: 'students',
        let: { studentKey: '$student_id' },
        pipeline: [
          { $match: { $expr: { $and: [
            { $ne: ['$$studentKey', null] }, { $ne: ['$$studentKey', ''] },
            { $or: [
              { $eq: ['$record_id', '$$studentKey'] },
              { $eq: ['$admission_no', '$$studentKey'] },
              { $eq: [{ $toString: '$_id' }, '$$studentKey'] },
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
    collection: 'libraryloans',
    label: 'Library loans without a matching book',
    pipeline: [
      { $lookup: {
        from: 'librarybooks',
        let: { bookKey: '$book_id' },
        pipeline: [
          { $match: { $expr: { $and: [
            { $ne: ['$$bookKey', null] }, { $ne: ['$$bookKey', ''] },
            { $or: [
              { $eq: ['$book_id', '$$bookKey'] },
              { $eq: [{ $toString: '$_id' }, '$$bookKey'] },
            ] },
          ] } } },
          { $limit: 1 },
        ],
        as: 'matchedBook',
      } },
      { $match: { matchedBook: { $eq: [] } } },
      { $count: 'count' },
    ],
  },
  {
    collection: 'librarybooks',
    label: 'Library book available-copy counts outside total-copy bounds',
    pipeline: [
      { $match: { $expr: { $or: [
        { $lt: ['$available_copies', 0] },
        { $gt: ['$available_copies', '$total_copies'] },
      ] } } },
      { $count: 'count' },
    ],
  },
  {
    collection: 'transportassignments',
    label: 'Transport assignments without a matching student',
    pipeline: [
      { $lookup: {
        from: 'students',
        let: { studentKey: '$student_id' },
        pipeline: [
          { $match: { $expr: { $and: [
            { $ne: ['$$studentKey', null] }, { $ne: ['$$studentKey', ''] },
            { $or: [
              { $eq: ['$record_id', '$$studentKey'] },
              { $eq: ['$admission_no', '$$studentKey'] },
              { $eq: [{ $toString: '$_id' }, '$$studentKey'] },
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
    collection: 'transportassignments',
    label: 'Transport assignments without a matching route',
    pipeline: [
      { $lookup: {
        from: 'transportroutes',
        let: { routeKey: '$route_id' },
        pipeline: [
          { $match: { $expr: { $and: [
            { $ne: ['$$routeKey', null] }, { $ne: ['$$routeKey', ''] },
            { $or: [
              { $eq: ['$route_id', '$$routeKey'] },
              { $eq: [{ $toString: '$_id' }, '$$routeKey'] },
            ] },
          ] } } },
          { $limit: 1 },
        ],
        as: 'matchedRoute',
      } },
      { $match: { matchedRoute: { $eq: [] } } },
      { $count: 'count' },
    ],
  },
  {
    collection: 'transportroutes',
    label: 'Transport routes without a matching vehicle',
    pipeline: [
      { $lookup: {
        from: 'transportvehicles',
        let: { vehicleKey: '$vehicle_id' },
        pipeline: [
          { $match: { $expr: { $and: [
            { $ne: ['$$vehicleKey', null] }, { $ne: ['$$vehicleKey', ''] },
            { $or: [
              { $eq: ['$vehicle_id', '$$vehicleKey'] },
              { $eq: [{ $toString: '$_id' }, '$$vehicleKey'] },
            ] },
          ] } } },
          { $limit: 1 },
        ],
        as: 'matchedVehicle',
      } },
      { $match: { matchedVehicle: { $eq: [] } } },
      { $count: 'count' },
    ],
  },
  {
    collection: 'transportroutes',
    label: 'Transport route active-assignment counter mismatches',
    pipeline: [
      { $lookup: {
        from: 'transportassignments',
        let: { routeKey: '$route_id' },
        pipeline: [
          { $match: { $expr: { $and: [
            { $ne: ['$$routeKey', null] },
            { $ne: ['$$routeKey', ''] },
            { $eq: ['$route_id', '$$routeKey'] },
            { $eq: ['$status', 'Active'] },
          ] } } },
          { $count: 'activeCount' },
        ],
        as: 'assignmentCount',
      } },
      { $addFields: { computedActiveAssignments: { $ifNull: [{ $arrayElemAt: ['$assignmentCount.activeCount', 0] }, 0] } } },
      { $match: { $expr: { $ne: ['$active_assignments_count', '$computedActiveAssignments'] } } },
      { $count: 'count' },
    ],
  },
  {
    collection: 'homeworksubmissions',
    label: 'Homework submissions without a matching student',
    pipeline: [
      { $lookup: {
        from: 'students',
        let: { studentKey: '$student_id' },
        pipeline: [
          { $match: { $expr: { $and: [
            { $ne: ['$$studentKey', null] }, { $ne: ['$$studentKey', ''] },
            { $or: [
              { $eq: ['$record_id', '$$studentKey'] },
              { $eq: ['$admission_no', '$$studentKey'] },
              { $eq: [{ $toString: '$_id' }, '$$studentKey'] },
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
    collection: 'homeworksubmissions',
    label: 'Homework submissions without a matching homework task',
    pipeline: [
      { $lookup: {
        from: 'homeworks',
        let: { homeworkKey: '$homework_id' },
        pipeline: [
          { $match: { $expr: { $and: [
            { $ne: ['$$homeworkKey', null] }, { $ne: ['$$homeworkKey', ''] },
            { $or: [
              { $eq: ['$homework_id', '$$homeworkKey'] },
              { $eq: [{ $toString: '$_id' }, '$$homeworkKey'] },
            ] },
          ] } } },
          { $limit: 1 },
        ],
        as: 'matchedHomework',
      } },
      { $match: { matchedHomework: { $eq: [] } } },
      { $count: 'count' },
    ],
  },
  {
    collection: 'results',
    label: 'Exam results without a matching student',
    pipeline: [
      { $lookup: {
        from: 'students',
        let: { studentKey: '$student_id' },
        pipeline: [
          { $match: { $expr: { $and: [
            { $ne: ['$$studentKey', null] }, { $ne: ['$$studentKey', ''] },
            { $or: [
              { $eq: ['$record_id', '$$studentKey'] },
              { $eq: ['$admission_no', '$$studentKey'] },
              { $eq: [{ $toString: '$_id' }, '$$studentKey'] },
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
    collection: 'results',
    label: 'Exam results without a matching exam',
    pipeline: [
      { $lookup: {
        from: 'exams',
        let: { examKey: '$exam_id' },
        pipeline: [
          { $match: { $expr: { $and: [
            { $ne: ['$$examKey', null] }, { $ne: ['$$examKey', ''] },
            { $or: [
              { $eq: ['$record_id', '$$examKey'] },
              { $eq: [{ $toString: '$_id' }, '$$examKey'] },
            ] },
          ] } } },
          { $limit: 1 },
        ],
        as: 'matchedExam',
      } },
      { $match: { matchedExam: { $eq: [] } } },
      { $count: 'count' },
    ],
  },
  {
    collection: 'teacherassignments',
    label: 'Teacher assignments without a matching teacher',
    pipeline: [
      { $lookup: {
        from: 'teachers',
        let: { teacherKey: '$teacher_id' },
        pipeline: [
          { $match: { $expr: { $and: [
            { $ne: ['$$teacherKey', null] }, { $ne: ['$$teacherKey', ''] },
            { $or: [
              { $eq: ['$record_id', '$$teacherKey'] },
              { $eq: ['$user_id', '$$teacherKey'] },
              { $eq: [{ $toString: '$_id' }, '$$teacherKey'] },
            ] },
          ] } } },
          { $limit: 1 },
        ],
        as: 'matchedTeacher',
      } },
      { $match: { matchedTeacher: { $eq: [] } } },
      { $count: 'count' },
    ],
  },
  {
    collection: 'enrollments',
    label: 'Enrollments without a matching student',
    pipeline: [
      { $lookup: {
        from: 'students',
        let: { studentKey: '$student_id' },
        pipeline: [
          { $match: { $expr: { $and: [
            { $ne: ['$$studentKey', null] }, { $ne: ['$$studentKey', ''] },
            { $or: [
              { $eq: ['$record_id', '$$studentKey'] },
              { $eq: ['$admission_no', '$$studentKey'] },
              { $eq: [{ $toString: '$_id' }, '$$studentKey'] },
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
];

async function runReadOnlyReconciliation(): Promise<void> {
  previousNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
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

  for (const check of reconciliationChecks) {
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

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runReadOnlyReconciliation()
  .catch(async error => {
    const { sanitizeErrorMessage } = await import('../server/config/db.ts');
    const message = error instanceof Error ? error.message : String(error);
    console.error('[Read-only reconciliation failed]', sanitizeErrorMessage(message));
    process.exitCode = 1;
  })
  .finally(async () => {
    if (mongoose.connection.readyState !== 0) await mongoose.connection.close(false);
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  });
}
