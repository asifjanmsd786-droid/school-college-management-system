import {
  isTeacherAssignedToClassSection,
  type TeacherAssignmentScope,
} from './teacherHomeworkAccess.ts';

export interface StudentUploadClassSection {
  class_name: string;
  section: string;
}

/** Checks a student's live class and section against the teacher's current assignments. */
export function canTeacherUploadStudentDocument(
  teacherClasses: string[],
  assignments: TeacherAssignmentScope[],
  student: StudentUploadClassSection
): boolean {
  if (!student.class_name.trim() || !student.section.trim()) return false;
  return isTeacherAssignedToClassSection(
    teacherClasses,
    assignments,
    student.class_name,
    student.section
  );
}
