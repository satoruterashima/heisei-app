import { describe, expect, it, vi } from 'vitest';

import { AuthProviderError } from '@heisei/auth/provider';

import { sessionConfig } from '../lib/auth/config';
import { SessionService, digest, type AccountDirectory } from '../lib/auth/session-service';
import { FAKE_ISSUER, createFakeProvider, memoryAccounts } from '../lib/auth/testing/fake-provider';
import { memoryStores } from '../lib/auth/testing/memory-stores';
import type { RevocationScope } from '@heisei/auth/provider';
import type { SessionNamespaces } from '../lib/auth/session-core';

const config = { idleMs: 10 * 60_000, absoluteMs: 30 * 60_000, challengeMs: 5 * 60_000, signInMaxAgeSeconds: 300 };

async function setup(options: { revocationScope?: RevocationScope; accounts?: AccountDirectory } = {}) {
  let time = Date.parse('2026-12-22T00:00:00Z');
  const now = () => time;
  const fake = await createFakeProvider({ now, revocationScope: options.revocationScope });
  const memory = memoryStores(now);
  const accounts = memoryAccounts();
  const build = (stores: SessionNamespaces = memory.namespaces) =>
    new SessionService(stores, fake.provider, options.accounts ?? accounts.directory, config, now, accounts.status);
  const service = build();
  const signIn = async (mode: 'login' | 'register', subject: string, previous?: string) =>
    service.signIn(mode, { token: await fake.issueToken(subject) }, await service.issueChallenge(), previous);
  return { service, build, signIn, fake, memory, accounts, advance: (ms: number) => { time += ms; } };
}

describe('sign-in', () => {
  it('registers, then logs the same identity into the same account with a new session id', async () => {
    const { service, signIn, accounts } = await setup();
    const first = await signIn('register', 'alice');
    const second = await signIn('login', 'alice', first);
    expect(second).not.toBe(first);
    expect(await service.authenticate(first)).toBeNull();
    expect(await service.authenticate(second)).toMatchObject({ emailVerified: false, phoneVerified: false });
    expect(accounts.byIdentity.size).toBe(1);
  });

  it('keeps verification states separate and as the provider reported them', async () => {
    const { service, fake } = await setup();
    const token = await fake.issueToken('verified', { email_verified: true });
    const id = await service.signIn('register', { token }, await service.issueChallenge());
    expect(await service.authenticate(id)).toMatchObject({ emailVerified: true, phoneVerified: false });
  });

  it('does not create an account on login', async () => {
    const { signIn, accounts } = await setup();
    await expect(signIn('login', 'nobody')).rejects.toMatchObject({ code: 'not_registered' });
    expect(accounts.byIdentity.size).toBe(0);
  });

  it.each([
    ['another issuer', { iss: 'https://evil.test' }],
    ['another audience', { aud: 'someone-else' }],
    ['the wrong token use', { token_use: 'access' }],
    ['an expired token', { exp: 1 }],
    ['a missing subject', { sub: '' }],
    ['no authentication time', { auth_time: undefined }],
  ])('rejects a credential with %s', async (_label, claims) => {
    const { service, fake } = await setup();
    const token = await fake.issueToken('mallory', claims);
    await expect(service.signIn('register', { token }, await service.issueChallenge())).rejects.toMatchObject({ code: 'credential_rejected' });
  });

  it('rejects a changed signature and an unsigned token', async () => {
    const { service, fake } = await setup();
    const [header, payload, signature] = (await fake.issueToken('mallory')).split('.');
    const unsigned = `${btoa(JSON.stringify({ alg: 'none', kid: 'fake-key-1' })).replace(/=+$/u, '')}.${payload}.`;
    for (const token of [`${header}.${payload}.${signature.startsWith('A') ? 'B' : 'A'}${signature.slice(1)}`, unsigned]) {
      await expect(service.signIn('register', { token }, await service.issueChallenge())).rejects.toMatchObject({ code: 'credential_rejected' });
    }
  });

  it('requires a challenge that was issued, unused and unexpired', async () => {
    const { service, fake, advance } = await setup();
    const token = await fake.issueToken('carol');
    await expect(service.signIn('register', { token }, 'x'.repeat(43))).rejects.toMatchObject({ code: 'challenge_invalid' });
    const stale = await service.issueChallenge();
    advance(config.challengeMs + 1);
    await expect(service.signIn('register', { token }, stale)).rejects.toMatchObject({ code: 'challenge_invalid' });
  });

  it('accepts a credential only once and only while the authentication is recent', async () => {
    const { service, fake, advance } = await setup();
    const token = await fake.issueToken('dave');
    await service.signIn('register', { token }, await service.issueChallenge());
    await expect(service.signIn('login', { token }, await service.issueChallenge())).rejects.toMatchObject({ code: 'credential_replayed' });
    const old = await fake.issueToken('dave');
    advance((config.signInMaxAgeSeconds + 1) * 1000);
    await expect(service.signIn('login', { token: old }, await service.issueChallenge())).rejects.toMatchObject({ code: 'reauthentication_required' });
  });

  it('refuses disabled identities and accounts that are not active', async () => {
    const { signIn, fake, accounts } = await setup();
    fake.states.set('erin', 'disabled');
    await expect(signIn('register', 'erin')).rejects.toMatchObject({ code: 'account_not_active' });
    await signIn('register', 'frank');
    accounts.byIdentity.get(JSON.stringify([FAKE_ISSUER, 'frank']))!.status = 'banned';
    await expect(signIn('login', 'frank')).rejects.toMatchObject({ code: 'account_not_active' });
  });

  it('reports an unavailable provider without creating anything', async () => {
    const stores = memoryStores();
    const service = new SessionService(stores.namespaces, null, null, config);
    expect(service.available).toBe(false);
    await expect(service.signIn('login', { token: 'x' }, 'x'.repeat(43))).rejects.toMatchObject({ code: 'provider_unavailable' });
  });
});

describe('expiry and revocation', () => {
  it('expires an idle session and caps an active one', async () => {
    const { service, signIn, advance } = await setup();
    const idle = await signIn('register', 'idle');
    advance(config.idleMs);
    expect(await service.authenticate(idle)).toBeNull();

    const active = await signIn('login', 'idle');
    for (let elapsed = 0; elapsed + 9 * 60_000 < config.absoluteMs; elapsed += 9 * 60_000) {
      advance(9 * 60_000);
      expect(await service.authenticate(active)).not.toBeNull();
    }
    advance(9 * 60_000);
    expect(await service.authenticate(active)).toBeNull();
  });

  it('logs out one device without revoking the whole provider user', async () => {
    const { service, signIn, fake } = await setup({ revocationScope: 'user' });
    const phone = await signIn('register', 'gina');
    const laptop = await signIn('login', 'gina');
    await service.logout(phone);
    expect(fake.revoked).toHaveLength(0);
    expect(await service.authenticate(laptop)).not.toBeNull();
  });

  it('logs out everywhere and refuses an older credential afterwards', async () => {
    const { service, signIn, fake, advance } = await setup();
    const older = await fake.issueToken('hana');
    const phone = await signIn('register', 'hana');
    advance(2_000);
    await service.logoutEverywhere(phone);
    expect(await service.authenticate(phone)).toBeNull();
    await expect(service.signIn('login', { token: older }, await service.issueChallenge())).rejects.toMatchObject({ code: 'reauthentication_required' });
  });

  it('keeps a session dead when revocation lands between sign-in steps', async () => {
    const { build, memory, fake, signIn } = await setup();
    await signIn('register', 'ivan');
    let keys: string | undefined;
    const racing: SessionNamespaces = {
      ...memory.namespaces,
      session: (key) => {
        const real = memory.namespaces.session(key);
        return {
          ...wrap(real),
          create: async (input) => {
            keys = key;
            const created = await real.create(input);
            await memory.namespaces.user(input.accountId).revokeAll();
            return created;
          },
        };
      },
    };
    const service = build(racing);
    await expect(service.signIn('login', { token: await fake.issueToken('ivan') }, await service.issueChallenge())).rejects.toMatchObject({ code: 'session_revoked' });
    expect(await memory.namespaces.session(keys!).read()).toBeNull();
  });

  it('does not let a critical write proceed after revocation or with stale authentication', async () => {
    const { service, signIn } = await setup();
    const id = await signIn('register', 'judy');
    const commit = vi.fn();
    await expect(service.withCriticalSession(id, 600, async (auth, assertStillValid) => {
      await service.suspend(auth.accountId, 'test-request');
      await assertStillValid();
      commit();
    })).rejects.toMatchObject({ code: 'session_revoked' });
    expect(commit).not.toHaveBeenCalled();

    const next = await setup();
    const fresh = await next.signIn('register', 'judy');
    next.advance(61_000);
    await expect(next.service.withCriticalSession(fresh, 60, async () => commit())).rejects.toMatchObject({ code: 'reauthentication_required' });
  });
});

describe('upstream refresh', () => {
  const HOUR = 3_600_000;
  // Sessions outlive the one-hour upstream token in these cases.
  async function longLived() {
    const context = await setup();
    let time = Date.parse('2026-12-22T00:00:00Z');
    const now = () => time;
    const fake = await createFakeProvider({ now });
    const memory = memoryStores(now);
    const service = new SessionService(memory.namespaces, fake.provider, context.accounts.directory, { ...config, idleMs: 4 * HOUR, absoluteMs: 8 * HOUR }, now);
    const id = await service.signIn('register', { token: await fake.issueToken('kim') }, await service.issueChallenge());
    return { service, fake, memory, id, advance: (ms: number) => { time += ms; } };
  }

  it('hands the refresh secret to only one of two concurrent requests', async () => {
    const { service, fake, id, advance } = await longLived();
    advance(HOUR);
    const refresh = vi.spyOn(fake.provider, 'refresh');
    const results = await Promise.allSettled([service.upstreamToken(id), service.upstreamToken(id)]);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    await expect(service.upstreamToken(id)).resolves.toMatch(/\./u);
  });

  it('does not restore a session revoked while the provider was answering', async () => {
    const { service, fake, id, advance, memory } = await longLived();
    advance(HOUR);
    const refresh = fake.provider.refresh.bind(fake.provider);
    vi.spyOn(fake.provider, 'refresh').mockImplementation(async (secret) => {
      const tokens = await refresh(secret);
      await service.logoutEverywhere(id);
      return tokens;
    });
    await expect(service.upstreamToken(id)).rejects.toMatchObject({ code: 'unauthenticated' });
    expect(await service.authenticate(id)).toBeNull();
    expect(JSON.stringify([...memory.storages.get(`session:${await digest(id)}`)!.data.values()])).not.toContain('refresh:');
  });

  it('keeps the session on an outage and ends it when the provider rejects', async () => {
    const { service, fake, id, advance } = await longLived();
    advance(HOUR);
    const refresh = vi.spyOn(fake.provider, 'refresh').mockRejectedValueOnce(new AuthProviderError('unavailable'));
    await expect(service.upstreamToken(id)).rejects.toMatchObject({ code: 'provider_unavailable' });
    expect(await service.authenticate(id)).not.toBeNull();
    refresh.mockRejectedValueOnce(new AuthProviderError('rejected'));
    await expect(service.upstreamToken(id)).rejects.toMatchObject({ code: 'unauthenticated' });
    expect(await service.authenticate(id)).toBeNull();
  });
});

describe('storage failures', () => {
  it('never reports a session as valid when an object is unavailable, and retries safely', async () => {
    const { build, memory, signIn, service } = await setup();
    const id = await signIn('register', 'lee');
    let failures = 1;
    const flaky: SessionNamespaces = {
      ...memory.namespaces,
      user: (accountId) => {
        const real = memory.namespaces.user(accountId);
        return {
          ...wrapUser(real),
          current: async () => { if (failures-- > 0) throw new Error('object unavailable'); return real.current(); },
          unregister: async () => { throw new Error('object unavailable'); },
        };
      },
    };
    const other = build(flaky);
    await expect(other.authenticate(id)).rejects.toThrow('object unavailable');
    // Partial logout: the session is already destroyed even though the index update failed.
    await expect(other.logout(id)).rejects.toThrow('object unavailable');
    expect(await service.authenticate(id)).toBeNull();
    await expect(other.logout(id)).resolves.toBeUndefined();
  });
});

describe('configuration', () => {
  it('defaults to the provisional lifetimes and ignores invalid overrides', () => {
    expect(sessionConfig({})).toMatchObject({ idleMs: 7 * 86_400_000, absoluteMs: 30 * 86_400_000 });
    expect(sessionConfig({ HEISEI_SESSION_IDLE_SECONDS: '-1', HEISEI_SESSION_ABSOLUTE_SECONDS: 'forever' })).toEqual(sessionConfig({}));
    expect(sessionConfig({ HEISEI_SESSION_ABSOLUTE_SECONDS: '3600' })).toMatchObject({ idleMs: 3_600_000, absoluteMs: 3_600_000 });
  });
});

/** Object stubs are proxies, so their methods have to be forwarded explicitly. */
function wrap(real: ReturnType<SessionNamespaces['session']>): ReturnType<SessionNamespaces['session']> {
  return {
    create: (input) => real.create(input),
    read: () => real.read(),
    touch: () => real.touch(),
    destroy: () => real.destroy(),
    beginRefresh: () => real.beginRefresh(),
    completeRefresh: (ticket, tokens) => real.completeRefresh(ticket, tokens),
    abortRefresh: (ticket) => real.abortRefresh(ticket),
    alarm: () => real.alarm(),
  };
}

function wrapUser(real: ReturnType<SessionNamespaces['user']>): ReturnType<SessionNamespaces['user']> {
  return {
    current: () => real.current(),
    register: (key, generation, expiresAt) => real.register(key, generation, expiresAt),
    unregister: (key) => real.unregister(key),
    revokeAll: () => real.revokeAll(),
    setDisabled: (disabled) => real.setDisabled(disabled),
  };
}
