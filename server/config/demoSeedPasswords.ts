import bcrypt from 'bcryptjs';

export interface DemoSeedPasswordEnvironment {
  DEMO_TEACHER_PASSWORD?: string;
  DEMO_PARENT_PASSWORD?: string;
  DEMO_STUDENT_PASSWORD?: string;
}

export function createDemoSeedPasswordHashes(
  env: DemoSeedPasswordEnvironment = process.env
): { teacher: string; parent: string; student: string } {
  const entries = {
    teacher: String(env.DEMO_TEACHER_PASSWORD || ''),
    parent: String(env.DEMO_PARENT_PASSWORD || ''),
    student: String(env.DEMO_STUDENT_PASSWORD || ''),
  };

  for (const [role, password] of Object.entries(entries)) {
    if (password.length < 16) {
      const variable = `DEMO_${role.toUpperCase()}_PASSWORD`;
      throw new Error(`${variable} must be set to a unique password of at least 16 characters before local demo seeding.`);
    }
  }

  if (new Set(Object.values(entries)).size !== 3) {
    throw new Error('Teacher, parent and student demo passwords must be different from one another.');
  }

  return {
    teacher: bcrypt.hashSync(entries.teacher, 12),
    parent: bcrypt.hashSync(entries.parent, 12),
    student: bcrypt.hashSync(entries.student, 12),
  };
}
