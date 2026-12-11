import { StudentModel, IStudent } from '../models';
import { Student } from '../db';

export type StudentWriteInput = Omit<Student, 'id'> & { id?: string } & Record<string, unknown>;

function toStudent(doc: IStudent | Record<string, any>): Student {
  const value = doc as any;
  return {
    id: String(value.id),
    admission_no: value.admission_no,
    full_name: value.full_name,
    father_name: value.father_name,
    dob: value.dob,
    gender: value.gender,
    class_name: value.class_name,
    section: value.section,
    contact_no: value.contact_no || '',
    address: value.address || '',
    emergency_contact: value.emergency_contact || '',
    previous_school: value.previous_school || '',
    previous_class: value.previous_class || '',
    previous_academic_session: value.previous_academic_session || '',
    previous_examination_result: value.previous_examination_result || '',
    city_district: value.city_district || '',
    parent_ids: value.parent_ids || [],
    admission_id: value.admission_id || '',
    profile_image: value.profile_image || '',
    admission_date: value.admission_date,
    academic_status: value.academic_status,
    roll_no: value.roll_no,
    parent_user_id: value.parent_user_id || undefined,
  } as Student;
}

export async function listStudents(filter: Record<string, any> = {}): Promise<Student[]> {
  const docs = await StudentModel.find(filter).sort({ created_at: -1 }).lean();
  return docs.map(toStudent);
}

export async function findStudentById(id: string): Promise<Student | null> {
  const doc = await StudentModel.findOne({ id }).lean();
  return doc ? toStudent(doc) : null;
}

export async function findStudentByAdmissionNo(admission_no: string): Promise<Student | null> {
  const doc = await StudentModel.findOne({ admission_no: admission_no.trim() }).lean();
  return doc ? toStudent(doc) : null;
}

export async function countStudents(): Promise<number> {
  return StudentModel.countDocuments();
}

export async function createStudent(input: StudentWriteInput): Promise<Student> {
  const id = String(input.id || `std_${Date.now()}`).trim();
  const admission_no = String(input.admission_no).trim();

  const [existingId, existingAdmission] = await Promise.all([
    StudentModel.exists({ id }),
    StudentModel.exists({ admission_no }),
  ]);

  if (existingId) throw new Error('A student with this ID already exists');
  if (existingAdmission) throw new Error('A student with this admission number already exists');

  const doc = await StudentModel.create({ ...input, id, admission_no });
  return toStudent(doc.toObject());
}

export async function updateStudent(id: string, patch: Partial<Student> & Record<string, unknown>): Promise<Student | null> {
  const safePatch = { ...patch } as Record<string, any>;
  delete safePatch.id;
  const doc = await StudentModel.findOneAndUpdate({ id }, safePatch, { new: true, runValidators: true }).lean();
  return doc ? toStudent(doc) : null;
}

export async function deactivateStudent(id: string): Promise<Student | null> {
  return updateStudent(id, { academic_status: 'Inactive' });
}

export async function permanentlyDeleteStudent(id: string): Promise<Student | null> {
  const doc = await StudentModel.findOneAndDelete({ id }).lean();
  return doc ? toStudent(doc) : null;
}
