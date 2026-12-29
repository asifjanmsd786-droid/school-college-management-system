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
