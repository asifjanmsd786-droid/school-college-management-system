import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const loginModal = readFileSync(new URL('../src/components/LoginModal.tsx', import.meta.url), 'utf8');

test('student signup collects a real date of birth and does not ship a sample DOB', () => {
  assert.match(loginModal, /const \[stdDob, setStdDob\] = useState\(''\)/);
  assert.match(loginModal, /id="std-dob"[\s\S]*type="date"[\s\S]*value=\{stdDob\}[\s\S]*required/);
  assert.doesNotMatch(loginModal, /2010-05-15|2010-01-01/);
  assert.match(loginModal, /dob: stdDob/);
});

test('parent signup requires child DOB when admission number is supplied and sends normalized values', () => {
  assert.match(loginModal, /const cleanChildAdmissionNo = childAdmNo\.trim\(\)/);
  assert.match(loginModal, /const cleanChildDob = childDob\.trim\(\)/);
  assert.match(loginModal, /if \(cleanChildAdmissionNo && !cleanChildDob\)/);
  assert.match(loginModal, /child_admission_no: cleanChildAdmissionNo \|\| undefined/);
  assert.match(loginModal, /child_dob: cleanChildDob \|\| undefined/);
  assert.match(loginModal, /required=\{Boolean\(childAdmNo\.trim\(\)\)\}/);
});
