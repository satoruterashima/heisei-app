// Session cookie attributes. The value is always an opaque random id, never a JWT
// or any other provider credential.

import { configuredOrigin } from './origin-guard';

export const CHALLENGE_COOKIE_NAME = 'heisei_challenge';

/** Over https the __Host- prefix pins the cookie to this exact host and path "/". */
export function sessionCookieName(appOrigin: string | undefined = process.env.APP_ORIGIN): string {
  return isSecure(appOrigin) ? '__Host-heisei_session' : 'heisei_session';
}

export function cookieAttributes(maxAgeSeconds: number, appOrigin: string | undefined = process.env.APP_ORIGIN) {
  return {
    httpOnly: true,
    secure: isSecure(appOrigin),
    sameSite: 'strict' as const,
    path: '/',
    maxAge: maxAgeSeconds,
  };
}

/** Only an explicitly configured local http origin turns Secure off. */
function isSecure(appOrigin: string | undefined): boolean {
  return !configuredOrigin(appOrigin)?.startsWith('http:');
}
