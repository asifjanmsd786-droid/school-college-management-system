import assert from 'node:assert/strict';
import test from 'node:test';
import { canTeacherUploadStudentDocument } from './teacherUploadAccess.ts';

const assignments = [
  { class_name: 'Class 8', section: 'A', subject: 'Mathematics' },
];

test('allows upload for a student in an assigned class and section', () => {
  assert.equal(canTeacherUploadStudentDocument(['Class 8'], assignments, { class_name: '8', section: 'A' }), true);
});

test('rejects upload for a student in an unassigned section', () => {
  assert.equal(canTeacherUploadStudentDocument(['Class 8'], assignments, { class_name: '8', section: 'B' }), false);
});

test('rejects upload for a student in an unassigned class', () => {
  assert.equal(canTeacherUploadStudentDocument(['Class 8'], assignments, { class_name: 'Class 9', section: 'A' }), false);
});

test('rejects class-only legacy profile access without an explicit section assignment', () => {
  assert.equal(canTeacherUploadStudentDocument(['Class 8'], [], { class_name: 'Class 8', section: 'A' }), false);
});

test('rejects a class-level assignment with no section', () => {
  assert.equal(
    canTeacherUploadStudentDocument(
      ['Class 8'],
      [{ class_name: 'Class 8', section: '', subject: 'Mathematics' }],
      { class_name: 'Class 8', section: 'A' }
    ),
    false
  );
});

test('rejects when the teacher has section assignments only for another class', () => {
  assert.equal(
    canTeacherUploadStudentDocument(
      ['Class 8'],
      [{ class_name: 'Class 9', section: 'A', subject: 'Mathematics' }],
      { class_name: 'Class 8', section: 'A' }
    ),
    false
  );
});

test('rejects missing class or section data', () => {
  assert.equal(canTeacherUploadStudentDocument(['Class 8'], assignments, { class_name: '', section: 'A' }), false);
  assert.equal(canTeacherUploadStudentDocument(['Class 8'], assignments, { class_name: 'Class 8', section: '' }), false);
});
