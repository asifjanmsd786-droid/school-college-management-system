import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeAcademicClassName, normalizeAcademicSectionName } from './classAccess.ts';

test('class labels normalize formatting-only differences', () => {
  assert.equal(normalizeAcademicClassName('F.Sc'), normalizeAcademicClassName('FSc'));
  assert.equal(normalizeAcademicClassName('Grade 10'), normalizeAcademicClassName('Class 10'));
  assert.equal(normalizeAcademicClassName('  f.sc   pre-medical '), 'fscpremedical');
});

test('distinct academic classes do not collapse to the same key', () => {
  assert.notEqual(normalizeAcademicClassName('Class 1'), normalizeAcademicClassName('Class 10'));
  assert.notEqual(normalizeAcademicClassName('F.Sc Pre-Medical'), normalizeAcademicClassName('F.Sc Pre-Engineering'));
});

test('empty and punctuation-only labels cannot produce a usable class key', () => {
  assert.equal(normalizeAcademicClassName(''), '');
  assert.equal(normalizeAcademicClassName('---'), '');
});


test('class-name normalization resolves punctuation-only stream label variants', () => {
  assert.equal(normalizeAcademicClassName('F.sc'), normalizeAcademicClassName('F.Sc.'));
  assert.equal(normalizeAcademicClassName('F.sc'), normalizeAcademicClassName('FSc'));
});


test('section labels normalize the optional Section prefix and whitespace', () => {
  assert.equal(normalizeAcademicSectionName('Section A'), normalizeAcademicSectionName('A'));
  assert.equal(normalizeAcademicSectionName(' section   B '), 'b');
  assert.notEqual(normalizeAcademicSectionName('A'), normalizeAcademicSectionName('B'));
});
