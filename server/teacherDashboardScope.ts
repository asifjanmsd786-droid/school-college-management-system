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
