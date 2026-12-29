import fs from 'node:fs';
import path from 'node:path';

const PRODUCTION_UPLOADS_ROOT = path.resolve('/data', 'uploads');

export function isPathInside(root: string, candidate: string): boolean {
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


/**
 * Create upload directories one level at a time in production. Checking each
 * existing component before descending prevents mkdir from following an
 * already-present symlink outside the persistent volume.
 */
export function ensureUploadsDirectory(
  candidateDirectory: string,
  isProduction: boolean,
  uploadsRoot = PRODUCTION_UPLOADS_ROOT
): void {
  const candidate = path.resolve(candidateDirectory);
  if (!isProduction) {
    fs.mkdirSync(candidate, { recursive: true });
    return;
  }

  const root = path.resolve(uploadsRoot);
  if (!isPathInside(root, candidate)) {
    throw new Error('Production upload directory is outside the persistent uploads volume.');
  }

  fs.mkdirSync(path.dirname(root), { recursive: true });
  if (fs.existsSync(root)) {
    if (fs.lstatSync(root).isSymbolicLink()) {
      throw new Error('Production uploads root must not be a symbolic link.');
    }
  } else {
    fs.mkdirSync(root);
  }
  assertUploadsPathIsSafe(root, true, root);

  const relative = path.relative(root, candidate);
  let current = root;
  for (const segment of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    if (fs.existsSync(current)) {
      const stat = fs.lstatSync(current);
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new Error('Production upload directory contains an unsafe filesystem entry.');
      }
    } else {
      fs.mkdirSync(current, { mode: 0o700 });
    }
    assertUploadsPathIsSafe(current, true, root);
  }
}
