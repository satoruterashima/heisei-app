// The session service against real Durable Objects in a local workerd (Miniflare).
// Nothing is deployed and nothing outside this machine is contacted.

import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SessionService, digest } from '../lib/auth/session-service';
import { sessionNamespaces, type NamespaceLike } from '../worker/namespaces';
import { createFakeProvider, memoryAccounts } from '../lib/auth/testing/fake-provider';

const config = { idleMs: 60_000, absoluteMs: 120_000, challengeMs: 60_000, signInMaxAgeSeconds: 300 };

let mf: Miniflare;
let service: SessionService;
let fake: Awaited<ReturnType<typeof createFakeProvider>>;
let accounts: ReturnType<typeof memoryAccounts>;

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
  const durableObjects = Object.fromEntries(
    ['SessionDO', 'UserSessionsDO', 'OneTimeDO', 'RateLimitDO'].map((name) => [name, { className: name, useSQLite: true }]),
  );
  mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: bundle.outputFiles[0].text, compatibilityDate: '2026-12-20', durableObjects }));
  const bindings = {
    SessionDO: await mf.getDurableObjectNamespace('SessionDO'),
    UserSessionsDO: await mf.getDurableObjectNamespace('UserSessionsDO'),
    OneTimeDO: await mf.getDurableObjectNamespace('OneTimeDO'),
    RateLimitDO: await mf.getDurableObjectNamespace('RateLimitDO'),
  } as unknown as Record<'SessionDO' | 'UserSessionsDO' | 'OneTimeDO' | 'RateLimitDO', NamespaceLike>;
  fake = await createFakeProvider();
  accounts = memoryAccounts();
  service = new SessionService(sessionNamespaces(bindings), fake.provider, accounts.directory, config, Date.now, accounts.status);
}, 60_000);

afterAll(async () => {
  await mf?.dispose();
});

const register = async (subject: string) =>
  service.signIn('register', { token: await fake.issueToken(subject) }, await service.issueChallenge());

describe('session Durable Objects on local workerd', () => {
  it('signs in, persists the session and ends it on logout', async () => {
    const sessionId = await register('do-basic');
    expect(await service.authenticate(sessionId)).not.toBeNull();
    await service.logout(sessionId);
    await service.logout(sessionId);
    expect(await service.authenticate(sessionId)).toBeNull();
  });

  it('consumes a challenge and a credential once, also concurrently', async () => {
    const challenge = await service.issueChallenge();
    const token = await fake.issueToken('do-replay');
    const results = await Promise.allSettled([
      service.signIn('register', { token }, challenge),
      service.signIn('register', { token }, challenge),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    await expect(service.signIn('login', { token }, await service.issueChallenge())).rejects.toMatchObject({ code: 'credential_replayed' });
  });

  it('ends every session of one account at once', async () => {
    const first = await register('do-everywhere');
    const second = await register('do-everywhere');
    const other = await register('do-bystander');
    await service.logoutEverywhere(first);
    expect(await service.authenticate(first)).toBeNull();
    expect(await service.authenticate(second)).toBeNull();
    expect(await service.authenticate(other)).not.toBeNull();
  });

  it('never leaves a live session after revocation races sign-in', async () => {
    for (let round = 0; round < 5; round += 1) {
      const holder = await register(`do-race-${round}`);
      const accountId = (await service.authenticate(holder))!.accountId;
      const token = await fake.issueToken(`do-race-${round}`);
      const challenge = await service.issueChallenge();
      const [signIn] = await Promise.allSettled([
        service.signIn('login', { token }, challenge),
        service.suspend(accountId, 'do-race'),
      ]);
      if (signIn.status === 'fulfilled') expect(await service.authenticate(signIn.value)).toBeNull();
      expect(await service.authenticate(holder)).toBeNull();
    }
  });

  it('does not recreate a destroyed session', async () => {
    const sessionId = await register('do-tombstone');
    const namespace = await mf.getDurableObjectNamespace('SessionDO');
    const stub = namespace.get(namespace.idFromName(await digest(sessionId))) as unknown as {
      destroy(): Promise<unknown>;
      create(input: unknown): Promise<boolean>;
      touch(): Promise<void>;
      read(): Promise<unknown>;
    };
    await stub.destroy();
    await stub.touch();
    expect(await stub.create({ accountId: 'x', generation: 1, idleMs: 1000, absoluteMs: 1000, authTime: 0, emailVerified: false, phoneVerified: false, upstreamToken: 'x', upstreamExpiresAt: 0 })).toBe(false);
    expect(await stub.read()).toBeNull();
  });
});
