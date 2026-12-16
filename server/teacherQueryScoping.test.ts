import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildTeacherClassSectionFilter,
  buildTeacherTimetableFilter,
} from './teacherDashboardScope.ts';
import { isTeacherAssignedToClassSection } from './teacherHomeworkAccess.ts';

test('teacher dashboard scope limits class and section queries to assigned sections', () => {
  const filter = buildTeacherClassSectionFilter(
    ['Class 9', 'Grade 10'],
    [
      { class_name: 'Grade 9', section: 'A', subject: 'Mathematics' },
      { class_name: 'Class 9', section: 'Section B', subject: 'English' },
      { class_name: 'Class 10', section: 'C', subject: 'Science' },
    ]
  );

  assert.equal(filter.$or.length, 2);
  assert.equal(filter.$or[0].class_name.test('Grade 9'), true);
  assert.equal(filter.$or[0].class_name.test('Class 10'), false);
  assert.deepEqual(filter.$or[0].section?.$in?.map(regex => regex.test('Section A')), [true, false]);
  assert.equal(filter.$or[0].section?.$in?.some(regex => regex.test('C')), false);
  assert.equal(filter.$or[1].class_name.test('Class 10'), true);
  assert.deepEqual(filter.$or[1].section?.$in?.map(regex => regex.test('C')), [true]);
});

test('legacy class-wide assignments fail closed instead of granting every section', () => {
  const filter = buildTeacherClassSectionFilter(
    ['Class 8'],
    [{ class_name: 'Grade 8', section: '', subject: 'Mathematics' }]
  );

  assert.deepEqual(filter, { $or: [] });
});

test('profile classes without assignment rows fail closed', () => {
  const filter = buildTeacherClassSectionFilter(['Class 7'], []);

  assert.deepEqual(filter, { $or: [] });
});

test('teacher access requires an explicit matching section assignment', () => {
  const assignedClasses = ['Class 9'];
  assert.equal(isTeacherAssignedToClassSection(assignedClasses, [], 'Class 9', 'A'), false);
  assert.equal(isTeacherAssignedToClassSection(
    assignedClasses, [{ class_name: 'Class 9', section: '' }], 'Class 9', 'A'
  ), false);
  assert.equal(isTeacherAssignedToClassSection(
    assignedClasses, [{ class_name: 'Class 9', section: 'Section A', subject: 'Mathematics' }], 'Class 9', 'A'
  ), true);
  assert.equal(isTeacherAssignedToClassSection(
    assignedClasses, [{ class_name: 'Class 9', section: 'A', subject: 'Mathematics' }], 'Class 9', 'B'
  ), false);
});

test('empty teacher assignment scope matches no records', () => {
  const filter = buildTeacherClassSectionFilter([], []);

  assert.deepEqual(filter, { $or: [] });
});

test('teacher timetable query is restricted by teacher name and class-section scope', () => {
  const scope = buildTeacherClassSectionFilter(
    ['Class 9'],
    [{ class_name: 'Class 9', section: 'A' }]
  );
  const filter = buildTeacherTimetableFilter('Ayesha Khan', scope);

  assert.equal(filter.teacher_name.test('ayesha khan'), true);
  assert.equal(filter.teacher_name.test('Another Teacher'), false);
  assert.equal(filter.$or[0].class_name.test('Class 9'), true);
  assert.equal(filter.$or[0].section?.$in?.[0].test('A'), true);
});
