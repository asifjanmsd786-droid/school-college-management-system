const DEFAULT_ALLOWED_PRODUCTION_ORIGINS = new Set([
  'https://school-college-managment-system.vercel.app',
  'https://school-college_managment-system.vercel.app',
  'https://school-collegemanagment-system.vercel.app',
  'https://school-college-management-system-phi.vercel.app',
]);

// Only allow deployment URLs belonging to this exact Vercel project/team.
// This does not trust arbitrary *.vercel.app origins.
const SCHOOL_PROJECT_PREVIEW_ORIGIN =
  /^https:\/\/school-college-management-system-[a-z0-9-]+-asifjanmsd(?:786)?-7060\.vercel\.app$/;

export function normalizeOrigin(origin: string): string {
  return origin.trim().replace(/^['"]+|['"]+$/g, '').replace(/\/+$/, '').toLowerCase();
}

/** Production browser origins must be explicitly trusted. The project-scoped
 * preview rule permits this Vercel project's unique preview deployment URLs
 * without trusting arbitrary Vercel tenants or unrelated projects.
 */
export function isAllowedProductionOrigin(origin: string, configuredOrigins: readonly string[]): boolean {
  const normalizedOrigin = normalizeOrigin(origin);
  if (!normalizedOrigin) return false;
  if (DEFAULT_ALLOWED_PRODUCTION_ORIGINS.has(normalizedOrigin)) return true;
  if (SCHOOL_PROJECT_PREVIEW_ORIGIN.test(normalizedOrigin)) return true;
  return configuredOrigins.some(configured => normalizeOrigin(configured) === normalizedOrigin);
}
