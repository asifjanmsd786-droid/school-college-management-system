import test from 'node:test';
import assert from 'node:assert/strict';
import { isTeacherAssignedToClassSectionAndSubject, type TeacherAssignmentScope } from './teacherHomeworkAccess.ts';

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
