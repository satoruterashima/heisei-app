// Rate-limit policy for the unauthenticated and credential-exchange endpoints.
//
// Counters live in RateLimitDO (a Durable Object), so they are shared by every
// isolate and survive restarts. Windows are fixed; the counter object is removed
// by an alarm when its window ends. If a counter cannot be read the request is
// refused (fail closed).
//
// Each scope has a budget per caller and one for everybody together. The global
// budget limits distributed abuse, at the cost that a flood can lock out normal
// users of that scope for one window; that trade-off is intended for a first release.

export type RateScope = 'challenge' | 'login' | 'register' | 'refresh' | 'verification' | 'mail' | 'reset';

export type RatePolicy = { windowMs: number; perCaller: number; global?: number };

const MINUTE = 60_000;

export const RATE_POLICY: Record<RateScope, RatePolicy> = {
  // One-time values (sign-in challenges) are cheap, but each one allocates an object.
  challenge: { windowMs: 10 * MINUTE, perCaller: 20, global: 2_000 },
  // Credential exchange, login: guessing and credential stuffing.
  login: { windowMs: 10 * MINUTE, perCaller: 10, global: 1_000 },
  // Registration creates accounts, and later sends SMS: the tightest budget.
  register: { windowMs: 60 * MINUTE, perCaller: 5, global: 300 },
  // Calls to the provider for a new token, per session.
  refresh: { windowMs: MINUTE, perCaller: 6 },
  // Emails the provider sends for us (verification resend, password reset): each one costs and can annoy.
  mail: { windowMs: 60 * MINUTE, perCaller: 5, global: 300 },
  reset: { windowMs: 60 * MINUTE, perCaller: 5, global: 300 },
  // Verification steps of a signed-in account (age declaration, status reads that reach the API).
  verification: { windowMs: 10 * MINUTE, perCaller: 20, global: 2_000 },
};

const IP = /^[0-9a-f:.]{3,45}$/iu;

/**
 * The caller used for the per-caller budget.
 *
 * `cf-connecting-ip` is set by Cloudflare's edge and is only trustworthy there, so it is
 * used only when HEISEI_TRUST_CF_CONNECTING_IP=1. Every other header, notably
 * x-forwarded-for, can be written by the client and is ignored. Without a trusted
 * address all callers share one bucket, which is safe but coarse.
 */
export function callerKey(request: Request, env: Record<string, string | undefined> = process.env): string {
  if (env.HEISEI_TRUST_CF_CONNECTING_IP === '1') {
    const address = request.headers.get('cf-connecting-ip')?.trim();
    if (address && IP.test(address)) return `ip:${address.toLowerCase()}`;
  }
  return 'shared';
}
