import assert from 'node:assert/strict';
import test from 'node:test';
import { toPublicTeacherDirectory } from './publicTeacherDirectory.ts';
import type { TeacherDto } from './models/Teacher.ts';

function teacher(overrides: Partial<TeacherDto> = {}): TeacherDto {
  return {
    id: 'tch_001',
    name: 'Ayesha Khan',
    profile_photo: '',
    qualification: 'MSc',
    subject: 'Mathematics',
    specialization: 'Algebra',
    classes: ['Grade 9'],
    contact_no: '03000000000',
    email: 'private@example.test',
    joining_date: '2026-01-01',
    experience: '5 years',
    status: 'Active',
    bio: 'Mathematics teacher',
    ...overrides,
  };
}

test('public teacher directory includes active faculty only', () => {
  const result = toPublicTeacherDirectory([
    teacher(),
    teacher({ id: 'tch_pending', status: 'Pending' }),
    teacher({ id: 'tch_resigned', status: 'Resigned' }),
    teacher({ id: 'tch_leave', status: 'On Leave' }),
    teacher({ id: 'tch_suspended', status: 'Suspended' }),
  ]);

  assert.deepEqual(result.map(entry => entry.id), ['tch_001']);
});

test('public teacher directory never exposes private contact or identity fields', () => {
  const [entry] = toPublicTeacherDirectory([teacher()]);

  assert.ok(entry);
  assert.equal('email' in entry, false);
  assert.equal('contact_no' in entry, false);
  assert.equal('cnic' in entry, false);
  assert.equal('user_id' in entry, false);
});

test('public teacher directory returns a separate classes array', () => {
  const source = teacher();
  const [entry] = toPublicTeacherDirectory([source]);

  assert.ok(entry);
  assert.notEqual(entry.classes, source.classes);
});
