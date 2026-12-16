import { isClassAssignedToTeacher, normalizeClassAccessLabel } from './classAccess.ts';
import type { TeacherAssignmentScope } from './teacherHomeworkAccess.ts';

export interface StudentUploadClassSection {
  class_name: string;
  section: string;
}

function normalizeSection(value: unknown): string {
  const raw = String(value ?? '').trim().toLowerCase();
  return normalizeClassAccessLabel(raw.startsWith('section ') ? raw.slice(8) : raw);
}

/**
 * Uploads require an explicit current class-and-section assignment.
 * Class-only legacy profile entries must not grant access to every section.
 */
export function canTeacherUploadStudentDocument(
  teacherClasses: string[],
  assignments: TeacherAssignmentScope[],
  student: StudentUploadClassSection
): boolean {
  const targetClass = normalizeClassAccessLabel(student.class_name);
  const targetSection = normalizeSection(student.section);
  if (!targetClass || !targetSection || !isClassAssignedToTeacher(teacherClasses, student.class_name)) {
    return false;
  }

  return assignments.some(assignment =>
    isClassAssignedToTeacher([assignment.class_name], student.class_name) &&
    normalizeSection(assignment.section) === targetSection
  );
}
