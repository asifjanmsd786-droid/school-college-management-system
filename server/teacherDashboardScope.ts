import { normalizeClassAccessLabel } from './classAccess.ts';

export interface TeacherDashboardAssignmentScope {
  class_name: string;
  section: string;
}

export interface TeacherClassSectionMongoFilter {
  $or: Array<{
    class_name: RegExp;
    section?: { $in: Array<RegExp | null> };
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

    const sectionMatchers: Array<RegExp | null> = sections.map(sectionRegex);
    // Historical student and timetable records may predate the schema's
    // default section value. Treat a missing/blank section as Section A only.
    if (sections.some(section => normalizeClassAccessLabel(section.replace(/^section/i, '').trim()) === 'a')) {
      sectionMatchers.push(null, /^$/);
    }
    conditions.push({
      class_name: classNameRegex(className),
      section: { $in: sectionMatchers },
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

    const sectionMatchers: Array<RegExp | null> = [sectionRegex(section)];
    if (normalizeClassAccessLabel(section.replace(/^section/i, '').trim()) === 'a') {
      sectionMatchers.push(null, /^$/);
    }
    conditions.push({
      class_name: classNameRegex(assignment.class_name),
      section: { $in: sectionMatchers },
    });
  }

  return { $or: conditions };
}

export function buildTeacherTimetableFilter(
  teacherNames: string | string[],
  classSectionFilter: TeacherClassSectionMongoFilter
): TeacherClassSectionMongoFilter & { teacher_name: { $in: RegExp[] } } {
  const names = Array.isArray(teacherNames) ? teacherNames : [teacherNames];
  const patterns = Array.from(new Set(
    names
      .map(name => String(name || '').trim().replace(/\s*\([^)]*\)\s*$/, '').replace(/^(?:mr|mrs|ms|miss|sir|teacher)\.?\s*/i, '').trim())
      .filter(Boolean)
      .map(name => '(?:(?:mr|mrs|ms|miss|sir|teacher)\\.?\\s*)?' + escapeRegex(name).replace(/\s+/g, '\\s+'))
  )).map(pattern => new RegExp('^' + pattern + '$', 'i'));
  return {
    teacher_name: { $in: patterns },
    ...classSectionFilter,
  };
}
