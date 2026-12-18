import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildTeacherClassSectionFilter,
  buildTeacherExplicitSectionFilter,
  buildTeacherTimetableFilter,
} from './teacherDashboardScope.ts';
import { isTeacherAssignedToClassSection, mergeTeacherAssignedClasses } from './teacherHomeworkAccess.ts';


test('teacher class scope includes explicit assignment classes missing from the profile', () => {
  const classes = mergeTeacherAssignedClasses(
    [],
    [{ class_name: 'Class 10' }, { class_name: 'Class 10' }]
  );

  assert.deepEqual(classes, ['Class 10']);
  assert.equal(isTeacherAssignedToClassSection(
    classes,
    [{ class_name: 'Class 10', section: 'A', subject: 'English' }],
    'Class 10',
    'A'
  ), true);
});

test('teacher dashboard scope limits class and section queries to assigned sections', () => {
  const filter = buildTeacherClassSectionFilter(
    ['Class 9', 'Grade 10'],
    [
      { class_name: 'Grade 9', section: 'A' },
      { class_name: 'Class 9', section: 'Section B' },
      { class_name: 'Class 10', section: 'C' },
    ]
  );

  assert.equal(filter.$or.length, 2);
  assert.equal(filter.$or[0].class_name.test('Grade 9'), true);
  assert.equal(filter.$or[0].class_name.test('Class 10'), false);
  assert.equal(filter.$or[0].section?.$in?.some(regex => regex instanceof RegExp && regex.test('Section A')), true);
  assert.equal(filter.$or[0].section?.$in?.some(regex => regex instanceof RegExp && regex.test('C')), false);
  assert.equal(filter.$or[1].class_name.test('Class 10'), true);
  assert.deepEqual(filter.$or[1].section?.$in?.map(regex => regex instanceof RegExp && regex.test('C')), [true]);
});

test('legacy class-wide assignments fail closed instead of granting every section', () => {
  const filter = buildTeacherClassSectionFilter(
    ['Class 8'],
    [{ class_name: 'Grade 8', section: '' }]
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
    assignedClasses, [{ class_name: 'Class 9', section: '', subject: 'Mathematics' }], 'Class 9', 'A'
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
  const filter = buildTeacherTimetableFilter(['Ayesha Khan', 'Ms Ayesha Khan'], scope);

  assert.equal(filter.teacher_name.$in.some(regex => regex.test('ayesha khan')), true);
  assert.equal(filter.teacher_name.$in.some(regex => regex.test('Another Teacher')), false);
  assert.equal(filter.$or[0].class_name.test('Class 9'), true);
  const firstSectionMatcher = filter.$or[0].section?.$in?.[0];
  assert.equal(firstSectionMatcher instanceof RegExp && firstSectionMatcher.test('A'), true);
});
test('teacher AI context includes only explicitly assigned class sections', () => {
  const filter = buildTeacherExplicitSectionFilter(
    ['Class 8', 'Class 9'],
    [
      { class_name: 'Grade 8', section: 'A' },
      { class_name: 'Class 8', section: '' },
      { class_name: 'Class 9', section: 'Section B' },
      { class_name: 'Class 10', section: 'A' },
    ]
  );

  assert.equal(filter.$or.length, 2);
  assert.equal(filter.$or[0].class_name.test('Class 8'), true);
  assert.equal(filter.$or[0].section?.$in?.some(regex => regex instanceof RegExp && regex.test('A')), true);
  assert.equal(filter.$or[0].section?.$in?.some(value => value === null), true);
  assert.equal(filter.$or[1].class_name.test('Class 9'), true);
  assert.deepEqual(filter.$or[1].section?.$in?.map(regex => regex instanceof RegExp && regex.test('B')), [true]);
});

test('teacher AI context fails closed for class-only legacy assignments', () => {
  const filter = buildTeacherExplicitSectionFilter(
    ['Class 8'],
    [{ class_name: 'Class 8', section: '' }]
  );

  assert.deepEqual(filter, { $or: [] });
});

test('teacher AI context fails closed when no explicit section assignment exists', () => {
  const filter = buildTeacherExplicitSectionFilter(['Class 8'], []);

  assert.deepEqual(filter, { $or: [] });
});

test('teacher class access accepts catalog-equivalent punctuation variants without widening numeric classes', () => {
  assert.equal(isTeacherAssignedToClassSection(
    ['F.Sc'], [{ class_name: 'FSc', section: 'A', subject: 'Mathematics' }], 'FSc', 'Section A'
  ), true);
  assert.equal(isTeacherAssignedToClassSection(
    ['Class 1'], [{ class_name: 'Class 1', section: 'A', subject: 'Mathematics' }], 'Class 10', 'A'
  ), false);
});

test('legacy records with no section are treated as Section A only', () => {
  const filter = buildTeacherClassSectionFilter(
    ['Class 10'],
    [{ class_name: 'Class 10', section: 'A' }]
  );

  const allowedSections = filter.$or[0].section?.$in || [];
  assert.equal(allowedSections.some(value => value === null), true);
  assert.equal(allowedSections.some(value => value instanceof RegExp && value.test('')), true);
  assert.equal(allowedSections.some(value => value instanceof RegExp && value.test('B')), false);
});

test('teacher timetable name matching tolerates honorific and subject-label variants', () => {
  const scope = buildTeacherClassSectionFilter(
    ['Class 10'],
    [{ class_name: 'Class 10', section: 'A' }]
  );
  const filter = buildTeacherTimetableFilter(['Usman Khan', 'Mr Usman Khan (English)'], scope);

  assert.equal(filter.teacher_name.$in.some(regex => regex.test('Mr. Usman Khan')), true);
  assert.equal(filter.teacher_name.$in.some(regex => regex.test('Usman Khan')), true);
  assert.equal(filter.teacher_name.$in.some(regex => regex.test('Another Teacher')), false);
});
