import { ParentModel, IParent, UserModel } from '../models';

export interface ParentRecord {
  id: string;
  user_id?: string;
  name: string;
  father_name?: string;
  phone: string;
  email: string;
  address?: string;
  occupation?: string;
  linked_students: string[];
  status?: 'active' | 'inactive';
  created_at: Date;
  updated_at: Date;
}

function toParent(doc: IParent | Record<string, any>): ParentRecord {
  const value = doc as any;
  return {
    id: String(value.id),
    user_id: value.user_id || undefined,
    name: value.name,
    father_name: value.father_name || '',
    phone: value.phone || '',
    email: value.email || '',
    address: value.address || '',
    occupation: value.occupation || '',
    linked_students: Array.isArray(value.linked_students) ? value.linked_students : [],
    status: value.status || 'active',
    created_at: value.created_at,
    updated_at: value.updated_at,
  };
}

export async function listParents(filter: Record<string, any> = {}): Promise<ParentRecord[]> {
  const docs = await ParentModel.find(filter).sort({ created_at: -1 }).lean();
  return docs.map(toParent);
}

export async function findParentById(id: string): Promise<ParentRecord | null> {
  const doc = await ParentModel.findOne({ id: String(id).trim() }).lean();
  return doc ? toParent(doc) : null;
}

export async function findParentByUserId(userId: string): Promise<ParentRecord | null> {
  const doc = await ParentModel.findOne({ user_id: String(userId).trim() }).lean();
  return doc ? toParent(doc) : null;
}

export async function findParentByEmail(email: string): Promise<ParentRecord | null> {
  const cleanEmail = String(email).trim().toLowerCase();
  if (!cleanEmail) return null;
  const doc = await ParentModel.findOne({ email: cleanEmail }).lean();
  return doc ? toParent(doc) : null;
}

export async function createParent(input: Partial<ParentRecord> & { id: string; email: string; name: string }): Promise<ParentRecord> {
  const id = String(input.id).trim();
  const email = String(input.email).trim().toLowerCase();
  if (!id) throw new Error('Parent application ID is required');
  if (!email) throw new Error('Parent email is required');

  const [existingId, existingEmail] = await Promise.all([
    ParentModel.exists({ id }),
    ParentModel.exists({ email }),
  ]);
  if (existingId) throw new Error('A parent with this ID already exists');
  if (existingEmail) throw new Error('A parent with this email address already exists');

  const doc = await ParentModel.create({
    ...input,
    id,
    email,
    linked_students: Array.from(new Set(input.linked_students || [])),
  });
  return toParent(doc.toObject());
}

export async function updateParent(id: string, patch: Record<string, any>): Promise<ParentRecord | null> {
  const safePatch = { ...patch };
  delete safePatch.id;
  delete safePatch.user_id;
  if (safePatch.email !== undefined) safePatch.email = String(safePatch.email).trim().toLowerCase();
  if (safePatch.linked_students !== undefined) {
    safePatch.linked_students = Array.from(new Set((safePatch.linked_students || []).map((v: unknown) => String(v))));
  }
  const doc = await ParentModel.findOneAndUpdate(
    { id: String(id).trim() },
    safePatch,
    { new: true, runValidators: true }
  ).lean();
  return doc ? toParent(doc) : null;
}

export async function linkStudent(id: string, studentId: string): Promise<ParentRecord | null> {
  const cleanStudentId = String(studentId).trim();
  if (!cleanStudentId) throw new Error('Student application ID is required');
  const doc = await ParentModel.findOneAndUpdate(
    { id: String(id).trim() },
    { $addToSet: { linked_students: cleanStudentId }, status: 'active' },
    { new: true, runValidators: true }
  ).lean();
  return doc ? toParent(doc) : null;
}

export async function unlinkStudent(id: string, studentId: string): Promise<ParentRecord | null> {
  const doc = await ParentModel.findOneAndUpdate(
    { id: String(id).trim() },
    { $pull: { linked_students: String(studentId).trim() } },
    { new: true, runValidators: true }
  ).lean();
  return doc ? toParent(doc) : null;
}

export async function deactivateParent(id: string): Promise<ParentRecord | null> {
  const doc = await ParentModel.findOneAndUpdate(
    { id: String(id).trim() },
    { status: 'inactive' },
    { new: true, runValidators: true }
  ).lean();
  if (doc) await UserModel.findOneAndUpdate({ id: String(id).trim(), role: 'parent' }, { status: 'inactive' });
  return doc ? toParent(doc) : null;
}

export async function permanentlyDeleteParent(id: string): Promise<ParentRecord | null> {
  const cleanId = String(id).trim();
  const doc = await ParentModel.findOneAndDelete({ id: cleanId }).lean();
  if (doc) await UserModel.deleteOne({ id: cleanId, role: 'parent' });
  return doc ? toParent(doc) : null;
}
