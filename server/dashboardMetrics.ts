export function getPakistanSchoolDateKey(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Karachi',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export function calculateAttendanceRate(present: number, marked: number): number | null {
  if (!Number.isFinite(marked) || marked <= 0 || !Number.isFinite(present)) return null;
  return Math.round((Math.min(Math.max(present, 0), marked) / marked) * 100);
}
