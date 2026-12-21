import { NextRequest, NextResponse } from 'next/server';

import { isMockAuthAllowed, sessionStore, SESSION_TTL_MS } from '@/lib/session-store';
import { SESSION_COOKIE_NAME, defaultSessionCookieOptions, sessionCookieAttributes } from '@/lib/session-cookie';

// DEV/TEST-ONLY MOCK. This route does not verify any credential, call packages/auth,
// or contact any identity provider -- it exists only to demonstrate and contract-test
// the session-creation half of the BFF design (docs/architecture/
// 2026-12-web-auth-implementation-plan.md section 3) before a real login flow exists.
// A real implementation replaces the body of this handler with: verify the user's
// credential via the (not-yet-selected, project.md "未選定") identity provider, obtain
// a Bearer JWT that packages/auth's JwksJwtVerifier can already validate, then create
// the session exactly as below. The route path and response shape are also mocked;
// the real route will not be named "mock-login".
export async function POST(request: NextRequest) {
  // Answer as if the route did not exist in production.
  if (!isMockAuthAllowed()) return new NextResponse(null, { status: 404 });

  const body = (await request.json().catch(() => null)) as { userId?: unknown; bearerToken?: unknown } | null;
  if (!body || typeof body.userId !== 'string' || typeof body.bearerToken !== 'string') {
    return NextResponse.json({ error: { code: 'invalid_request', message: 'userId and bearerToken are required' } }, { status: 400 });
  }

  const { sessionId } = await sessionStore.create({
    userId: body.userId,
    bearerToken: body.bearerToken,
    expiresAt: Date.now() + SESSION_TTL_MS,
  });

  const response = NextResponse.json({ data: { authenticated: true } }, { status: 200 });
  const secure = request.nextUrl.protocol === 'https:';
  response.cookies.set(
    SESSION_COOKIE_NAME,
    sessionId,
    sessionCookieAttributes(defaultSessionCookieOptions(SESSION_TTL_MS / 1000, secure)),
  );
  return response;
}
