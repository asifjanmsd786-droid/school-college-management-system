/**
 * Shared deployment-mode detection.
 * Railway sets RAILWAY_ENVIRONMENT_NAME even when NODE_ENV is not set to production.
 * Vercel preview/production functions must also use strict production guards;
 * only the explicit local "vercel dev" environment remains development mode.
 */
export function isProductionEnvironment(): boolean {
  const isVercelDeployment =
    process.env.VERCEL === '1' && process.env.VERCEL_ENV !== 'development';

  return process.env.NODE_ENV === 'production' ||
    process.env.RAILWAY_ENVIRONMENT_NAME === 'production' ||
    isVercelDeployment;
}
