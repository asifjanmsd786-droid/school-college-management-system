export const DEFAULT_ACADEMIC_YEAR = '2026-2027';

const ACADEMIC_YEAR_PATTERN = /^(\\d{4})-(\\d{4})$/;

export function isValidAcademicYear(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const candidate = value.trim();
  const match = candidate.match(ACADEMIC_YEAR_PATTERN);
  if (!match) return false;

  const startYear = Number(match[1]);
  const endYear = Number(match[2]);
  return startYear >= 2000 && startYear <= 2098 && endYear === startYear + 1;
}

export function normalizeAcademicYear(value: unknown): string {
  if (typeof value !== 'string') return DEFAULT_ACADEMIC_YEAR;
  const candidate = value.trim();
  return isValidAcademicYear(candidate) ? candidate : DEFAULT_ACADEMIC_YEAR;
}
