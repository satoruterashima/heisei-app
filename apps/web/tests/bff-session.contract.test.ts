import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

import { sessionStore } from '@/lib/session-store';
import { SESSION_COOKIE_NAME } from '@/lib/session-cookie';
import { POST as mockLogin } from '@/app/api/auth/mock-login/route';
import { POST as logout } from '@/app/api/auth/logout/route';
import { GET as sessionStatus } from '@/app/api/auth/session/route';
import { POST as exampleAction } from '@/app/api/bff/example-action/route';

// Contract tests for the BFF session prototype described in
// docs/architecture/2026-12-web-auth-implementation-plan.md. These exercise the real
// route handler functions (not a mocked Next.js runtime) against the real
// InMemorySessionStore singleton -- no network, no apps/api, no real identity
// provider. They verify the *contract* every future real route must keep: the
// browser never receives a bearer token or userId, logout is immediately effective,
// and state-changing routes reject a missing/foreign Origin.

const APP_ORIGIN = 'https://heisei.example.test';

function postJson(url: string, body: unknown, extraHeaders: Record<string, string> = {}) {
  return new NextRequest(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...extraHeaders },
    body: JSON.stringify(body),
  });
}

function extractSetCookie(response: Response): string | undefined {
  return response.headers.get('set-cookie') ?? undefined;
}

describe('BFF session prototype', () => {
  const previousOrigin = process.env.APP_ORIGIN;

  beforeEach(() => {
    process.env.APP_ORIGIN = APP_ORIGIN;
    sessionStore.__clearAllForTests();
  });

  afterEach(() => {
    process.env.APP_ORIGIN = previousOrigin;
    vi.unstubAllEnvs();
  });

  it('mock-login sets an HttpOnly, Secure, SameSite=Strict cookie containing only an opaque id', async () => {
    const response = await mockLogin(
      postJson(`${APP_ORIGIN}/api/auth/mock-login`, { userId: 'user-1', bearerToken: 'upstream-jwt-should-never-leak' }),
    );
    expect(response.status).toBe(200);

    const setCookie = extractSetCookie(response);
    expect(setCookie).toBeDefined();
    expect(setCookie).toContain(`${SESSION_COOKIE_NAME}=`);
    expect(setCookie?.toLowerCase()).toContain('httponly');
    expect(setCookie?.toLowerCase()).toContain('secure');
    expect(setCookie?.toLowerCase()).toContain('samesite=strict');

    // The cookie value must be an opaque session id, never the bearer token, the
    // userId, or anything derived from them in a reversible way.
    expect(setCookie).not.toContain('upstream-jwt-should-never-leak');
    expect(setCookie).not.toContain('user-1');

    const body = await response.json();
    expect(JSON.stringify(body)).not.toContain('upstream-jwt-should-never-leak');
  });

  it('session status reflects true only after login and false again after logout (no caching)', async () => {
    const loginResponse = await mockLogin(
      postJson(`${APP_ORIGIN}/api/auth/mock-login`, { userId: 'user-2', bearerToken: 'token-2' }),
    );
    const cookieHeader = extractSetCookie(loginResponse)!.split(';')[0];

    const statusWhileLoggedIn = await sessionStatus(
      new NextRequest(`${APP_ORIGIN}/api/auth/session`, { headers: { cookie: cookieHeader } }),
    );
    expect(statusWhileLoggedIn.headers.get('cache-control')).toBe('no-store');
    expect((await statusWhileLoggedIn.json()).data.authenticated).toBe(true);

    const logoutResponse = await logout(
      postJson(`${APP_ORIGIN}/api/auth/logout`, {}, { cookie: cookieHeader, origin: APP_ORIGIN }),
    );
    expect(logoutResponse.status).toBe(200);

    // Immediate revocation: the very next request with the same (now-destroyed)
    // session cookie must report logged out, with no propagation delay. This is the
    // property an eventually-consistent store (e.g. Workers KV) could not guarantee,
    // which is why the design doc requires a strongly-consistent store here.
    const statusAfterLogout = await sessionStatus(
      new NextRequest(`${APP_ORIGIN}/api/auth/session`, { headers: { cookie: cookieHeader } }),
    );
    expect((await statusAfterLogout.json()).data.authenticated).toBe(false);
  });

  it('rejects state-changing requests with a missing or mismatched Origin (CSRF defense-in-depth)', async () => {
    const loginResponse = await mockLogin(
      postJson(`${APP_ORIGIN}/api/auth/mock-login`, { userId: 'user-3', bearerToken: 'token-3' }),
    );
    const cookieHeader = extractSetCookie(loginResponse)!.split(';')[0];

    const missingOrigin = await exampleAction(
      postJson(`${APP_ORIGIN}/api/bff/example-action`, {}, { cookie: cookieHeader }),
    );
    expect(missingOrigin.status).toBe(403);

    const foreignOrigin = await exampleAction(
      postJson(`${APP_ORIGIN}/api/bff/example-action`, {}, { cookie: cookieHeader, origin: 'https://attacker.example' }),
    );
    expect(foreignOrigin.status).toBe(403);

    const sameOrigin = await exampleAction(
      postJson(`${APP_ORIGIN}/api/bff/example-action`, {}, { cookie: cookieHeader, origin: APP_ORIGIN }),
    );
    expect(sameOrigin.status).toBe(200);
  });

  it('rejects an authenticated-route request with no session cookie, even with a correct Origin', async () => {
    const response = await exampleAction(
      postJson(`${APP_ORIGIN}/api/bff/example-action`, {}, { origin: APP_ORIGIN }),
    );
    expect(response.status).toBe(401);
  });

  it.each(['production', ''])('disables mock authentication when NODE_ENV is "%s"', async (nodeEnv) => {
    const loginResponse = await mockLogin(
      postJson(`${APP_ORIGIN}/api/auth/mock-login`, { userId: 'user-4', bearerToken: 'token-4' }),
    );
    const cookieHeader = extractSetCookie(loginResponse)!.split(';')[0];

    vi.stubEnv('NODE_ENV', nodeEnv);

    const blocked = await mockLogin(
      postJson(`${APP_ORIGIN}/api/auth/mock-login`, { userId: 'user-4', bearerToken: 'token-4' }),
    );
    expect(blocked.status).toBe(404);
    expect(extractSetCookie(blocked)).toBeUndefined();
    await expect(
      sessionStore.create({ userId: 'user-4', bearerToken: 'token-4', expiresAt: Date.now() + 1000 }),
    ).rejects.toThrow('disabled');

    // Even a session created earlier is not honoured.
    const action = await exampleAction(
      postJson(`${APP_ORIGIN}/api/bff/example-action`, {}, { cookie: cookieHeader, origin: APP_ORIGIN }),
    );
    expect(action.status).toBe(401);
  });

  it.each([undefined, ''])('fails closed with 500 when APP_ORIGIN is %s', async (value) => {
    if (value === undefined) delete process.env.APP_ORIGIN;
    else process.env.APP_ORIGIN = value;
    for (const [handler, path] of [[logout, '/api/auth/logout'], [exampleAction, '/api/bff/example-action']] as const) {
      const response = await handler(postJson(`${APP_ORIGIN}${path}`, {}, { origin: APP_ORIGIN }));
      expect(response.status).toBe(500);
    }
  });
});
