import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const loginModal = readFileSync(new URL('../src/components/LoginModal.tsx', import.meta.url), 'utf8');

test('student signup collects a real date of birth and does not ship a sample DOB', () => {
  assert.match(loginModal, /const \[stdDob, setStdDob\] = useState\(''\)/);
  assert.match(loginModal, /id="std-dob"[\s\S]*type="date"[\s\S]*value=\{stdDob\}[\s\S]*required/);
  assert.doesNotMatch(loginModal, /2010-05-15|2010-01-01/);
  assert.match(loginModal, /dob: cleanDob/);
});

test('student signup validates DOB before sending the registration request', () => {
  const start = loginModal.indexOf('const handleStudentSignup = async');
  const end = loginModal.indexOf('// Handle Parent Registration Submit', start);
  assert.ok(start >= 0 && end > start);
  const handler = loginModal.slice(start, end);
  assert.match(handler, /!stdDob\.trim\(\)/);
  assert.match(handler, /const cleanDob = stdDob\.trim\(\)/);
  assert.match(handler, /parsedDob\.toISOString\(\)\.slice\(0, 10\) === cleanDob/);
  assert.match(handler, /parsedDob\.getTime\(\) <= Date\.now\(\)/);
  assert.match(handler, /dob: cleanDob/);
  assert.doesNotMatch(handler, /dob: stdDob/);
});

test('parent signup defers child linking to Parent Portal name, class and roll verification', () => {
  assert.doesNotMatch(loginModal, /childAdmNo|childDob|child_admission_no|child_dob/);
  assert.match(loginModal, /After registration, sign in to the Parent Portal to link a child using the guardian\/father name, student name, class and roll number/);
});
