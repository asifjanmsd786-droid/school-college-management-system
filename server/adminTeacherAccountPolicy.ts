export const ADMIN_TEACHER_INITIAL_PASSWORD_MIN_LENGTH = 12;
export const ADMIN_TEACHER_INITIAL_PASSWORD_MAX_BYTES = 72;

export function validateAdminTeacherInitialPassword(password: unknown): {
  valid: boolean;
  message?: string;
} {
  if (typeof password !== 'string' || password.length === 0) {
    return { valid: false, message: 'An initial password is required when creating a teacher login account.' };
  }
  if (password.length < ADMIN_TEACHER_INITIAL_PASSWORD_MIN_LENGTH) {
    return {
      valid: false,
      message: `Initial password must be at least ${ADMIN_TEACHER_INITIAL_PASSWORD_MIN_LENGTH} characters long.`,
    };
  }
  if (Buffer.byteLength(password, 'utf8') > ADMIN_TEACHER_INITIAL_PASSWORD_MAX_BYTES) {
    return {
      valid: false,
      message: 'Initial password must not exceed 72 UTF-8 bytes.',
    };
  }
  return { valid: true };
}
