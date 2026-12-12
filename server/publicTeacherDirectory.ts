import type { TeacherDto } from './models/Teacher.ts';

export type PublicTeacherDirectoryEntry = Pick<
  TeacherDto,
  | 'id'
  | 'name'
  | 'profile_photo'
  | 'qualification'
  | 'subject'
  | 'specialization'
  | 'classes'
  | 'experience'
  | 'status'
  | 'bio'
>;

export function toPublicTeacherDirectory(
  teachers: readonly TeacherDto[]
): PublicTeacherDirectoryEntry[] {
  return teachers
    .filter(teacher => teacher.status === 'Active')
    .map(teacher => ({
      id: teacher.id,
      name: teacher.name,
      profile_photo: teacher.profile_photo,
      qualification: teacher.qualification,
      subject: teacher.subject,
      specialization: teacher.specialization,
      classes: [...teacher.classes],
      experience: teacher.experience,
      status: teacher.status,
      bio: teacher.bio,
    }));
}
