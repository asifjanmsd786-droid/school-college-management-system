import test from 'node:test';
import assert from 'node:assert/strict';
import { isTeacherAssignedToClassSection, isTeacherSubjectAssigned, isTeacherAssignedToClassSectionAndSubject, type TeacherAssignmentScope } from './teacherHomeworkAccess.ts';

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

test('teacher subject access is restricted to an exact normalized assigned subject', () => {
  assert.equal(isTeacherSubjectAssigned('', ['Mathematics'], ' mathematics '), true);
  assert.equal(isTeacherSubjectAssigned('', ['Mathematics'], 'Physics'), false);
  assert.equal(isTeacherSubjectAssigned('Science', [], 'Physics'), false);
});

test('legacy class-level assignment rows retain their subject scope across sections', () => {
  assert.equal(isTeacherSubjectAssigned('', ['Computer Science'], 'Computer Science'), true);
  assert.equal(isTeacherSubjectAssigned('', ['Computer Science'], 'Mathematics'), false);
});

test('class, section and subject authorization requires one matching assignment scope', async () => {
  const { isTeacherAssignedToClassSectionAndSubject } = await import('./teacherHomeworkAccess.ts');
  const teacher = { classes: ['Class 7', 'Class 8'], subject: 'Mathematics' };
  const assignments = [{ class_name: 'Class 7', section: 'A', subject: 'Mathematics' }];
  assert.equal(isTeacherAssignedToClassSectionAndSubject(teacher, assignments, 'Class 7', 'A', 'Mathematics'), true);
  assert.equal(isTeacherAssignedToClassSectionAndSubject(teacher, assignments, 'Class 7', 'A', 'Physics'), false);
  assert.equal(isTeacherAssignedToClassSectionAndSubject(teacher, assignments, 'Class 7', 'B', 'Mathematics'), false);
  assert.equal(isTeacherAssignedToClassSectionAndSubject(teacher, assignments, 'Class 8', 'A', 'Mathematics'), false);
});

test('legacy teacher without assignment rows can use profile subject for legacy class scope', async () => {
  const { isTeacherAssignedToClassSectionAndSubject } = await import('./teacherHomeworkAccess.ts');
  const teacher = { classes: ['Class 7'], subject: 'Mathematics' };
  assert.equal(isTeacherAssignedToClassSectionAndSubject(teacher, [], 'Class 7', 'A', 'Mathematics'), true);
  assert.equal(isTeacherAssignedToClassSectionAndSubject(teacher, [], 'Class 7', 'A', 'Physics'), false);
});



test('homework scope requires the teacher to match class, section and subject', () => {
  const teacher = { classes: ['Class 5'], subject: 'Math' };
  const assignments: TeacherAssignmentScope[] = [
    { class_name: 'Class 5', section: 'A', subject: 'Math' },
    { class_name: 'Class 5', section: 'B', subject: 'Science' },
  ];
  assert.equal(isTeacherAssignedToClassSectionAndSubject(teacher, assignments, 'Class 5', 'A', 'Math'), true);
  assert.equal(isTeacherAssignedToClassSectionAndSubject(teacher, assignments, 'Class 5', 'A', 'Science'), false);
  assert.equal(isTeacherAssignedToClassSectionAndSubject(teacher, assignments, 'Class 5', 'B', 'Science'), true);
  assert.equal(isTeacherAssignedToClassSectionAndSubject(teacher, assignments, 'Class 5', 'C', 'Math'), false);
});

test('legacy class-wide assignments retain subject access across sections', () => {
  const teacher = { classes: ['Class 6'], subject: '' };
  const assignments: TeacherAssignmentScope[] = [
    { class_name: 'Class 6', section: '', subject: 'English' },
  ];
  assert.equal(isTeacherAssignedToClassSectionAndSubject(teacher, assignments, 'Class 6', 'A', 'English'), true);
  assert.equal(isTeacherAssignedToClassSectionAndSubject(teacher, assignments, 'Class 6', 'B', 'Math'), false);
});

test('legacy teacher profiles without assignment rows use their declared subject only', () => {
  const teacher = { classes: ['Class 7'], subject: 'Science' };
  assert.equal(isTeacherAssignedToClassSectionAndSubject(teacher, [], 'Class 7', 'A', 'Science'), true);
  assert.equal(isTeacherAssignedToClassSectionAndSubject(teacher, [], 'Class 7', 'A', 'Math'), false);
});

test('assignment rows revoke stale class-list access in the results authorization helper', () => {
  const teacher = { classes: ['Class 7', 'Class 8'], subject: 'Math' };
  const assignments: TeacherAssignmentScope[] = [
    { class_name: 'Class 8', section: 'A', subject: 'Math' },
  ];
  assert.equal(isTeacherAssignedToClassSectionAndSubject(teacher, assignments, 'Class 7', 'A', 'Math'), false);
});

test('profile subject cannot widen an existing class and section assignment', () => {
  const teacher = { classes: ['Class 5'], subject: 'Math' };
  const assignments: TeacherAssignmentScope[] = [
    { class_name: 'Class 5', section: 'A', subject: 'Math' },
    { class_name: 'Class 5', section: 'B', subject: 'Science' },
  ];
  assert.equal(isTeacherAssignedToClassSectionAndSubject(teacher, assignments, 'Class 5', 'B', 'Math'), false);
  assert.equal(isTeacherAssignedToClassSectionAndSubject(teacher, assignments, 'Class 5', 'B', 'Science'), true);
});
