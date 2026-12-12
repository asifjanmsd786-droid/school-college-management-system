import { randomBytes } from 'node:crypto';

export interface InquiryTrackerIdentity {
  referenceNo: string;
  storedEmail?: string | null;
  suppliedEmail?: string | null;
}

const SECURE_REFERENCE_PATTERN = /^INQ-\\d{4}-[A-F0-9]{32}$/i;

export function createInquiryReference(now = new Date()): string {
  return `INQ-${now.getFullYear()}-${randomBytes(16).toString('hex').toUpperCase()}`;
}

/**
 * New public inquiry references contain 128 bits of cryptographically secure
 * entropy. Older short references remain trackable only with their exact
 * submission email as a second factor.
 */
export function isSecureInquiryReference(referenceNo: string): boolean {
  return SECURE_REFERENCE_PATTERN.test(referenceNo.trim());
}

export function canTrackInquiry(identity: InquiryTrackerIdentity): boolean {
  const storedEmail = (identity.storedEmail || '').trim().toLowerCase();
  const suppliedEmail = (identity.suppliedEmail || '').trim().toLowerCase();

  if (storedEmail) {
    return Boolean(suppliedEmail) && suppliedEmail === storedEmail;
  }

  return isSecureInquiryReference(identity.referenceNo);
}
