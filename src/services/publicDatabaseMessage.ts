export interface PublicHealthStatus {
  connected?: unknown;
  database?: {
    state?: unknown;
  } | null;
}

/**
 * Return a safe, user-facing message without exposing database hostnames,
 * credentials, provider errors, or internal connection diagnostics.
 */
export function getPublicDatabaseMessage(health: unknown): string | null {
  if (!health || typeof health !== 'object') return null;

  const status = health as PublicHealthStatus;
  if (status.connected !== false) return null;

  if (status.database?.state === 'connecting') {
    return 'School services are starting. Please wait a moment and try again.';
  }

  return 'School services are temporarily unavailable. Please try again later or contact the school system administrator.';
}
