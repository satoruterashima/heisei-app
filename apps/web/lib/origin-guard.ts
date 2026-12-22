// CSRF defence for Cookie-authenticated state-changing routes. SameSite=Strict is
// the first layer; this explicit Origin check is the second.

export interface OriginCheckResult {
  ok: boolean;
  reason?: 'misconfigured' | 'missing_origin' | 'mismatched_origin';
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Accepts only a bare origin, over https, or over http for a local host. Anything
 * else is treated as unconfigured so that routes fail closed.
 */
export function configuredOrigin(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.origin !== value) return null;
    if (url.protocol === 'https:' || (url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname))) return value;
    return null;
  } catch {
    return null;
  }
}

/** `allowedOrigin` comes from deployment configuration, never from the request. */
export function checkSameOrigin(request: Request, allowedOrigin: string | undefined): OriginCheckResult {
  const expected = configuredOrigin(allowedOrigin);
  if (!expected) return { ok: false, reason: 'misconfigured' };
  const origin = request.headers.get('origin');
  if (!origin) return { ok: false, reason: 'missing_origin' };
  if (origin !== expected) return { ok: false, reason: 'mismatched_origin' };
  return { ok: true };
}
