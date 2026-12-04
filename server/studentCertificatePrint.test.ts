import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import testCase from 'node:test';

const componentUrl = new URL('../src/components/AdminStudentCertificates.tsx', import.meta.url);

testCase('certificate templates retain all three supported document types', async () => {
  const source = await readFile(componentUrl, 'utf8');
  for (const template of ['Bonafide Certificate', 'Character Certificate', 'School Leaving Certificate']) {
    assert.ok(source.includes(template), 'Missing template: ' + template);
  }
});

testCase('long purpose and remarks remain capped and wrap instead of widening the A4 page', async () => {
  const source = await readFile(componentUrl, 'utf8');
  assert.match(source, /textarea maxLength=\{500\}[^>]*value=\{purpose\}/s);
  assert.match(source, /textarea maxLength=\{500\}[^>]*value=\{remarks\}/s);
  assert.match(source, /overflow-wrap:\s*anywhere/);
  assert.match(source, /@page\s*\{\s*size:\s*A4 portrait/);
  assert.match(source, /@page\\s*\\{\\s*size:\\s*A4 portrait;\\s*margin:\\s*7mm/);
  assert.match(source, /zoom:\\s*0\\.88/);
  assert.match(source, /width:\\s*222\\.7mm/);
  assert.match(source, /break-inside:\\s*avoid/);
  assert.match(source, /font-size:\\s*9pt/);
});

testCase('long student and signatory names can wrap in print output', async () => {
  const source = await readFile(componentUrl, 'utf8');
  assert.match(source, /certificate-copy, \.certificate-print \{ overflow-wrap: anywhere/);
  assert.match(source, /className="break-words"/);
  assert.match(source, /break-inside: avoid/);
});
