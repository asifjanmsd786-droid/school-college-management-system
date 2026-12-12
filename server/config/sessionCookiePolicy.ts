export type SessionCookieSameSite = 'Lax' | 'None';

export interface SessionCookiePolicy {
  sameSite: SessionCookieSameSite;
  secure: boolean;
}

/**
 * Cross-origin production frontends (for example Vercel -> Railway) require
 * SameSite=None; Secure so browsers can send the HttpOnly session cookie.
 * CORS remains the server-side origin boundary; it must not decide cookie flags.
 */
export function getSessionCookiePolicy(isProduction: boolean, isHttps: boolean): SessionCookiePolicy {
  const secure = isProduction && isHttps;
  return {
    sameSite: secure ? 'None' : 'Lax',
    secure,
  };
}
