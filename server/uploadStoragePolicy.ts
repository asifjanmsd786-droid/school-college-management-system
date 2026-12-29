import fs from 'node:fs';
import path from 'node:path';

const PRODUCTION_UPLOADS_ROOT = path.resolve('/data', 'uploads');

function isPathInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === '' || (
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

/**
 * Keep production uploads on Railway's persistent /data volume.
 * A misconfigured environment variable must never redirect files to an
 * ephemeral container directory or an unrelated filesystem location.
 */
export function resolveUploadsBaseDir(
  configuredDirectory: string | undefined,
  isProduction: boolean,
  workingDirectory = process.cwd()
): string {
  const configured = configuredDirectory?.trim();

  if (isProduction) {
    if (!configured) return PRODUCTION_UPLOADS_ROOT;
    const resolved = path.resolve(configured);
    return isPathInside(PRODUCTION_UPLOADS_ROOT, resolved)
      ? resolved
      : PRODUCTION_UPLOADS_ROOT;
  }

  return configured
    ? path.resolve(workingDirectory, configured)
    : path.resolve(workingDirectory, 'data', 'uploads');
}

/**
 * Validate the filesystem's real path after directories exist. Lexical path
 * checks alone do not detect a symlink inside /data/uploads that points
 * outside the persistent volume.
 *
 * This is a defense-in-depth check; callers should keep the directory tree
 * writable only by the application process to avoid filesystem race attacks.
 */
export function assertUploadsPathIsSafe(
  candidateDirectory: string,
  isProduction: boolean,
  uploadsRoot = PRODUCTION_UPLOADS_ROOT
): void {
  if (!isProduction) return;

  const normalizedRoot = path.resolve(uploadsRoot);
  const realRoot = fs.realpathSync(normalizedRoot);
  if (realRoot !== normalizedRoot) {
    throw new Error('Production uploads root must not be a symbolic link.');
  }

  const realCandidate = fs.realpathSync(path.resolve(candidateDirectory));
  if (!isPathInside(realRoot, realCandidate)) {
    throw new Error('Production upload directory resolves outside the persistent uploads volume.');
  }
}
