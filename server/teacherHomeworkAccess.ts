import type { ClientSession } from 'mongoose';
import { TeacherAssignmentModel } from './models/TeacherAssignment.ts';
import { isClassAssignedToTeacher, normalizeClassAccessLabel } from './classAccess.ts';

export interface TeacherAssignmentScope {
  class_name: string;
  section: string;
  subject: string;
}

export function mergeTeacherAssignedClasses(
  profileClasses: string[],
  assignments: Pick<TeacherAssignmentScope, 'class_name'>[]
): string[] {
  const classes = new Map<string, string>();
  for (const rawClassName of [...profileClasses, ...assignments.map(assignment => assignment.class_name)]) {
    const className = String(rawClassName || '').trim();
    const normalized = normalizeClassAccessLabel(className);
    if (normalized && !classes.has(normalized)) classes.set(normalized, className);
  }
  return Array.from(classes.values());
}

function normalizeSectionLabel(value: unknown): string {
  const raw = String(value ?? '').trim().toLowerCase();
  return normalizeClassAccessLabel(raw.startsWith('section ') ? raw.slice(8) : raw);
}

function normalizeSubjectLabel(value: unknown): string {
  return String(value ?? '').trim().toLowerCase().split(' ').filter(Boolean).join(' ');
}

export async function getTeacherAssignmentScopes(teacherIds: string[], session?: ClientSession): Promise<TeacherAssignmentScope[]> {
  if (teacherIds.length === 0) return [];
  let query = TeacherAssignmentModel.find({
    teacher_id: { $in: teacherIds },
  }).select('class_name section subject');
  if (session) query = query.session(session);
  const assignments = await query.lean();
  return assignments
    .map(assignment => ({
      class_name: String(assignment.class_name || '').trim(),
      section: String(assignment.section || '').trim(),
      subject: String(assignment.subject || '').trim(),
    }))
    .filter(assignment => Boolean(assignment.class_name && assignment.section));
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
  // Fail closed: a class on the profile is not sufficient proof of section access.
  // Missing or class-wide legacy assignments must be reconciled explicitly.
  if (classAssignments.length === 0 || classAssignments.some(assignment => !normalizeSectionLabel(assignment.section))) {
    return false;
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

export async function canAssignTeacherHomework(
  teacher: { id: string; classes: string[]; subject: string },
  teacherIds: string[],
  className: string,
  section: string,
  subject: string,
  assignmentScopes?: TeacherAssignmentScope[]
): Promise<boolean> {
  const assignments = assignmentScopes ?? await getTeacherAssignmentScopes(teacherIds);
  if (!isTeacherAssignedToClassSection(teacher.classes || [], assignments, className, section)) {
    return false;
  }
  const matchingAssignments = assignments.filter(assignment =>
    isClassAssignedToTeacher([assignment.class_name], className) &&
    normalizeSectionLabel(assignment.section) === normalizeSectionLabel(section)
  );
  return isTeacherSubjectAssigned(
    teacher.subject,
    matchingAssignments.map(assignment => assignment.subject),
    subject
  );
}
