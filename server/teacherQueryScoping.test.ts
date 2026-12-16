import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildTeacherClassSectionFilter,
  buildTeacherExplicitSectionFilter,
  buildTeacherTimetableFilter,
} from './teacherDashboardScope.ts';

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
  assert.deepEqual(filter.$or[0].section?.$in?.map(regex => regex.test('Section A')), [true, false]);
  assert.equal(filter.$or[0].section?.$in?.some(regex => regex.test('C')), false);
  assert.equal(filter.$or[1].class_name.test('Class 10'), true);
  assert.deepEqual(filter.$or[1].section?.$in?.map(regex => regex.test('C')), [true]);
});

test('legacy class-level teacher assignments continue to include all sections in that class', () => {
  const filter = buildTeacherClassSectionFilter(
    ['Class 8'],
    [{ class_name: 'Grade 8', section: '' }]
  );

  assert.equal(filter.$or.length, 1);
  assert.equal('section' in filter.$or[0], false);
});

test('profile classes without assignment rows retain existing class-wide access', () => {
  const filter = buildTeacherClassSectionFilter(['Class 7'], []);

  assert.equal(filter.$or.length, 1);
  assert.equal('section' in filter.$or[0], false);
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
  assert.deepEqual(filter.$or[0].section?.$in?.map(regex => regex.test('A')), [true]);
  assert.equal(filter.$or[1].class_name.test('Class 9'), true);
  assert.deepEqual(filter.$or[1].section?.$in?.map(regex => regex.test('B')), [true]);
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
