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

  if (duplicateGroups.length) {
    const report = duplicateGroups.map((group: any) => ({
      phone: `••••${String(group._id).slice(-4)}`,
      duplicateAccounts: group.count,
      accounts: group.accounts,
    }));
    console.error('Phone uniqueness index NOT created. Resolve these duplicate records first:');
    console.error(JSON.stringify(report, null, 2));
    process.exitCode = 2;
  } else if (!apply) {
    console.log('Preflight passed: no duplicate non-empty phone numbers found.');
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
