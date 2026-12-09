import test from 'node:test';
import assert from 'node:assert/strict';
import { isTeacherAssignedToClassSection } from './teacherHomeworkAccess.ts';

test('legacy teacher profiles without assignment rows continue to use their class list', () => {
  assert.equal(isTeacherAssignedToClassSection(['Class 7'], [], 'Grade 7', 'A'), true);
  assert.equal(isTeacherAssignedToClassSection(['Class 7'], [], 'Class 8', 'A'), false);
});

test('a stale teacher class-list entry cannot grant access once assignment rows exist', () => {
  const assignments = [{ class_name: 'Class 8', section: 'A', subject: 'Mathematics' }];
  assert.equal(isTeacherAssignedToClassSection(['Class 7', 'Class 8'], assignments, 'Class 7', 'A'), false);
});

test('assignment rows grant access to their class even if the legacy class list is stale', () => {
  const assignments = [{ class_name: 'Grade 7', section: 'A', subject: 'Mathematics' }];
  assert.equal(isTeacherAssignedToClassSection([], assignments, 'Class 7', 'A'), true);
});

test('section-specific assignments do not grant access to another section', () => {
  const assignments = [{ class_name: 'Class 7', section: 'A', subject: 'Mathematics' }];
  assert.equal(isTeacherAssignedToClassSection(['Class 7'], assignments, 'Class 7', 'A'), true);
  assert.equal(isTeacherAssignedToClassSection(['Class 7'], assignments, 'Class 7', 'B'), false);
});

test('legacy class-level assignment rows without a section remain compatible', () => {
  const assignments = [{ class_name: 'Class 7', section: '', subject: 'Mathematics' }];
  assert.equal(isTeacherAssignedToClassSection(['Class 7'], assignments, 'Class 7', 'A'), true);
});
