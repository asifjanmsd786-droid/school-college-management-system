export type TrustProxySetting = boolean | number;

export interface TrustProxyResolution {
  value: TrustProxySetting;
  usedDefault: boolean;
}

const DEFAULT_TRUST_PROXY_HOPS = 1;
const MAX_TRUST_PROXY_HOPS = 10;

/**
 * Parse TRUST_PROXY without accepting unbounded or fractional hop counts.
 * An invalid explicit value falls back to the single Railway ingress hop.
 */
export function resolveTrustProxySetting(rawValue: string | undefined): TrustProxyResolution {
  const normalized = rawValue?.trim().toLowerCase() ?? '';
  if (!normalized) {
    return { value: DEFAULT_TRUST_PROXY_HOPS, usedDefault: false };
  }

  if (normalized === 'true') {
    return { value: true, usedDefault: false };
  }

  if (normalized === 'false') {
    return { value: false, usedDefault: false };
  }

  if (/^(0|[1-9]\d*)$/.test(normalized)) {
    const hops = Number(normalized);
    if (Number.isSafeInteger(hops) && hops <= MAX_TRUST_PROXY_HOPS) {
      return { value: hops, usedDefault: false };
    }
  }

  return { value: DEFAULT_TRUST_PROXY_HOPS, usedDefault: true };
}
