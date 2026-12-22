import { describe, expect, it } from 'vitest';

import { AuthProviderError, FIREBASE_JWKS_URL, FIREBASE_TOKEN_URL, createFirebaseAuthProvider, firebaseIssuer, type FirebaseAdminPort } from '../packages/auth/src/index.js';

// Tokens are signed with keys generated here and served by a fake fetch. Nothing reaches Firebase.
const PROJECT = 'heisei-test-project';
const API_KEY = 'AIzaFakeKeyForTestsOnly000000000';
const NOW = 1_800_000_000_000;

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/u, '');
const json = (value: unknown) => b64(new TextEncoder().encode(JSON.stringify(value)));

async function keyPair(kid: string) {
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  return { kid, pair, jwk: { ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid, alg: 'RS256', use: 'sig' } };
}
type Key = Awaited<ReturnType<typeof keyPair>>;

async function sign(key: Key, claims: Record<string, unknown>, header: Record<string, unknown> = {}) {
  const input = `${json({ alg: 'RS256', kid: key.kid, typ: 'JWT', ...header })}.${json(claims)}`;
  const signature = await crypto.subtle.sign({ name: 'RSASSA-PKCS1-v1_5' }, key.pair.privateKey, new TextEncoder().encode(input));
  return `${input}.${b64(new Uint8Array(signature))}`;
}

function claims(overrides: Record<string, unknown> = {}) {
  const seconds = NOW / 1000;
  return {
    iss: firebaseIssuer(PROJECT), aud: PROJECT, sub: 'firebase-uid-1',
    iat: seconds - 30, auth_time: seconds - 30, exp: seconds + 3600,
    email: 'someone@example.test', email_verified: true,
    firebase: { sign_in_provider: 'password', identities: { email: ['someone@example.test'] } },
    ...overrides,
  };
}

async function setup(options: { keys?: Key[]; admin?: FirebaseAdminPort; refresh?: (body: URLSearchParams) => Response | Promise<Response> } = {}) {
  const key = await keyPair('kid-1');
  const state = { keys: options.keys ?? [key], jwksCalls: 0, jwksFails: false, urls: [] as string[], refreshCalls: 0 };
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    state.urls.push(url.split('?')[0]!);
    if (url === FIREBASE_JWKS_URL) {
      state.jwksCalls += 1;
      if (state.jwksFails) throw new Error('network down');
      return new Response(JSON.stringify({ keys: state.keys.map((entry) => entry.jwk) }));
    }
    if (url.startsWith(`${FIREBASE_TOKEN_URL}?key=`)) {
      state.refreshCalls += 1;
      return options.refresh ? options.refresh(new URLSearchParams(String(init?.body))) : new Response('{}', { status: 500 });
    }
    throw new Error(`unexpected URL ${url}`);
  }) as typeof fetch;
  const clock = { now: NOW };
  const provider = createFirebaseAuthProvider({ projectId: PROJECT, webApiKey: API_KEY, fetcher, now: () => clock.now, ...(options.admin ? { admin: options.admin } : {}) });
  return { key, state, provider, clock };
}

const rejects = async (promise: Promise<unknown>, failure: 'rejected' | 'unavailable') => {
  const error = await promise.then(() => null, (caught: unknown) => caught);
  expect(error).toBeInstanceOf(AuthProviderError);
  expect((error as AuthProviderError).failure).toBe(failure);
};

describe('Firebase adapter: ID token verification', () => {
  it('accepts a correctly signed Firebase ID token and reports the verified identity', async () => {
    const { key, provider } = await setup();
    const session = await provider.verifySignIn({ token: await sign(key, claims()), refreshSecret: 'r1' });
    expect(session.identity).toEqual({ issuer: firebaseIssuer(PROJECT), subject: 'firebase-uid-1', authTime: NOW / 1000 - 30, emailVerified: true, phoneVerified: false, issuedAt: NOW / 1000 - 30 });
    expect(session.tokens).toMatchObject({ purpose: 'identity', refreshSecret: 'r1' });
    expect(provider.revocationScope).toBe('user');
  });

  it('only ever contacts the fixed Google key endpoint', async () => {
    const { key, state, provider } = await setup();
    await provider.verifySignIn({ token: await sign(key, claims()) });
    expect(new Set(state.urls)).toEqual(new Set([FIREBASE_JWKS_URL]));
  });

  it('reports an unverified email as unverified', async () => {
    const { key, provider } = await setup();
    const session = await provider.verifySignIn({ token: await sign(key, claims({ email_verified: false })) });
    expect(session.identity.emailVerified).toBe(false);
    const missing = await provider.verifySignIn({ token: await sign(key, claims({ email_verified: undefined })) });
    expect(missing.identity.emailVerified).toBe(false);
  });

  it('treats a phone as verified only when the token carries a phone number', async () => {
    const { key, provider } = await setup();
    expect((await provider.verifySignIn({ token: await sign(key, claims()) })).identity.phoneVerified).toBe(false);
    expect((await provider.verifySignIn({ token: await sign(key, claims({ phone_number: '' })) })).identity.phoneVerified).toBe(false);
    expect((await provider.verifySignIn({ token: await sign(key, claims({ phone_number: '+819000000000' })) })).identity.phoneVerified).toBe(true);
  });

  it('rejects a token signed by a key Firebase did not publish', async () => {
    const { provider } = await setup();
    const forger = await keyPair('kid-1');
    await rejects(provider.verifySignIn({ token: await sign(forger, claims()) }), 'rejected');
  });

  it('rejects an unknown kid, and does not hammer the key endpoint for repeated unknown kids', async () => {
    const { key, state, provider } = await setup();
    const unknown = { ...key, kid: 'not-published' };
    await rejects(provider.verifySignIn({ token: await sign(unknown, claims()) }), 'rejected');
    const calls = state.jwksCalls;
    await rejects(provider.verifySignIn({ token: await sign({ ...key, kid: 'also-unknown' }, claims()) }), 'rejected');
    expect(state.jwksCalls).toBe(calls);
  });

  it('picks up a rotated key after the throttle window, and keeps the old ones that are still published', async () => {
    const { key, state, provider, clock } = await setup();
    await provider.verifySignIn({ token: await sign(key, claims()) });
    const next = await keyPair('kid-2');
    await rejects(provider.verifySignIn({ token: await sign(next, claims()) }), 'rejected'); // not published yet
    state.keys = [key, next];
    clock.now += 2000;
    await expect(provider.verifySignIn({ token: await sign(next, claims({ iat: clock.now / 1000 - 5 })) })).resolves.toBeTruthy();
    await expect(provider.verifySignIn({ token: await sign(key, claims({ iat: clock.now / 1000 - 5 })) })).resolves.toBeTruthy();
  });

  it('rejects a key that Firebase has withdrawn once the cache is refreshed', async () => {
    const { key, state, provider, clock } = await setup();
    await provider.verifySignIn({ token: await sign(key, claims()) });
    state.keys = [await keyPair('kid-2')];
    clock.now += 301_000; // past the cache lifetime
    await rejects(provider.verifySignIn({ token: await sign(key, claims({ iat: clock.now / 1000 - 5, exp: clock.now / 1000 + 600 })) }), 'rejected');
  });

  it('fails closed, as "unavailable", when keys cannot be fetched, even for a key it cached earlier', async () => {
    const { key, state, provider, clock } = await setup();
    const token = await sign(key, claims());
    await provider.verifySignIn({ token });
    state.jwksFails = true;
    clock.now += 301_000;
    await rejects(provider.verifySignIn({ token: await sign(key, claims({ iat: clock.now / 1000 - 5, exp: clock.now / 1000 + 600 })) }), 'unavailable');
    const cold = await setup();
    cold.state.jwksFails = true;
    await rejects(cold.provider.verifySignIn({ token: await sign(cold.key, claims()) }), 'unavailable');
  });

  it('rejects a different issuer or audience, including another Firebase project', async () => {
    const { key, provider } = await setup();
    await rejects(provider.verifySignIn({ token: await sign(key, claims({ iss: firebaseIssuer('other-project-123') })) }), 'rejected');
    await rejects(provider.verifySignIn({ token: await sign(key, claims({ aud: 'other-project-123' })) }), 'rejected');
    await rejects(provider.verifySignIn({ token: await sign(key, claims({ iss: 'https://accounts.google.com' })) }), 'rejected');
  });

  it('rejects expired tokens, tokens not yet valid, and missing or implausible times', async () => {
    const { key, provider } = await setup();
    const seconds = NOW / 1000;
    await rejects(provider.verifySignIn({ token: await sign(key, claims({ exp: seconds - 1 })) }), 'rejected');
    await rejects(provider.verifySignIn({ token: await sign(key, claims({ iat: seconds + 3600 })) }), 'rejected');
    await rejects(provider.verifySignIn({ token: await sign(key, claims({ auth_time: undefined })) }), 'rejected');
    await rejects(provider.verifySignIn({ token: await sign(key, claims({ auth_time: seconds + 3600 })) }), 'rejected');
    await rejects(provider.verifySignIn({ token: await sign(key, claims({ auth_time: 0 })) }), 'rejected');
    await rejects(provider.verifySignIn({ token: await sign(key, claims({ auth_time: 'yesterday' })) }), 'rejected');
    await rejects(provider.verifySignIn({ token: await sign(key, claims({ auth_time: seconds, iat: seconds - 3600 })) }), 'rejected');
  });

  it('rejects missing, empty or oversized subjects', async () => {
    const { key, provider } = await setup();
    await rejects(provider.verifySignIn({ token: await sign(key, claims({ sub: undefined })) }), 'rejected');
    await rejects(provider.verifySignIn({ token: await sign(key, claims({ sub: '' })) }), 'rejected');
    await rejects(provider.verifySignIn({ token: await sign(key, claims({ sub: 'x'.repeat(129) })) }), 'rejected');
    await rejects(provider.verifySignIn({ token: await sign(key, claims({ sub: ' padded ' })) }), 'rejected');
  });

  it('rejects anonymous and other unapproved sign-in methods, and a token with no method', async () => {
    const { key, provider } = await setup();
    await rejects(provider.verifySignIn({ token: await sign(key, claims({ firebase: { sign_in_provider: 'anonymous' } })) }), 'rejected');
    await rejects(provider.verifySignIn({ token: await sign(key, claims({ firebase: { sign_in_provider: 'custom' } })) }), 'rejected');
    await rejects(provider.verifySignIn({ token: await sign(key, claims({ firebase: undefined })) }), 'rejected');
  });

  it('rejects the wrong algorithm, "none", garbage and oversized input', async () => {
    const { key, provider } = await setup();
    await rejects(provider.verifySignIn({ token: await sign(key, claims(), { alg: 'HS256' }) }), 'rejected');
    await rejects(provider.verifySignIn({ token: `${json({ alg: 'none', kid: 'kid-1' })}.${json(claims())}.` }), 'rejected');
    await rejects(provider.verifySignIn({ token: 'not-a-token' }), 'rejected');
    await rejects(provider.verifySignIn({ token: `${'a'.repeat(17_000)}.b.c` }), 'rejected');
  });

  it('refuses to be built so that it accepts anonymous users or a malformed project', () => {
    expect(() => createFirebaseAuthProvider({ projectId: PROJECT, allowedSignInProviders: ['password', 'anonymous'] })).toThrow();
    expect(() => createFirebaseAuthProvider({ projectId: PROJECT, allowedSignInProviders: [] })).toThrow();
    expect(() => createFirebaseAuthProvider({ projectId: 'https://evil.test/' })).toThrow();
    expect(() => createFirebaseAuthProvider({ projectId: PROJECT, webApiKey: 'short' })).toThrow();
  });
});

describe('Firebase adapter: refresh, account state and user-wide revocation', () => {
  const refreshReply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  it('exchanges a refresh token for a verified ID token and keeps the (possibly new) refresh token', async () => {
    const key = await keyPair('kid-1');
    let seen: URLSearchParams | undefined;
    const { provider } = await setup({
      keys: [key],
      refresh: async (body) => {
        seen = body;
        return refreshReply({ id_token: await sign(key, claims()), refresh_token: 'rotated', user_id: 'firebase-uid-1', expires_in: '3600' });
      },
    });
    const tokens = await provider.refresh('old-refresh');
    expect(seen?.get('grant_type')).toBe('refresh_token');
    expect(seen?.get('refresh_token')).toBe('old-refresh');
    expect(tokens).toMatchObject({ purpose: 'identity', refreshSecret: 'rotated', upstreamExpiresAt: NOW / 1000 + 3600 });
  });

  it('rejects a refreshed token that belongs to another user or has a bad signature', async () => {
    const key = await keyPair('kid-1');
    const forger = await keyPair('kid-1');
    const mismatch = await setup({ keys: [key], refresh: async () => refreshReply({ id_token: await sign(key, claims()), refresh_token: 'r', user_id: 'someone-else' }) });
    await rejects(mismatch.provider.refresh('r'), 'rejected');
    const forged = await setup({ keys: [key], refresh: async () => refreshReply({ id_token: await sign(forger, claims()), refresh_token: 'r', user_id: 'firebase-uid-1' }) });
    await rejects(forged.provider.refresh('r'), 'rejected');
  });

  it('separates a finished credential from a provider outage', async () => {
    for (const message of ['TOKEN_EXPIRED', 'USER_DISABLED', 'USER_NOT_FOUND', 'INVALID_REFRESH_TOKEN']) {
      const { provider } = await setup({ refresh: () => refreshReply({ error: { message } }, 400) });
      await rejects(provider.refresh('r'), 'rejected');
    }
    for (const reply of [() => refreshReply({}, 500), () => refreshReply({ error: { message: 'QUOTA_EXCEEDED' } }, 429), () => refreshReply({ error: { message: 'SOMETHING_NEW' } }, 400), () => new Response('<html>', { status: 200 })]) {
      const { provider } = await setup({ refresh: reply });
      await rejects(provider.refresh('r'), 'unavailable');
    }
    const down = await setup({ refresh: () => { throw new Error('network down'); } });
    await rejects(down.provider.refresh('r'), 'unavailable');
  });

  it('does not call Firebase for an empty refresh token or without a web API key', async () => {
    const { provider, state } = await setup({ refresh: () => refreshReply({}) });
    await rejects(provider.refresh(''), 'rejected');
    expect(state.refreshCalls).toBe(0);
    const noKey = createFirebaseAuthProvider({ projectId: PROJECT, fetcher: (() => { throw new Error('must not be called'); }) as typeof fetch });
    await rejects(noKey.refresh('r'), 'unavailable');
  });

  it('asks the administrator port about the account, and fails closed when it is unreachable', async () => {
    const users = new Map<string, { disabled: boolean }>([['active', { disabled: false }], ['off', { disabled: true }]]);
    let down = false;
    const admin: FirebaseAdminPort = {
      async lookup(uid) { if (down) throw new Error('down'); return users.get(uid) ?? null; },
      async revokeRefreshTokens() { if (down) throw new Error('down'); },
    };
    const { provider } = await setup({ admin });
    expect(await provider.accountState('active')).toBe('active');
    expect(await provider.accountState('off')).toBe('disabled');
    expect(await provider.accountState('gone')).toBe('deleted');
    down = true;
    await rejects(provider.accountState('active'), 'unavailable');
    await rejects(provider.revokeUser!('active'), 'unavailable');
  });

  it('revokes all of a user\'s refresh tokens through the port, and refuses without one', async () => {
    const revoked: string[] = [];
    const { provider } = await setup({ admin: { lookup: async () => ({ disabled: false }), revokeRefreshTokens: async (uid) => { revoked.push(uid); } } });
    await provider.revokeUser!('firebase-uid-1');
    await provider.revokeUser!('firebase-uid-1');
    expect(revoked).toEqual(['firebase-uid-1', 'firebase-uid-1']);
    const { provider: bare } = await setup();
    await rejects(bare.revokeUser!('firebase-uid-1'), 'unavailable');
    await rejects(provider.revokeSession('r'), 'rejected');
  });
});
