import type { Student } from '../types';

export const STUDENT_DIRECTORY_PAGE_SIZE = 200;

export async function loadAllActiveStudents(
  fetchPage: (params: { status: 'Active'; page: number; limit: number }) => Promise<Student[]>,
): Promise<Student[]> {
  const students: Student[] = [];
  let page = 1;

  while (true) {
    const rows = await fetchPage({
      status: 'Active',
      page,
      limit: STUDENT_DIRECTORY_PAGE_SIZE,
    });
    students.push(...rows);
    if (rows.length < STUDENT_DIRECTORY_PAGE_SIZE) return students;
    page += 1;
  }
}
