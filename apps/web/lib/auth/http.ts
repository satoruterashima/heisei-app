// Shared behaviour of the BFF routes: fail closed, never cache, never leak details.

import { NextResponse, type NextRequest } from 'next/server';

import { checkSameOrigin } from '../origin-guard';
import { callerKey, type RateScope } from './rate-limit';
import { CHALLENGE_COOKIE_NAME, cookieAttributes, sessionCookieName } from '../session-cookie';
import { getSessionService } from './runtime';
import { AuthError, type AuthErrorCode, type SessionService } from './session-service';

const STATUS: Record<AuthErrorCode, number> = {
  challenge_invalid: 400,
  credential_rejected: 401,
  credential_replayed: 401,
  reauthentication_required: 401,
  unauthenticated: 401,
  session_revoked: 401,
  not_registered: 403,
  email_not_verified: 403,
  account_not_active: 403,
  busy: 409,
  provider_unavailable: 503,
  rate_limited: 429,
};

export function reply(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

export function errorReply(code: string, status: number): NextResponse {
  return reply({ error: { code } }, status);
}

export const readSessionId = (request: NextRequest) => request.cookies.get(sessionCookieName())?.value;

export function clearCookie(response: NextResponse, name: string): void {
  response.cookies.set(name, '', cookieAttributes(0));
}

async function run(handler: (service: SessionService) => Promise<NextResponse>): Promise<NextResponse> {
  try {
    const service = await getSessionService();
    if (!service) return errorReply('provider_unavailable', 503);
    return await handler(service);
  } catch (error) {
    if (error instanceof AuthError) {
      const response = errorReply(error.code, STATUS[error.code]);
      if (error.retryAfterSeconds) response.headers.set('Retry-After', String(error.retryAfterSeconds));
      return response;
    }
    // Storage failure: report it, and keep the cookie so that the call can be retried.
    return errorReply('unavailable', 503);
  }
}

export function handleRead(handler: (service: SessionService) => Promise<NextResponse>): Promise<NextResponse> {
  return run(handler);
}

/** Every state-changing route goes through the Origin check first. */
export async function handleMutation(request: NextRequest, handler: (service: SessionService) => Promise<NextResponse>, rateScope?: RateScope): Promise<NextResponse> {
  const check = checkSameOrigin(request, process.env.APP_ORIGIN);
  if (!check.ok) {
    return check.reason === 'misconfigured' ? errorReply('misconfigured', 500) : errorReply('forbidden', 403);
  }
  return run(async (service) => {
    // Before any work: a limited caller never reaches the provider or the database.
    if (rateScope) await service.rateLimit(rateScope, callerKey(request));
    return handler(service);
  });
}

export async function exchangeCredential(request: NextRequest, mode: 'login' | 'register'): Promise<NextResponse> {
  return handleMutation(request, async (service) => {
    const body = (await request.json().catch(() => null)) as { credential?: unknown; refreshSecret?: unknown; challenge?: unknown } | null;
    const { credential, refreshSecret, challenge } = body ?? {};
    if (typeof credential !== 'string' || !credential || credential.length > 16_384 || typeof challenge !== 'string'
      || (refreshSecret !== undefined && (typeof refreshSecret !== 'string' || refreshSecret.length > 8_192))) {
      return errorReply('invalid_request', 400);
    }
    // The challenge must also be the one this browser was given.
    if (challenge !== request.cookies.get(CHALLENGE_COOKIE_NAME)?.value) return errorReply('challenge_invalid', 400);

    const sessionId = await service.signIn(
      mode,
      { token: credential, ...(refreshSecret ? { refreshSecret } : {}) },
      challenge,
      readSessionId(request),
    );
    const response = reply({ data: { authenticated: true } });
    response.cookies.set(sessionCookieName(), sessionId, cookieAttributes(service.config.absoluteMs / 1000));
    clearCookie(response, CHALLENGE_COOKIE_NAME);
    return response;
  }, mode);
}
