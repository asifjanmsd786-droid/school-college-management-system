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
 * Formatting-only differences such as "F.Sc" and "FSc" resolve to the same key.
 * Distinct labels such as "Class 1" and "Class 10" remain different.
 */
export function normalizeAcademicClassName(value: unknown): string {
  return String(value ?? '')
    .normalize('NFKC')
    .trim()
    .replace(/^(?:class|grade)\\s*[-:]?\\s*/i, '')
    .replace(/[^a-z0-9]/gi, '')
    .toLowerCase();
}
