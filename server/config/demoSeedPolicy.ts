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

const ALLOWED_DEMO_DATABASES = new Set(['school_management_integration_test', 'school_management_demo']);

function getMongoDatabaseName(uri: string): string {
  try {
    const withoutProtocol = uri.replace(/^mongodb(?:\+srv)?:\/\//i, '');
    const hostAndPath = withoutProtocol.slice(withoutProtocol.lastIndexOf('@') + 1);
    const slashIndex = hostAndPath.indexOf('/');
    if (slashIndex < 0) return '';
    const rawName = hostAndPath.slice(slashIndex + 1).split(/[?#]/, 1)[0]?.trim() || '';
    return decodeURIComponent(rawName);
  } catch {
    return '';
  }
}

/**
 * Demo records may be seeded into a fresh local database, or into the one
 * explicitly designated integration-test Atlas database. Production and all
 * other Atlas databases remain prohibited. The seeder independently refuses
 * to write if ANY application collection already contains a record.
 */
export function getDemoSeedPolicy(env: DemoSeedEnvironment): DemoSeedPolicy {
  const nodeEnv = String(env.NODE_ENV || '').trim().toLowerCase();
  const railwayEnv = String(env.RAILWAY_ENVIRONMENT_NAME || '').trim().toLowerCase();
  if (nodeEnv === 'production' || railwayEnv === 'production') {
    return { allowed: false, reason: 'Demo seeding is prohibited in production.' };
  }

  const mongoUri = String(env.MONGODB_URI || '').trim();
  const isAtlas = /^mongodb\+srv:\/\//i.test(mongoUri) || mongoUri.toLowerCase().includes('.mongodb.net');
  if (isAtlas && (nodeEnv !== 'test' || !ALLOWED_DEMO_DATABASES.has(getMongoDatabaseName(mongoUri)))) {
    return {
      allowed: false,
      reason: 'Atlas demo seeding is allowed only in NODE_ENV=test against the isolated integration-test or demo database.',
    };
  }

  if (env.ENABLE_DEMO_SEED !== 'true') {
    return { allowed: false, reason: 'Set ENABLE_DEMO_SEED=true for an isolated demo database.' };
  }

  if (String(env.DEMO_SEED_PASSWORD || '').trim().length < 12) {
    return { allowed: false, reason: 'DEMO_SEED_PASSWORD must contain at least 12 characters.' };
  }

  return { allowed: true };
}
