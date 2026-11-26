import test from 'node:test';
import assert from 'node:assert/strict';
import { csvCell } from '../src/utils/csvExport.ts';

test('neutralizes spreadsheet formulas after ASCII and Unicode whitespace', () => {
  for (const prefix of [' ', '\t', '\r', '\n', '\u00a0', '\u2003', '\ufeff']) {
    assert.equal(csvCell(prefix + '=1+1'), '"' + "'" + prefix + '=1+1' + '"');
    assert.equal(csvCell(prefix + '+SUM(A1:A2)'), '"' + "'" + prefix + '+SUM(A1:A2)' + '"');
    assert.equal(csvCell(prefix + '@SUM(A1:A2)'), '"' + "'" + prefix + '@SUM(A1:A2)' + '"');
  }
});

test('escapes CSV quotes and keeps numeric values as ordinary numeric cells', () => {
  assert.equal(csvCell('School "A"'), '"School ""A"""');
  assert.equal(csvCell(-42), '"-42"');
  assert.equal(csvCell(12.5), '"12.5"');
  assert.equal(csvCell('ordinary text'), '"ordinary text"');
});

test('neutralizes formula-like strings beginning with a minus sign', () => {
  assert.equal(csvCell('-1+1'), '"\'-1+1"');
});
