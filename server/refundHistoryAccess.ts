import mongoose from 'mongoose';
import { StudentModel } from './models/index.ts';

// Resolve only children whose live student record is currently owned by this parent.
// Legacy ParentModel.linked_students and JWT claims are not ownership proofs.
export async function getCurrentLinkedStudentIdsForParent(user: {
  id: string;
  email?: string;
}): Promise<Set<string>> {
  const ids = new Set<string>();
  const ownerId = String(user.id || '').trim();
  if (!ownerId) return ids;

  const childDocs = await StudentModel.find({ parent_user_id: ownerId })
    .select('record_id admission_no _id')
    .lean();

  for (const child of childDocs) {
    if (child.record_id) ids.add(String(child.record_id));
    if (child.admission_no) ids.add(String(child.admission_no));
    if (child._id) ids.add(child._id.toString());
  }

  return ids;
}
