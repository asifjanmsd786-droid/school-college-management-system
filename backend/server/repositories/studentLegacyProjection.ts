import { db, Student } from '../db';

/**
 * Compatibility boundary for modules that have not migrated yet.
 * MongoDB remains the source of truth; db.json is only a read-compatible projection
 * so parent/enrollment/attendance/fees/results/AI routes continue to resolve legacy IDs.
 */
export function projectStudentToLegacy(student: Student): void {
  const data = db.getData();
  const existingIndex = data.students.findIndex(s => s.id === student.id || s.admission_no === student.admission_no);
  if (existingIndex >= 0) {
    data.students[existingIndex] = { ...data.students[existingIndex], ...student, id: student.id };
  } else {
    data.students.unshift(student);
  }
  db.save();
}

export function removeStudentFromLegacyProjection(studentId: string): void {
  const data = db.getData();
  const index = data.students.findIndex(s => s.id === studentId);
  if (index >= 0) {
    data.students.splice(index, 1);
    db.save();
  }
}
