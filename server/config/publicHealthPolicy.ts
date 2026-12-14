export type PublicDatabaseState = 'connecting' | 'disconnected' | 'connected' | 'error';

export interface PublicHealthResponse {
  status: 'ok' | 'degraded';
  connected: boolean;
  database: {
    connected: boolean;
    state: PublicDatabaseState;
  };
}

/**
 * Public uptime endpoint contract. Deliberately excludes database names,
 * hostnames, storage paths, user counts, and provider error messages.
 */
export function buildPublicHealthResponse(
  connected: boolean,
  state: PublicDatabaseState,
): PublicHealthResponse {
  return {
    status: connected ? 'ok' : 'degraded',
    connected,
    database: {
      connected,
      state,
    },
  };
}
