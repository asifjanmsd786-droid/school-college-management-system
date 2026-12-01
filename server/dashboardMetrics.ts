export function calculateAttendanceRate(presentCount: number, markedCount: number): number | null {
  if (
    !Number.isFinite(presentCount) ||
    !Number.isFinite(markedCount) ||
    !Number.isInteger(presentCount) ||
    !Number.isInteger(markedCount) ||
    presentCount < 0 ||
    markedCount <= 0 ||
    presentCount > markedCount
  ) {
    return null;
  }

  return Math.round((presentCount / markedCount) * 100);
}
