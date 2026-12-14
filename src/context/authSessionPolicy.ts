/**
 * Only definitive authentication failures should discard a retained session.
 * Network and service failures are temporary and must not sign users out.
 */
export function shouldClearAuthSession(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('status' in error)) {
    return false;
  }

  return error.status === 401 || error.status === 403;
}
