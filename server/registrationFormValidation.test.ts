import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const loginModal = readFileSync(new URL('../src/components/LoginModal.tsx', import.meta.url), 'utf8');
const routes = readFileSync(new URL('./routes.ts', import.meta.url), 'utf8');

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

test('parent signup requires child DOB when admission number is supplied and sends normalized values', () => {
  assert.match(loginModal, /const cleanChildAdmissionNo = childAdmNo\.trim\(\)/);
  assert.match(loginModal, /const cleanChildDob = childDob\.trim\(\)/);
  assert.match(loginModal, /if \(cleanChildAdmissionNo && !cleanChildDob\)/);
  assert.match(loginModal, /child_admission_no: cleanChildAdmissionNo \|\| undefined/);
  assert.match(loginModal, /child_dob: cleanChildDob \|\| undefined/);
  assert.match(loginModal, /required=\{Boolean\(childAdmNo\.trim\(\)\)\}/);
});


test('parent signup rejects malformed, impossible, and future child dates of birth', () => {
  const start = routes.indexOf("router.post('/auth/register-parent'");
  const end = routes.indexOf('// ', start + 1);
  assert.ok(start >= 0);
  const route = routes.slice(start, end > start ? end : undefined);
  assert.ok(route.includes('const parsedChildDob = /^\\\\d{4}-\\\\d{2}-\\\\d{2}$/.test'));
  assert.match(route, /parsedChildDob\.toISOString\(\)\.slice\(0, 10\) !== signupChildDob/);
  assert.match(route, /parsedChildDob\.getTime\(\) > Date\.now\(\)/);
  assert.match(route, /valid child date of birth that is not in the future/);
});
