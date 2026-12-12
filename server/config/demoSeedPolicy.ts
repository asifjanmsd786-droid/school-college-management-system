export interface DemoSeedEnvironment {
  NODE_ENV?: string;
  RAILWAY_ENVIRONMENT_NAME?: string;
  MONGODB_URI?: string;
  ENABLE_DEMO_SEED?: string;
  DEMO_SEED_PASSWORD?: string;
}

export type DemoSeedPolicy =
  | { allowed: true }
  | { allowed: false; reason: string };

/**
 * Demo records are for isolated local development only.
 * Production environments and MongoDB Atlas targets are always rejected,
 * even when ENABLE_DEMO_SEED is explicitly set.
 */
export function getDemoSeedPolicy(env: DemoSeedEnvironment): DemoSeedPolicy {
  const nodeEnv = String(env.NODE_ENV || '').trim().toLowerCase();
  const railwayEnv = String(env.RAILWAY_ENVIRONMENT_NAME || '').trim().toLowerCase();
  if (nodeEnv === 'production' || railwayEnv === 'production') {
    return { allowed: false, reason: 'Demo seeding is prohibited in production.' };
  }

  const mongoUri = String(env.MONGODB_URI || '').trim().toLowerCase();
  if (mongoUri.startsWith('mongodb+srv://') || mongoUri.includes('.mongodb.net')) {
    return { allowed: false, reason: 'Demo seeding is prohibited against MongoDB Atlas.' };
  }

  if (env.ENABLE_DEMO_SEED !== 'true') {
    return { allowed: false, reason: 'Set ENABLE_DEMO_SEED=true for an isolated local development database.' };
  }

  if (String(env.DEMO_SEED_PASSWORD || '').trim().length < 12) {
    return { allowed: false, reason: 'DEMO_SEED_PASSWORD must contain at least 12 characters.' };
  }

  return { allowed: true };
}
