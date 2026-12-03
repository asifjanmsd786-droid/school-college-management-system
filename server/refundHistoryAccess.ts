import mongoose from 'mongoose';
import { StudentModel, UserModel } from './models/index.ts';

// Resolve children from the authenticated parent's current account and live
// Student.parent_user_id ownership. Neither JWT claims nor legacy Parent records
// are authorization evidence after unlinking or transferring a child.
export async function getCurrentLinkedStudentIdsForParent(user: {
  id: string;
  email?: string;
}): Promise<Set<string>> {
  const ids = new Set<string>();
  const rawId = String(user.id || '').trim();
  if (!rawId) return ids;

  const identity: Record<string, unknown>[] = [{ record_id: rawId }];
  if (mongoose.Types.ObjectId.isValid(rawId) && /^[a-fA-F0-9]{24}$/.test(rawId)) {
    identity.push({ _id: new mongoose.Types.ObjectId(rawId) });
  }
  const liveParent = await UserModel.findOne({
    $and: [{ $or: identity }, { role: 'parent' }, { status: 'active' }],
  }).select('record_id').lean();
  if (!liveParent) return ids;

  const ownerIds = Array.from(new Set([
    rawId,
    String(liveParent.record_id || '').trim(),
    String((liveParent as any)._id || ''),
  ].filter(Boolean)));
  const childDocs = await StudentModel.find({
    parent_user_id: { $in: ownerIds },
  }).select('record_id admission_no _id').lean();

  for (const child of childDocs) {
    if (child.record_id) ids.add(String(child.record_id));
    if (child.admission_no) ids.add(String(child.admission_no));
    if (child._id) ids.add(child._id.toString());
  }
  return ids;
}
