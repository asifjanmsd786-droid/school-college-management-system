import type { ClientSession } from 'mongoose';
import { TeacherAssignmentModel } from './models/TeacherAssignment.ts';
import { isClassAssignedToTeacher, normalizeClassAccessLabel } from './classAccess.ts';

export interface TeacherAssignmentScope {
  class_name: string;
  section: string;
  subject: string;
}

function normalizeSectionLabel(value: unknown): string {
  const raw = String(value ?? '').trim().toLowerCase();
  return normalizeClassAccessLabel(raw.startsWith('section ') ? raw.slice(8) : raw);
}

function normalizeSubjectLabel(value: unknown): string {
  return String(value ?? '').trim().toLowerCase().split(' ').filter(Boolean).join(' ');
}

export async function getTeacherAssignmentScopes(
  teacherIds: string[],
  session?: ClientSession
): Promise<TeacherAssignmentScope[]> {
  if (teacherIds.length === 0) return [];
  let query = TeacherAssignmentModel.find({
    teacher_id: { $in: teacherIds },
  }).select('class_name section subject');
  if (session) query = query.session(session);
  const assignments = await query.lean();
  return assignments.map((assignment: any) => ({
    class_name: String(assignment.class_name || ''),
    section: String(assignment.section || ''),
    subject: String(assignment.subject || ''),
  }));
}

export function isTeacherAssignedToClassSection(
  teacherClasses: string[],
  assignments: TeacherAssignmentScope[],
  className: string,
  section: string
): boolean {
  if (!isClassAssignedToTeacher(teacherClasses || [], className)) return false;
  const classAssignments = assignments.filter(assignment =>
    isClassAssignedToTeacher([assignment.class_name], className)
  );
  // Older teacher profiles may have class-level assignments without section rows.
  if (classAssignments.length === 0 || classAssignments.some(assignment => !normalizeSectionLabel(assignment.section))) {
    return true;
  }
  const targetSection = normalizeSectionLabel(section);
  if (!targetSection) return false;
  return classAssignments.some(
    assignment => normalizeSectionLabel(assignment.section) === targetSection
  );
}

export function isTeacherSubjectAssigned(
  teacherSubject: unknown,
  assignmentSubjects: unknown[],
  requestedSubject: unknown
): boolean {
  const requested = normalizeSubjectLabel(requestedSubject);
  if (!requested) return false;
  const allowed = [teacherSubject, ...assignmentSubjects]
    .flatMap(value => String(value ?? '').split(/[,/&]/))
    .map(normalizeSubjectLabel)
    .filter(Boolean);
  return allowed.includes(requested);
}

export function isTeacherAssignedToClassSectionAndSubject(
  teacher: { classes: string[]; subject: string },
  assignments: TeacherAssignmentScope[],
  className: string,
  section: string,
  subject: string
): boolean {
  if (!isTeacherAssignedToClassSection(teacher.classes || [], assignments, className, section)) {
    return false;
  }
  const targetSection = normalizeSectionLabel(section);
  const matchingAssignments = assignments.filter(assignment => {
    const assignedSection = normalizeSectionLabel(assignment.section);
    return isClassAssignedToTeacher([assignment.class_name], className) &&
      (!assignedSection || assignedSection === targetSection);
  });
  return isTeacherSubjectAssigned(
    teacher.subject,
    matchingAssignments.map(assignment => assignment.subject),
    subject
  );
}

export async function canAssignTeacherHomework(
  teacher: { id: string; classes: string[]; subject: string },
  teacherIds: string[],
  className: string,
  section: string,
  subject: string,
  session?: ClientSession
): Promise<boolean> {
  const assignments = await getTeacherAssignmentScopes(teacherIds, session);
  return isTeacherAssignedToClassSectionAndSubject(teacher, assignments, className, section, subject);
}
