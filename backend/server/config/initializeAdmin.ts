import bcrypt from 'bcryptjs';
import { UserModel } from '../models';

/**
 * Idempotently creates the first administrator in MongoDB.
 * Credentials are supplied at deployment/setup time and are never stored in source code.
 * Existing accounts are never overwritten on startup.
 */
export async function initializeAdminAccount(): Promise<void> {
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const initialPassword = process.env.ADMIN_INITIAL_PASSWORD;

  if (!email && !initialPassword) {
    console.warn('[Auth Init] ADMIN_EMAIL and ADMIN_INITIAL_PASSWORD are not configured; skipping first-admin initialization.');
    return;
  }

  if (!email || !initialPassword) {
    throw new Error('[Auth Init] ADMIN_EMAIL and ADMIN_INITIAL_PASSWORD must both be configured together.');
  }

  if (initialPassword.length < 12) {
    throw new Error('[Auth Init] ADMIN_INITIAL_PASSWORD must be at least 12 characters long.');
  }

  const existing = await UserModel.findOne({ email }).select('_id role status').lean();
  if (existing) {
    if (existing.role !== 'super_admin' && existing.role !== 'admin') {
      throw new Error(`[Auth Init] ADMIN_EMAIL belongs to a non-admin account (${existing.role}); refusing to change its privileges.`);
    }
    console.log(`[Auth Init] Administrator account already exists for ${email}; no password or role changes were made.`);
    return;
  }

  const password_hash = await bcrypt.hash(initialPassword, 12);
  await UserModel.create({
    email,
    password_hash,
    name: process.env.ADMIN_NAME?.trim() || 'Principal & Chief Administrator',
    role: 'super_admin',
    phone: process.env.ADMIN_PHONE?.trim() || '',
    status: 'active',
  });

  console.log(`[Auth Init] Initial super administrator created in MongoDB for ${email}.`);
}
