import { db, User } from '../db';
import { ParentRecord } from './parentRepository';

/**
 * Temporary compatibility projection for modules that still read legacy users.
 * MongoDB Parent + MongoDB User are authoritative; db.json is never read here
 * to build the Mongo record and is only updated after Mongo writes succeed.
 */
export function projectParentToLegacy(parent: ParentRecord, user: {
  id: string;
  email: string;
  password_hash: string;
  name: string;
  phone?: string;
  linked_id?: string;
  linked_student_ids?: string[];
  created_at: Date | string;
}): void {
  const data = db.getData();
  const existingIndex = data.users.findIndex(u => u.id === parent.id || u.email.toLowerCase() === parent.email.toLowerCase());
  const legacyUser: User = {
    id: parent.id,
    email: parent.email,
    password_hash: user.password_hash,
    name: parent.name,
    role: 'parent',
    phone: parent.phone || '',
    linked_id: user.linked_id || parent.linked_students[0],
    linked_student_ids: [...parent.linked_students],
    created_at: typeof user.created_at === 'string' ? user.created_at : user.created_at.toISOString(),
  };

  if (existingIndex >= 0) {
    data.users[existingIndex] = { ...data.users[existingIndex], ...legacyUser, id: parent.id, role: 'parent' };
  } else {
    data.users.push(legacyUser);
  }
  db.save();
}

export function removeParentFromLegacyProjection(parentId: string): void {
  const data = db.getData();
  const index = data.users.findIndex(u => u.id === String(parentId).trim() && u.role === 'parent');
  if (index >= 0) {
    data.users.splice(index, 1);
    db.save();
  }
}
