import { createHmac, timingSafeEqual } from 'node:crypto';

export interface CardAttendanceQrPayload {
  studentId: string;
  revision: number;
}

const STUDENT_RECORD_ID_PATTERN = /^[A-Za-z0-9_-]{2,80}$/;
const CARD_QR_PATTERN = /^SHW-IDCARD:v1:([A-Za-z0-9_-]{2,80}):(0|[1-9][0-9]{0,9}):([A-Za-z0-9_-]{43})$/;

function signatureFor(studentId: string, revision: number, secret: string): Buffer {
  return createHmac('sha256', secret)
    .update(`shawan-attendance-card:v1:${studentId}:${revision}`)
    .digest();
}

export function createCardAttendanceQr(studentId: string, revision: number, secret: string): string {
  const normalizedId = studentId.trim();
  if (!STUDENT_RECORD_ID_PATTERN.test(normalizedId)) {
    throw new Error('A valid canonical student record ID is required.');
  }
  if (!Number.isSafeInteger(revision) || revision < 0 || revision > 9_999_999_999) {
    throw new Error('A valid card QR revision is required.');
  }
  if (!secret || secret.length < 32) {
    throw new Error('A sufficiently strong signing secret is required.');
  }
  const signature = signatureFor(normalizedId, revision, secret).toString('base64url');
  return `SHW-IDCARD:v1:${normalizedId}:${revision}:${signature}`;
}

export function verifyCardAttendanceQr(value: string, secret: string): CardAttendanceQrPayload | null {
  const match = CARD_QR_PATTERN.exec(value.trim());
  if (!match || !secret || secret.length < 32) return null;

  const studentId = match[1];
  const revision = Number(match[2]);
  if (!Number.isSafeInteger(revision) || revision < 0) return null;

  const suppliedSignature = Buffer.from(match[3], 'base64url');
  const expectedSignature = signatureFor(studentId, revision, secret);
  if (
    suppliedSignature.length !== expectedSignature.length ||
    !timingSafeEqual(suppliedSignature, expectedSignature)
  ) {
    return null;
  }

  return { studentId, revision };
}
