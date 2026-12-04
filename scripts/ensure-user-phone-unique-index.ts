import mongoose from 'mongoose';
import { UserModel } from '../server/models/User.ts';

const uri = process.env.MONGODB_URI || '';
const apply = process.argv.includes('--apply');

if (!uri) {
  throw new Error('MONGODB_URI must be provided locally by the operator. No connection string is printed.');
}

const indexName = 'user_phone_non_empty_unique';

try {
  await mongoose.connect(uri);

  // The unique index is on the stored phone string. Refuse rollout when legacy
  // values contain surrounding whitespace so the preflight and index compare
  // the same canonical value. Never rewrite user records automatically.
  const nonCanonicalPhones = await UserModel.aggregate([
    { $match: { phone: { $type: 'string', $ne: '' } } },
    { $set: { trimmedPhone: { $trim: { input: '$phone' } } } },
    { $match: { $expr: { $ne: ['$phone', '$trimmedPhone'] } } },
    { $project: { record_id: 1, role: 1, phone: 1 } },
  ]);

  const duplicateGroups = await UserModel.aggregate([
    { $set: { normalizedPhone: { $trim: { input: { $ifNull: ['$phone', ''] } } } } },
    { $match: { normalizedPhone: { $ne: '' } } },
    {
      $group: {
        _id: '$normalizedPhone',
        count: { $sum: 1 },
        accounts: { $push: { record_id: '$record_id', role: '$role' } },
      },
    },
    { $match: { count: { $gt: 1 } } },
    { $sort: { count: -1, _id: 1 } },
  ]);

  if (duplicateGroups.length || nonCanonicalPhones.length) {
    const duplicateReport = duplicateGroups.map((group: any) => ({
      phone: `••••${String(group._id).slice(-4)}`,
      duplicateAccounts: group.count,
      accounts: group.accounts,
    }));
    const nonCanonicalReport = nonCanonicalPhones.map((account: any) => ({
      phone: `••••${String(account.phone || '').trim().slice(-4)}`,
      record_id: account.record_id,
      role: account.role,
      issue: 'stored phone contains leading/trailing whitespace',
    }));
    console.error('Phone uniqueness index NOT created. Resolve these records manually first:');
    if (duplicateReport.length) console.error('Duplicate normalized phone numbers:', JSON.stringify(duplicateReport, null, 2));
    if (nonCanonicalReport.length) console.error('Non-canonical stored phone numbers:', JSON.stringify(nonCanonicalReport, null, 2));
    console.error('This script never edits or deletes account records.');
    process.exitCode = 2;
  } else if (!apply) {
    console.log('Preflight passed: no duplicate or non-canonical non-empty phone numbers found.');
    console.log(`Dry run only. Re-run with --apply to create index "${indexName}".`);
  } else {
    await UserModel.collection.createIndex(
      { phone: 1 },
      {
        name: indexName,
        unique: true,
        partialFilterExpression: { phone: { $type: 'string', $gt: '' } },
      },
    );
    console.log(`Created unique partial index "${indexName}".`);
  }
} finally {
  await mongoose.disconnect();
}
