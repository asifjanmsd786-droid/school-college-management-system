import { normalizeClassAccessLabel } from './classAccess.ts';

export interface TeacherDashboardAssignmentScope {
  class_name: string;
  section: string;
}

export interface TeacherClassSectionMongoFilter {
  $or: Array<{
    class_name: RegExp;
    section?: { $in: RegExp[] };
  }>;
}

function escapeRegex(value: string): string {
  const specialCharacters = new Set(['.', '*', '+', '?', '^', '$', '{', '}', '(', ')', '|', '[', ']', '\\']);
  return Array.from(value, character =>
    specialCharacters.has(character) ? '\\' + character : character
  ).join('');
}

function classNameRegex(value: string): RegExp {
  const normalized = normalizeClassAccessLabel(value);
  const pattern = escapeRegex(normalized).replace(/ /g, '\\s+');
  return new RegExp('^(?:(?:class|grade)\\s*[-:]?\\s*)?' + pattern + '$', 'i');
}

function sectionRegex(value: string): RegExp {
  const normalized = normalizeClassAccessLabel(String(value).trim().replace(/^section/i, '').trim());
  const pattern = escapeRegex(normalized).replace(/ /g, '\\s+');
  return new RegExp('^(?:section\\s*)?' + pattern + '$', 'i');
}

export function buildTeacherClassSectionFilter(
  assignedClasses: string[],
  assignments: TeacherDashboardAssignmentScope[]
): TeacherClassSectionMongoFilter {
  const conditions: TeacherClassSectionMongoFilter['$or'] = [];

  for (const className of assignedClasses) {
    const normalizedClass = normalizeClassAccessLabel(className);
    if (!normalizedClass) continue;

    const classAssignments = assignments.filter(
      assignment => normalizeClassAccessLabel(assignment.class_name) === normalizedClass
    );
    // Never widen missing or class-wide legacy assignments to every section.
    if (classAssignments.length === 0 || classAssignments.some(assignment => !String(assignment.section || '').trim())) {
      continue;
    }
    const sections = Array.from(
      new Set(
        classAssignments
          .map(assignment => String(assignment.section || '').trim())
          .map(section => section.trim().replace(/^section/i, '').trim())
          .filter(Boolean)
      )
    );
    if (sections.length === 0) continue;

    conditions.push({
      class_name: classNameRegex(className),
      section: { $in: sections.map(sectionRegex) },
    });
  }

  return { $or: conditions };
}

/**
 * AI context must only include sections explicitly assigned to the teacher.
 * Unlike dashboard compatibility filters, missing or class-wide legacy rows
 * never widen an AI query to every student in a class.
 */
export function buildTeacherExplicitSectionFilter(
  assignedClasses: string[],
  assignments: TeacherDashboardAssignmentScope[]
): TeacherClassSectionMongoFilter {
  const conditions: TeacherClassSectionMongoFilter['$or'] = [];
  const allowedClasses = assignedClasses.map(normalizeClassAccessLabel).filter(Boolean);

  for (const assignment of assignments) {
    const normalizedClass = normalizeClassAccessLabel(assignment.class_name);
    const section = String(assignment.section || '').trim();
    if (!normalizedClass || !section || !allowedClasses.includes(normalizedClass)) continue;

    conditions.push({
      class_name: classNameRegex(assignment.class_name),
      section: { $in: [sectionRegex(section)] },
    });
  }

  return { $or: conditions };
}

export function buildTeacherTimetableFilter(
  teacherName: string,
  classSectionFilter: TeacherClassSectionMongoFilter
): TeacherClassSectionMongoFilter & { teacher_name: RegExp } {
  const normalizedName = String(teacherName || '').trim();
  return {
    teacher_name: new RegExp('^' + escapeRegex(normalizedName) + '
  teacherName: string,
  classSectionFilter: TeacherClassSectionMongoFilter
): TeacherClassSectionMongoFilter & { teacher_name: RegExp } {
  const normalizedName = String(teacherName || '').trim();
  return {
    teacher_name: new RegExp('^' + escapeRegex(normalizedName) + '$', 'i'),
    ...classSectionFilter,
  };
}
, 'i'),
    ...classSectionFilter,
  };
}

export function buildTeacherTimetableFilter(
  teacherName: string,
  classSectionFilter: TeacherClassSectionMongoFilter
): TeacherClassSectionMongoFilter & { teacher_name: RegExp } {
  const normalizedName = String(teacherName || '').trim();
  return {
    teacher_name: new RegExp('^' + escapeRegex(normalizedName) + '$', 'i'),
    ...classSectionFilter,
  };
}
