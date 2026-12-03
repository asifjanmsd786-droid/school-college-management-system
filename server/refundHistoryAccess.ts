import mongoose from 'mongoose';
import { ParentModel, StudentModel } from './models/index.ts';

// Resolve only current database-backed parent links for sensitive financial history.
export async function getCurrentLinkedStudentIdsForParent(user: {
  id: string;
  email?: string;
}): Promise<Set<string>> {
  const ids = new Set<string>();
  const parentClauses: Record<string, any>[] = [{ user_id: user.id }];
  if (user.email) {
    parentClauses.push({
      user_id: { $in: [null, ''] },
      email: user.email.toLowerCase(),
    });
  }

  const [parentDoc, childDocs] = await Promise.all([
    ParentModel.findOne({ $or: parentClauses }).select('linked_students').lean(),
    StudentModel.find({ parent_user_id: user.id }).select('record_id _id').lean(),
  ]);

  if (parentDoc && Array.isArray(parentDoc.linked_students)) {
    for (const rawLinked of parentDoc.linked_students) {
      const clean = String(rawLinked || '').trim();
      if (clean) ids.add(clean);
    }
  }
  for (const child of childDocs) {
    if (child.record_id) ids.add(String(child.record_id));
    if (child._id) ids.add(child._id.toString());
  }

  if (ids.size === 0) return ids;
  const aliases = Array.from(ids);
  const objectIds = aliases
    .filter(value => mongoose.Types.ObjectId.isValid(value) && /^[a-fA-F0-9]{24}$/.test(value))
    .map(value => new mongoose.Types.ObjectId(value));
  const matchedStudents = await StudentModel.find({
    $or: [
      { record_id: { $in: aliases } },
      { admission_no: { $in: aliases } },
      ...(objectIds.length > 0 ? [{ _id: { $in: objectIds } }] : []),
    ],
  }).select('record_id _id').lean();

  for (const student of matchedStudents) {
    if (student.record_id) ids.add(String(student.record_id));
    if (student._id) ids.add(student._id.toString());
  }
  return ids;
}

