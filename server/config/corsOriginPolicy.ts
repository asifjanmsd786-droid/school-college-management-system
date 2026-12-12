const DEFAULT_ALLOWED_PRODUCTION_ORIGINS = new Set([
  'https://school-college-managment-system.vercel.app',
  'https://school-college_managment-system.vercel.app',
  'https://school-collegemanagment-system.vercel.app',
  'https://school-college-management-system-phi.vercel.app',
]);

export function normalizeOrigin(origin: string): string {
  return origin.trim().replace(/^['"]+|['"]+$/g, '').replace(/\\/+$/, '').toLowerCase();
}

/** Production browser origins must be explicitly trusted; arbitrary project-like
 * Vercel preview subdomains are not trusted automatically. Add approved previews
 * through the comma-separated CORS_ORIGIN environment variable.
 */
export function isAllowedProductionOrigin(origin: string, configuredOrigins: readonly string[]): boolean {
  const normalizedOrigin = normalizeOrigin(origin);
  if (!normalizedOrigin) return false;
  if (DEFAULT_ALLOWED_PRODUCTION_ORIGINS.has(normalizedOrigin)) return true;
  return configuredOrigins.some(configured => normalizeOrigin(configured) === normalizedOrigin);
}
