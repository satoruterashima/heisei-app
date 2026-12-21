import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

import { POST as challengeRoute } from '../app/api/auth/challenge/route';
import { POST as registerRoute } from '../app/api/auth/register/route';
import { POST as loginRoute } from '../app/api/auth/login/route';
import { POST as logoutRoute } from '../app/api/auth/logout/route';
import { POST as logoutAllRoute } from '../app/api/auth/logout-all/route';
import { GET as sessionRoute } from '../app/api/auth/session/route';
import { POST as actionRoute } from '../app/api/bff/example-action/route';
import { SessionService } from '../lib/auth/session-service';
import { createFakeProvider, memoryAccounts } from '../lib/auth/testing/fake-provider';
import { memoryStores } from '../lib/auth/testing/memory-stores';
import { getSessionService } from '../lib/auth/runtime';
import { checkSameOrigin } from '../lib/origin-guard';
import { cookieAttributes, sessionCookieName } from '../lib/session-cookie';

const ORIGIN = 'https://heisei.test';
const COOKIE = '__Host-heisei_session';
const config = { idleMs: 60_000, absoluteMs: 120_000, challengeMs: 60_000, signInMaxAgeSeconds: 300 };
const globals = globalThis as { __HEISEI_TEST_SERVICE__?: SessionService; __HEISEI_SESSION_NAMESPACES__?: unknown };

let fake: Awaited<ReturnType<typeof createFakeProvider>>;

beforeEach(async () => {
  vi.stubEnv('APP_ORIGIN', ORIGIN);
  fake = await createFakeProvider();
  globals.__HEISEI_TEST_SERVICE__ = new SessionService(memoryStores().namespaces, fake.provider, memoryAccounts().directory, config);
});

afterEach(() => {
  delete globals.__HEISEI_TEST_SERVICE__;
  delete globals.__HEISEI_SESSION_NAMESPACES__;
  vi.unstubAllEnvs();
});

type Options = { method?: string; origin?: string | null; cookies?: Record<string, string>; body?: unknown };

function request(path: string, { method = 'POST', origin = ORIGIN, cookies = {}, body }: Options = {}): NextRequest {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (origin) headers.set('origin', origin);
  const cookie = Object.entries(cookies).map(([name, value]) => `${name}=${value}`).join('; ');
  if (cookie) headers.set('cookie', cookie);
  return new NextRequest(`${ORIGIN}${path}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
}

async function signUp(subject = 'alice', cookies: Record<string, string> = {}, route = registerRoute) {
  const issued = await challengeRoute(request('/api/auth/challenge'));
  const { challenge } = (await issued.json()).data;
  return route(request('/api/auth/register', {
    cookies: { ...cookies, heisei_challenge: challenge },
    body: { credential: await fake.issueToken(subject), challenge },
  }));
}

const sessionOf = async (value: string | undefined) =>
  (await (await sessionRoute(request('/api/auth/session', { method: 'GET', cookies: value ? { [COOKIE]: value } : {} }))).json()).data;

describe('BFF session routes', () => {
  it('sets a host-only, HttpOnly, Secure, SameSite=Strict cookie holding an opaque id', async () => {
    const response = await signUp();
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const header = response.headers.getSetCookie().find((cookie) => cookie.startsWith(COOKIE))!;
    expect(header).toMatch(/HttpOnly/iu);
    expect(header).toMatch(/Secure/iu);
    expect(header).toMatch(/SameSite=strict/iu);
    expect(header).toMatch(/Path=\//iu);
    expect(header).not.toMatch(/Domain=/iu);
    expect(response.cookies.get(COOKIE)!.value).toMatch(/^[A-Za-z0-9_-]{43}$/u);
  });

  it('exposes only states, and regenerates the id on every sign-in', async () => {
    const first = (await signUp()).cookies.get(COOKIE)!.value;
    expect(await sessionOf(first)).toEqual({ available: true, testMode: false, authenticated: true, expired: false, emailVerified: false, phoneVerified: false });
    const second = (await signUp('alice', { [COOKIE]: first }, loginRoute)).cookies.get(COOKIE)!.value;
    expect(second).not.toBe(first);
    expect(await sessionOf(first)).toMatchObject({ authenticated: false, expired: true });
    expect(await sessionOf(undefined)).toMatchObject({ authenticated: false, expired: false });
  });

  it('requires the challenge issued to the same browser', async () => {
    const { challenge } = (await (await challengeRoute(request('/api/auth/challenge'))).json()).data;
    const response = await registerRoute(request('/api/auth/register', { body: { credential: await fake.issueToken('bob'), challenge } }));
    expect(response.status).toBe(400);
  });

  it('logs out on the server and clears the cookie', async () => {
    const id = (await signUp()).cookies.get(COOKIE)!.value;
    const response = await logoutRoute(request('/api/auth/logout', { cookies: { [COOKIE]: id } }));
    expect(response.cookies.get(COOKIE)?.value).toBe('');
    expect(await sessionOf(id)).toMatchObject({ authenticated: false });
  });

  it('logs out every device', async () => {
    const first = (await signUp('carol')).cookies.get(COOKIE)!.value;
    const second = (await signUp('carol')).cookies.get(COOKIE)!.value;
    expect((await logoutAllRoute(request('/api/auth/logout-all', { cookies: { [COOKIE]: first } }))).status).toBe(200);
    expect(await sessionOf(second)).toMatchObject({ authenticated: false });
  });

  it('rejects state changes from another or a missing origin', async () => {
    const id = (await signUp()).cookies.get(COOKIE)!.value;
    const cookies = { [COOKIE]: id };
    for (const route of [challengeRoute, registerRoute, loginRoute, logoutRoute, logoutAllRoute, actionRoute]) {
      expect((await route(request('/x', { cookies, origin: 'https://evil.test' }))).status).toBe(403);
      expect((await route(request('/x', { cookies, origin: null }))).status).toBe(403);
    }
    expect(await sessionOf(id)).toMatchObject({ authenticated: true });
  });

  it.each(['', 'https://heisei.test/', 'http://heisei.test', 'not a url'])('fails closed when APP_ORIGIN is %j', async (value) => {
    vi.stubEnv('APP_ORIGIN', value);
    expect((await logoutRoute(request('/api/auth/logout'))).status).toBe(500);
  });

  it('serves the protected action only to a live session', async () => {
    expect((await actionRoute(request('/api/bff/example-action'))).status).toBe(401);
    const id = (await signUp()).cookies.get(COOKIE)!.value;
    expect((await actionRoute(request('/api/bff/example-action', { cookies: { [COOKIE]: id } }))).status).toBe(200);
  });

  it('answers 503 without details, and keeps the cookie, when storage fails', async () => {
    const id = (await signUp()).cookies.get(COOKIE)!.value;
    globals.__HEISEI_TEST_SERVICE__ = new SessionService(
      { ...memoryStores().namespaces, session: () => { throw new Error('secret detail'); } },
      fake.provider, memoryAccounts().directory, config,
    );
    const response = await logoutRoute(request('/api/auth/logout', { cookies: { [COOKIE]: id } }));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: { code: 'unavailable' } });
    expect(response.headers.getSetCookie()).toHaveLength(0);
  });
});

describe('production-like runtime', () => {
  it('has no test authentication and no working sign-in, even if requested', async () => {
    delete globals.__HEISEI_TEST_SERVICE__;
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('HEISEI_TEST_AUTH', '1');
    expect(await getSessionService()).toBeNull();
    globals.__HEISEI_SESSION_NAMESPACES__ = memoryStores().namespaces;
    const service = await getSessionService();
    expect(service?.available).toBe(false);
    expect((await challengeRoute(request('/api/auth/challenge'))).status).toBe(503);
    expect(await sessionOf(undefined)).toMatchObject({ available: false, testMode: false, authenticated: false });
  });
});

describe('cookie and origin helpers', () => {
  it('turns Secure off only for a configured local http origin', () => {
    expect(cookieAttributes(1, 'http://127.0.0.1:8787').secure).toBe(false);
    expect(cookieAttributes(1, undefined).secure).toBe(true);
    expect(cookieAttributes(1, 'http://heisei.test').secure).toBe(true);
    expect(sessionCookieName('http://localhost:3000')).toBe('heisei_session');
  });

  it('matches the origin exactly', () => {
    const from = (origin: string) => new Request(ORIGIN, { headers: { origin } });
    expect(checkSameOrigin(from(ORIGIN), ORIGIN)).toEqual({ ok: true });
    expect(checkSameOrigin(from(`${ORIGIN}.evil.test`), ORIGIN)).toMatchObject({ reason: 'mismatched_origin' });
  });
});

describe('service worker', () => {
  it('stores nothing, so authenticated responses cannot be cached by it', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
    expect(source).not.toMatch(/caches\.|cache\.put|respondWith/u);
  });
});
