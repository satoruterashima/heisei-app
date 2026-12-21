// Cookie attributes per docs/architecture/2026-12-web-auth-implementation-plan.md
// section 1. The cookie value is always an opaque session id (crypto.randomUUID()),
// never a JWT or any other credential -- see session-store.ts.

export const SESSION_COOKIE_NAME = 'heisei_session';

export interface SessionCookieOptions {
  maxAgeSeconds: number;
  /** Set to false only for local http:// development; never in a real deployment. */
  secure: boolean;
}

export function sessionCookieAttributes({ maxAgeSeconds, secure }: SessionCookieOptions) {
  return {
    httpOnly: true,
    secure,
    sameSite: 'strict' as const,
    path: '/',
    maxAge: maxAgeSeconds,
  };
}

/** `secure` defaults to true; callers running under plain http (local dev only) pass false explicitly. */
export function defaultSessionCookieOptions(maxAgeSeconds: number, secure = true): SessionCookieOptions {
  return { maxAgeSeconds, secure };
}
