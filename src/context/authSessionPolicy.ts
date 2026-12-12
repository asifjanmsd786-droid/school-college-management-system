/**
 * Only definitive authentication failures should discard a locally retained
 * session. Network and service failures are temporary and must not sign users
 * out or erase their tab-scoped fallback token.
 */
export function shouldClearAuthSession(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('status' in error)) {
    return false;
  }

  return error.status === 401 || error.status === 403;
}
