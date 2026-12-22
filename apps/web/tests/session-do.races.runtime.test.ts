// Races and failures of the session Durable Objects, run in real workerd (Miniflare).
// Nothing is deployed and nothing outside this machine is contacted. Fault injection
// lives in this test file only: it wraps the stubs and is not part of any build.
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { AuthProvider } from '@heisei/auth/provider';

import type { SessionNamespaces } from '../lib/auth/session-core';
import { SessionService, type SessionConfig } from '../lib/auth/session-service';
import { createFakeProvider, memoryAccounts } from '../lib/auth/testing/fake-provider';
import { sessionNamespaces, type NamespaceLike } from '../worker/namespaces';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const config: SessionConfig = { idleMs: 60_000, absoluteMs: 120_000, challengeMs: 60_000, signInMaxAgeSeconds: 300 };

let mf: Miniflare;
let stores: SessionNamespaces;
let fake: Awaited<ReturnType<typeof createFakeProvider>>;

beforeAll(async () => {
  const bundle = await build({
    stdin: {
      contents: `export { SessionDO, UserSessionsDO, OneTimeDO, RateLimitDO } from './session-objects';
        export default { fetch: () => new Response(null, { status: 404 }) };`,
      resolveDir: fileURLToPath(new URL('../worker', import.meta.url)),
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    write: false,
    external: ['cloudflare:workers'],
  });
  const durableObjects = Object.fromEntries(['SessionDO', 'UserSessionsDO', 'OneTimeDO', 'RateLimitDO'].map((name) => [name, { className: name, useSQLite: true }]));
  mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: bundle.outputFiles[0].text, compatibilityDate: '2026-12-20', durableObjects }));
  stores = sessionNamespaces({
    SessionDO: await mf.getDurableObjectNamespace('SessionDO'),
    UserSessionsDO: await mf.getDurableObjectNamespace('UserSessionsDO'),
    OneTimeDO: await mf.getDurableObjectNamespace('OneTimeDO'),
    RateLimitDO: await mf.getDurableObjectNamespace('RateLimitDO'),
  } as unknown as Record<'SessionDO' | 'UserSessionsDO' | 'OneTimeDO' | 'RateLimitDO', NamespaceLike>);
  fake = await createFakeProvider();
}, 60_000);

afterAll(async () => {
  await mf?.dispose();
});

function build_(options: { config?: SessionConfig; provider?: AuthProvider; namespaces?: SessionNamespaces } = {}) {
  const accounts = memoryAccounts();
  const service = new SessionService(options.namespaces ?? stores, options.provider ?? fake.provider, accounts.directory, options.config ?? config, Date.now, accounts.status, 3);
  /** A credential that expires inside the refresh skew, so the first use must refresh. */
  const register = async (subject: string, short = false) => {
    const exp = Math.floor(Date.now() / 1000) + 30;
    const token = await fake.issueToken(subject, short ? { exp } : {});
    return service.signIn('register', { token }, await service.issueChallenge());
  };
  return { service, accounts, register };
}

/** A provider whose refresh waits on a gate and counts its calls. */
function gatedProvider() {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const calls = { refresh: 0 };
  const provider: AuthProvider = {
    ...fake.provider,
    async refresh(secret) {
      calls.refresh += 1;
      await gate;
      return fake.provider.refresh(secret);
    },
  };
  return { provider, calls, release };
}

describe('concurrent refresh in real Durable Objects', () => {
  it('refreshes exactly once when several requests arrive together', async () => {
    const gated = gatedProvider();
    const { service, register } = build_({ provider: gated.provider });
    const id = await register('race-refresh', true);
    const results = Promise.allSettled(Array.from({ length: 5 }, () => service.upstreamToken(id)));
    await sleep(100);
    gated.release();
    const settled = await results;
    expect(gated.calls.refresh).toBe(1);
    expect(settled.some((result) => result.status === 'fulfilled')).toBe(true);
    for (const result of settled) {
      if (result.status === 'rejected') expect(result.reason).toMatchObject({ code: 'busy' });
    }
  });

  it('does not bring the session back when a refresh finishes after a normal logout', async () => {
    const gated = gatedProvider();
    const { service, register } = build_({ provider: gated.provider });
    const id = await register('race-logout', true);
    const refreshing = service.upstreamToken(id).then(() => 'ok', (error: unknown) => (error as { code?: string }).code);
    await sleep(100);
    await service.logout(id);
    gated.release();
    expect(await refreshing).toBe('unauthenticated');
    expect(await service.authenticate(id)).toBeNull();
  });

  it('does not bring the session back when a refresh finishes after logout on every device', async () => {
    const gated = gatedProvider();
    const { service, register } = build_({ provider: gated.provider });
    const id = await register('race-everywhere', true);
    const other = await register('race-everywhere');
    const refreshing = service.upstreamToken(id).then(() => 'ok', (error: unknown) => (error as { code?: string }).code);
    await sleep(100);
    await service.logoutEverywhere(other);
    gated.release();
    expect(await refreshing).toBe('unauthenticated');
    expect(await service.authenticate(id)).toBeNull();
    expect(await service.authenticate(other)).toBeNull();
  });

  it('keeps the authentication time and the absolute deadline across a refresh', async () => {
    const { service, register } = build_();
    const id = await register('refresh-fixed', true);
    const before = await service.authenticate(id, { touch: false });
    await service.upstreamToken(id);
    const after = await service.authenticate(id, { touch: false });
    expect(after?.authTime).toBe(before?.authTime);
    expect(after?.absoluteExpiresAt).toBe(before?.absoluteExpiresAt);
  });
});

describe('suspension and Durable Object failure in real workerd', () => {
  it('keeps the suspension when the object call fails, never resurrects old sessions, and finishes on retry', async () => {
    let failures = 3;
    const flaky: SessionNamespaces = {
      ...stores,
      user: (accountId) => {
        const real = stores.user(accountId);
        return {
          current: () => real.current(),
          register: (key, generation, expiresAt) => real.register(key, generation, expiresAt),
          unregister: (key) => real.unregister(key),
          revokeAll: () => real.revokeAll(),
          setDisabled: async (disabled) => {
            if (failures > 0) {
              failures -= 1;
              throw new Error('Durable Object unavailable');
            }
            return real.setDisabled(disabled);
          },
        };
      },
    };
    const { service, accounts, register } = build_({ namespaces: flaky });
    const id = await register('do-partial');
    const accountId = (await service.authenticate(id))!.accountId;
    expect(await service.suspend(accountId, 'partial-1')).toBe('pending');
    expect([...accounts.byIdentity.values()].find((account) => account.id === accountId)?.status).toBe('suspended');
    expect(await service.suspend(accountId, 'partial-1')).toBe('complete');
    expect(await service.authenticate(id)).toBeNull();
    expect(await service.reinstate(accountId, 'partial-2')).toBe('complete');
    expect(await service.authenticate(id)).toBeNull();
    // A credential from the second of the revocation is refused, so the new sign-in waits for the next second.
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    const fresh = await service.signIn('login', { token: await fake.issueToken('do-partial') }, await service.issueChallenge());
    expect(await service.authenticate(fresh)).not.toBeNull();
  });

  it('surfaces a failing Durable Object as an error instead of treating the session as valid', async () => {
    const broken: SessionNamespaces = {
      ...stores,
      session: () => ({
        create: async () => { throw new Error('storage failure'); },
        read: async () => { throw new Error('storage failure'); },
        touch: async () => { throw new Error('storage failure'); },
        destroy: async () => { throw new Error('storage failure'); },
        beginRefresh: async () => { throw new Error('storage failure'); },
        completeRefresh: async () => { throw new Error('storage failure'); },
        abortRefresh: async () => { throw new Error('storage failure'); },
        alarm: async () => { throw new Error('storage failure'); },
      }),
    };
    const { service } = build_({ namespaces: broken });
    await expect(service.authenticate('A'.repeat(43))).rejects.toThrow('storage failure');
    await expect(service.signIn('register', { token: await fake.issueToken('do-broken') }, await service.issueChallenge())).rejects.toThrow();
  });
});

describe('authenticate() when the session ends mid-request, in real workerd', () => {
  const brief: SessionConfig = { idleMs: 400, absoluteMs: 4_000, challengeMs: 600, signInMaxAgeSeconds: 300 };

  /** Runs a hook once, right after the first read() or touch() of a session returns. */
  function interposed(hooks: { afterRead?: () => Promise<void>; afterTouch?: () => Promise<void>; failTouch?: boolean }): SessionNamespaces {
    let readHook = hooks.afterRead;
    let touchHook = hooks.afterTouch;
    return {
      ...stores,
      session: (key) => {
        const real = stores.session(key);
        return {
          create: (input) => real.create(input),
          read: async () => {
            const view = await real.read();
            const hook = readHook;
            readHook = undefined;
            await hook?.();
            return view;
          },
          touch: async () => {
            if (hooks.failTouch) throw new Error('storage failure');
            const view = await real.touch();
            const hook = touchHook;
            touchHook = undefined;
            await hook?.();
            return view;
          },
          destroy: () => real.destroy(),
          beginRefresh: () => real.beginRefresh(),
          completeRefresh: (ticket, tokens) => real.completeRefresh(ticket, tokens),
          abortRefresh: (ticket) => real.abortRefresh(ticket),
          alarm: () => real.alarm(),
        };
      },
    };
  }

  it('does not report success when the session is logged out between the read and the touch', async () => {
    let id = '';
    const { service, register } = build_({ namespaces: interposed({ afterRead: async () => { await service.logout(id); } }) });
    id = await register('mid-logout');
    expect(await service.authenticate(id)).toBeNull();
    expect(await service.authenticate(id)).toBeNull();
  });

  it('does not report success when the session expires between the read and the touch', async () => {
    const { service, register } = build_({ config: brief, namespaces: interposed({ afterRead: async () => { await sleep(600); } }) });
    const id = await register('mid-expiry');
    expect(await service.authenticate(id)).toBeNull();
  });

  it('does not report success when logout on every device lands between the read and the touch', async () => {
    let id = '';
    const { service, register } = build_({ namespaces: interposed({ afterRead: async () => { await service.logoutEverywhere(id); } }) });
    id = await register('mid-everywhere');
    expect(await service.authenticate(id)).toBeNull();
  });

  it('does not report success when the account is suspended between the read and the touch', async () => {
    let accountId = '';
    const { service, register } = build_({ namespaces: interposed({ afterRead: async () => { await service.suspend(accountId, 'mid-suspend-1'); } }) });
    const id = await register('mid-suspend');
    accountId = (await build_().service.authenticate(id))!.accountId;
    expect(await service.authenticate(id)).toBeNull();
  });

  it('does not report success when the account is suspended right after the touch', async () => {
    let accountId = '';
    const { service, register } = build_({ namespaces: interposed({ afterTouch: async () => { await service.suspend(accountId, 'late-suspend-1'); } }) });
    const id = await register('late-suspend');
    accountId = (await build_().service.authenticate(id))!.accountId;
    expect(await service.authenticate(id)).toBeNull();
    expect(await service.authenticate(id)).toBeNull();
  });

  it('fails the request, and never authenticates, when the touch call itself fails', async () => {
    const { service, register } = build_({ namespaces: interposed({ failTouch: true }) });
    const id = await register('touch-failure');
    await expect(service.authenticate(id)).rejects.toThrow('storage failure');
    // Polling and refresh never touch, so they keep working while the touch path is broken.
    expect(await service.authenticate(id, { touch: false })).not.toBeNull();
  });
});

describe('time boundaries in real workerd (scaled)', () => {
  const scaled: SessionConfig = { idleMs: 1_500, absoluteMs: 4_000, challengeMs: 600, signInMaxAgeSeconds: 300 };

  it('ends an idle session, also when the alarm and a request meet at the deadline', async () => {
    const { service, register } = build_({ config: scaled });
    const id = await register('scaled-idle');
    expect(await service.authenticate(id, { touch: false })).not.toBeNull();
    await sleep(1_500);
    const seen = await Promise.all(Array.from({ length: 8 }, () => service.authenticate(id, { touch: false })));
    expect(seen.every((view) => view === null)).toBe(true);
    await sleep(300);
    expect(await service.authenticate(id)).toBeNull();
  });

  it('does not extend the idle deadline for polling, only for operations, and never the absolute one', async () => {
    const { service, register } = build_({ config: scaled });
    const polled = await register('scaled-poll');
    const used = await register('scaled-used');
    const started = Date.now();
    for (let step = 0; step < 4; step += 1) {
      await sleep(600);
      await service.authenticate(used);
      await service.authenticate(polled, { touch: false });
    }
    expect(await service.authenticate(polled, { touch: false })).toBeNull();
    expect(await service.authenticate(used, { touch: false })).not.toBeNull();
    while (Date.now() - started < 4_200) await sleep(200);
    expect(await service.authenticate(used)).toBeNull();
  }, 15_000);

  it('rejects an expired challenge', async () => {
    const { service } = build_({ config: scaled });
    const challenge = await service.issueChallenge();
    await sleep(700);
    await expect(service.signIn('register', { token: await fake.issueToken('scaled-challenge') }, challenge)).rejects.toMatchObject({ code: 'challenge_invalid' });
  });

  it('rejects the same provider result with a new challenge, and a challenge reused', async () => {
    const { service } = build_();
    const token = await fake.issueToken('replay-new-challenge');
    await service.signIn('register', { token }, await service.issueChallenge());
    await expect(service.signIn('login', { token }, await service.issueChallenge())).rejects.toMatchObject({ code: 'credential_replayed' });
    const challenge = await service.issueChallenge();
    await service.signIn('login', { token: await fake.issueToken('replay-new-challenge') }, challenge);
    await expect(service.signIn('login', { token: await fake.issueToken('replay-new-challenge') }, challenge)).rejects.toMatchObject({ code: 'challenge_invalid' });
  });
});

describe('rate limit counters in real workerd', () => {
  it('counts concurrent requests exactly, across separate callers of the same object', async () => {
    const { service } = build_();
    const caller = `ip:203.0.113.${Math.floor(Math.random() * 200)}`;
    const results = await Promise.allSettled(Array.from({ length: 12 }, () => service.rateLimit('register', caller)));
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(5);
    for (const result of results) if (result.status === 'rejected') expect(result.reason).toMatchObject({ code: 'rate_limited' });
  });
});
