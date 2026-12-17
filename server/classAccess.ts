/**
 * Compare class labels without substring matching.
 * "Class 1" and "Grade 1" are equivalent, but "1" never grants access to "10".
 */
export function normalizeClassAccessLabel(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/^(?:class|grade)\s*[-:]?\s*/i, '')
    .trim();
}

export function isClassAssignedToTeacher(assignedClasses: string[], targetClassName: string): boolean {
  const target = normalizeClassAccessLabel(targetClassName);
  if (!target) return false;
  return assignedClasses.some(raw => {
    const assigned = normalizeClassAccessLabel(raw);
    return assigned.length > 0 && assigned === target;
  });
}

/**
 * Canonical comparison key for class catalog labels.
 * Formatting-only differences (for example, "F.Sc" and "FSc") share a key.
 */
export function normalizeAcademicClassName(value: unknown): string {
  return String(value ?? '')
    .normalize('NFKC')
    .trim()
    .replace(/^(?:class|grade)\s*[-:]?\s*/i, '')
    .replace(/[^a-z0-9]/gi, '')
    .toLowerCase();
}

/**
 * Normalize section labels so "A" and "Section A" identify the same section.
 * This is a label comparison only; it does not grant teacher access by itself.
 */
export function normalizeAcademicSectionName(value: unknown): string {
  return String(value ?? '')
    .normalize('NFKC')
    .trim()
    .replace(/^section\\s*[-:]?\\s*/i, '')
    .replace(/\\s+/g, ' ')
    .toLowerCase();
}
