import test from 'node:test';
import assert from 'node:assert/strict';
import { AttendanceCorrectionRequestModel } from './models/AttendanceCorrectionRequest.ts';

test('attendance correction schema keeps only purposeful indexes', () => {
  const indexes = AttendanceCorrectionRequestModel.schema.indexes();
  const byName = new Map(indexes.map(([keys, options]) => [options.name || Object.entries(keys).map(([key, direction]) => `${key}_${direction}`).join('_'), { keys, options }]));

  assert.equal(AttendanceCorrectionRequestModel.schema.options.autoIndex, false);
  assert.deepEqual(byName.get('request_id_1')?.keys, { request_id: 1 });
  assert.equal(byName.get('request_id_1')?.options.unique, true);
  assert.deepEqual(byName.get('status_1')?.keys, { status: 1 });
  assert.deepEqual(byName.get('student_id_1_date_1_status_1')?.keys, {
    student_id: 1, date: 1, status: 1,
  });
  assert.deepEqual(byName.get('requested_by_user_id_1_created_at_-1')?.keys, {
    requested_by_user_id: 1, created_at: -1,
  });

  const pending = byName.get('student_id_1_date_1_pending_unique');
  assert.deepEqual(pending?.keys, { student_id: 1, date: 1 });
  assert.equal(pending?.options.unique, true);
  assert.deepEqual(pending?.options.partialFilterExpression, { status: 'Pending' });

  assert.equal(byName.has('student_id_1'), false, 'student_id is covered by compound indexes');
  assert.equal(byName.has('requested_by_user_id_1'), false, 'requester is covered by its sorted compound index');
});
