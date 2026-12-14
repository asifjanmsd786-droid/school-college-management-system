import assert from 'node:assert/strict';
import test from 'node:test';
import type { Student } from '../types.ts';
import { loadAllActiveStudents, STUDENT_DIRECTORY_PAGE_SIZE } from './studentDirectory.ts';

function student(id: number): Student {
  return {
    id: `std_${id}`,
    admission_no: `ADM-${id}`,
    roll_no: String(id),
    full_name: `Student ${id}`,
    father_name: 'Guardian',
    dob: '',
    gender: 'Male',
    class_name: 'Grade 10',
    section: 'A',
    contact_no: '',
    address: '',
    emergency_contact: '',
    admission_date: '2026-01-01',
    academic_status: 'Active',
  };
}

test('loads every active student across pages beyond the API default page', async () => {
  const all = Array.from({ length: STUDENT_DIRECTORY_PAGE_SIZE * 2 + 17 }, (_, index) => student(index + 1));
  const requestedPages: number[] = [];

  const result = await loadAllActiveStudents(async ({ page, limit, status }) => {
    assert.equal(status, 'Active');
    assert.equal(limit, STUDENT_DIRECTORY_PAGE_SIZE);
    requestedPages.push(page);
    const start = (page - 1) * limit;
    return all.slice(start, start + limit);
  });

  assert.deepEqual(requestedPages, [1, 2, 3]);
  assert.equal(result.length, all.length);
  assert.deepEqual(result.map(row => row.id), all.map(row => row.id));
});

test('stops after the final partial page and returns an empty directory safely', async () => {
  const requestedPages: number[] = [];
  const result = await loadAllActiveStudents(async ({ page }) => {
    requestedPages.push(page);
    return [];
  });

  assert.deepEqual(requestedPages, [1]);
  assert.deepEqual(result, []);
});
