import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { FirebaseClientError, HeldCredential, createFirebaseRestClient, exchangeForSession } from '../lib/auth/firebase-client';

const API_KEY = 'AIzaFakeKeyForTestsOnly000000000';

type Call = { url: string; body: Record<string, unknown>; init: RequestInit };
function fakeFirebase(reply: (method: string, body: Record<string, unknown>) => Response) {
  const calls: Call[] = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    calls.push({ url, body, init: init ?? {} });
    return reply(/accounts:(\w+)\?/u.exec(url)![1]!, body);
  }) as typeof fetch;
  return { calls, client: createFirebaseRestClient({ apiKey: API_KEY, fetcher }) };
}
const ok = (body: unknown) => new Response(JSON.stringify(body));
const fail = (message: string, status = 400) => new Response(JSON.stringify({ error: { message } }), { status });

afterEach(() => vi.unstubAllGlobals());

describe('Firebase browser client (REST, memory only)', () => {
  it('registers and signs in with email and password, returning a credential held in memory', async () => {
    const { client, calls } = fakeFirebase(() => ok({ idToken: 'id-1', refreshToken: 'refresh-1' }));
    const created = await client.signUp('someone@example.test', 'correct horse battery');
    expect(created.held).toBe(true);
    await client.signIn('someone@example.test', 'correct horse battery');
    expect(calls.map((call) => call.url.split('?')[0])).toEqual([
      'https://identitytoolkit.googleapis.com/v1/accounts:signUp',
      'https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword',
    ]);
    expect(calls[0]!.body).toMatchObject({ returnSecureToken: true });
  });

  it('talks only to the Identity Toolkit host, without cookies, referrer or caching', async () => {
    const { client, calls } = fakeFirebase((method) => (method === 'sendOobCode' || method === 'update' || method === 'resetPassword' ? ok({}) : ok({ idToken: 'i', refreshToken: 'r' })));
    const credential = await client.signIn('a@example.test', 'pw-pw-pw-pw');
    await client.sendVerificationEmail(credential);
    await client.confirmEmail('code');
    await client.sendPasswordReset('a@example.test');
    await client.confirmPasswordReset('code', 'new-pw-new-pw');
    for (const call of calls) {
      expect(new URL(call.url).origin).toBe('https://identitytoolkit.googleapis.com');
      expect(call.init).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' });
    }
    expect(calls.map((call) => call.body.requestType).filter(Boolean)).toEqual(['VERIFY_EMAIL', 'PASSWORD_RESET']);
  });

  it('maps provider errors to stable codes without leaking provider text', async () => {
    const cases: Array<[string, number, string]> = [
      ['EMAIL_EXISTS', 400, 'email_in_use'], ['WEAK_PASSWORD : Password should be at least 6 characters', 400, 'weak_password'],
      ['INVALID_LOGIN_CREDENTIALS', 400, 'invalid_credentials'], ['EMAIL_NOT_FOUND', 400, 'invalid_credentials'],
      ['TOO_MANY_ATTEMPTS_TRY_LATER', 400, 'rate_limited'], ['USER_DISABLED', 400, 'account_disabled'],
      ['INVALID_OOB_CODE', 400, 'invalid_code'], ['EXPIRED_OOB_CODE', 400, 'expired_code'], ['SOMETHING_NEW', 500, 'unavailable'],
    ];
    for (const [message, status, code] of cases) {
      const { client } = fakeFirebase(() => fail(message, status));
      const error = await client.signIn('a@example.test', 'x').catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(FirebaseClientError);
      expect((error as FirebaseClientError).code).toBe(code);
      expect((error as Error).message).toBe(code);
    }
    const down = createFirebaseRestClient({ apiKey: API_KEY, fetcher: (() => { throw new Error('offline'); }) as typeof fetch });
    await expect(down.signIn('a@example.test', 'x')).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('answers a password-reset request for an unknown address like any other, but not an outage', async () => {
    await expect(fakeFirebase(() => fail('EMAIL_NOT_FOUND')).client.sendPasswordReset('nobody@example.test')).resolves.toBeUndefined();
    await expect(fakeFirebase(() => fail('X', 503)).client.sendPasswordReset('a@example.test')).rejects.toMatchObject({ code: 'unavailable' });
  });
});

describe('exchange with the BFF forgets the provider credential', () => {
  function bff(finalReply: Response | Error) {
    const seen: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      seen.push({ url, body: JSON.parse(String(init?.body ?? '{}')) });
      if (url === '/api/auth/challenge') return new Response(JSON.stringify({ data: { challenge: 'c'.repeat(43) } }));
      if (finalReply instanceof Error) throw finalReply;
      return finalReply;
    }) as typeof fetch;
    return { seen, fetcher };
  }

  it('sends the tokens to the same-origin BFF once, then holds nothing', async () => {
    const credential = new HeldCredential('id-token', 'refresh-token');
    const { seen, fetcher } = bff(new Response(JSON.stringify({ data: { authenticated: true } })));
    expect(await exchangeForSession(credential, 'login', fetcher)).toEqual({ data: { authenticated: true } });
    expect(seen.map((call) => call.url)).toEqual(['/api/auth/challenge', '/api/auth/login']);
    expect(seen[1]!.body).toEqual({ challenge: 'c'.repeat(43), credential: 'id-token', refreshSecret: 'refresh-token' });
    expect(credential.held).toBe(false);
    expect(() => credential.take()).toThrow();
    expect(() => credential.peekIdToken()).toThrow();
  });

  it('forgets the credential when the BFF refuses, when the network fails, and when the challenge fails', async () => {
    const refused = new HeldCredential('id', 'refresh');
    await exchangeForSession(refused, 'register', bff(new Response(JSON.stringify({ error: { code: 'credential_rejected' } }), { status: 401 })).fetcher);
    expect(refused.held).toBe(false);

    const offline = new HeldCredential('id', 'refresh');
    expect(await exchangeForSession(offline, 'login', bff(new Error('offline')).fetcher)).toEqual({ error: { code: 'unavailable' } });
    expect(offline.held).toBe(false);

    const noChallenge = new HeldCredential('id', 'refresh');
    const failing = (async () => new Response('{}', { status: 500 })) as unknown as typeof fetch;
    expect(await exchangeForSession(noChallenge, 'login', failing)).toEqual({ error: { code: 'unavailable' } });
    expect(noChallenge.held).toBe(false);
  });

  it('cannot be exchanged twice', async () => {
    const credential = new HeldCredential('id', 'refresh');
    await exchangeForSession(credential, 'login', bff(new Response('{}')).fetcher);
    const second = await exchangeForSession(credential, 'login', bff(new Response('{}')).fetcher);
    expect(second).toEqual({ error: { code: 'unavailable' } });
  });
});

describe('no browser persistence of authentication state', () => {
  it('never reads or writes localStorage, sessionStorage, IndexedDB or document.cookie during a full flow', async () => {
    const trap = (name: string) => new Proxy({}, { get() { throw new Error(`${name} was touched`); }, set() { throw new Error(`${name} was touched`); } });
    vi.stubGlobal('localStorage', trap('localStorage'));
    vi.stubGlobal('sessionStorage', trap('sessionStorage'));
    vi.stubGlobal('indexedDB', trap('indexedDB'));
    const { client } = fakeFirebase((method) => (method === 'signUp' || method === 'signInWithPassword' ? ok({ idToken: 'i', refreshToken: 'r' }) : ok({})));
    const credential = await client.signUp('a@example.test', 'pw-pw-pw-pw');
    await client.sendVerificationEmail(credential);
    const bffFetch = (async (url: string) => (url === '/api/auth/challenge' ? new Response(JSON.stringify({ data: { challenge: 'c'.repeat(43) } })) : new Response('{}'))) as unknown as typeof fetch;
    await exchangeForSession(credential, 'register', bffFetch);
    expect(credential.held).toBe(false);
  });

  it('keeps the source free of storage APIs and of the persistent Firebase SDK', () => {
    const root = fileURLToPath(new URL('..', import.meta.url));
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (['node_modules', '.next', 'dist', '.cloudflare', 'tests'].includes(name)) continue;
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(ts|tsx|mjs)$/u.test(name)) files.push(path);
      }
    };
    for (const folder of ['app', 'components', 'lib', 'worker']) walk(join(root, folder));
    expect(files.length).toBeGreaterThan(10);
    const offenders = files.flatMap((file) => {
      // Comments may name the APIs they avoid; only code counts.
      const text = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '').replace(/^\s*\/\/.*$/gmu, '');
      return /localStorage|sessionStorage|indexedDB|IDBFactory|document\.cookie|from 'firebase|require\('firebase/u.test(text) ? [file] : [];
    });
    expect(offenders).toEqual([]);
  });
});
