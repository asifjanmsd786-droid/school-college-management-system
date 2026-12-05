export const MAX_STUDENT_PROFILE_IMAGE_BYTES = 2 * 1024 * 1024;

export class StudentProfileImageError extends Error {}

export function validateStudentProfileImage(value: unknown): string {
  const image = typeof value === 'string' ? value.trim() : '';
  if (!image) return '';

  const match = image.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/);
  if (!match) throw new StudentProfileImageError('Student photo must be a JPEG, PNG or WebP image.');

  const bytes = Buffer.from(match[2], 'base64');
  const mime = match[1];
  const isJpeg = mime === 'jpeg' && bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const isPng = mime === 'png' && bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const isWebp = mime === 'webp' && bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';

  if (!bytes.length || bytes.length > MAX_STUDENT_PROFILE_IMAGE_BYTES || !(isJpeg || isPng || isWebp)) {
    throw new StudentProfileImageError('Student photo must be a valid JPEG, PNG or WebP image up to 2 MB.');
  }
  return image;
}
