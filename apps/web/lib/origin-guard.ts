// CSRF defense-in-depth for Cookie-authenticated state-changing routes, per
// docs/architecture/2026-12-web-auth-implementation-plan.md section 2. SameSite=Strict
// (session-cookie.ts) is the primary defense; this Origin check is the second,
// independent layer recommended for POST/PUT/PATCH/DELETE route handlers, matching the
// double-submit pattern already called for in
// docs/architecture/2026-11-09-web-auth-api-boundary.md section 2.

export interface OriginCheckResult {
  ok: boolean;
  reason?: 'missing_origin' | 'mismatched_origin';
}

/**
 * `allowedOrigin` should be the deployed app's own origin (e.g. from an env var set at
 * deploy time), never derived from the request itself. Returns ok:false if the Origin
 * header is absent or does not exactly match -- callers should fail closed (403).
 */
export function checkSameOrigin(request: Request, allowedOrigin: string): OriginCheckResult {
  const origin = request.headers.get('origin');
  if (!origin) return { ok: false, reason: 'missing_origin' };
  if (origin !== allowedOrigin) return { ok: false, reason: 'mismatched_origin' };
  return { ok: true };
}
