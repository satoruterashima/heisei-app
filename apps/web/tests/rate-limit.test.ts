import { describe, expect, it } from 'vitest';

import { RATE_POLICY, callerKey } from '../lib/auth/rate-limit';
import { RateLimitActor, type SessionNamespaces } from '../lib/auth/session-core';
import { SessionService } from '../lib/auth/session-service';
import { createFakeProvider, memoryAccounts } from '../lib/auth/testing/fake-provider';
import { MemoryStorage, memoryStores } from '../lib/auth/testing/memory-stores';

const config = { idleMs: 600_000, absoluteMs: 1_800_000, challengeMs: 300_000, signInMaxAgeSeconds: 300 };

describe('RateLimitActor', () => {
  it('allows the limit, refuses the next call with a retry time, and starts a new window', async () => {
    let time = 1_000_000;
    const actor = new RateLimitActor(new MemoryStorage(), () => time);
    for (let call = 0; call < 3; call += 1) expect((await actor.hit(3, 60_000)).allowed).toBe(true);
    const refused = await actor.hit(3, 60_000);
    expect(refused).toEqual({ allowed: false, retryAfterMs: 60_000 });
    time += 59_999;
    expect((await actor.hit(3, 60_000)).allowed).toBe(false);
    time += 1;
    expect((await actor.hit(3, 60_000)).allowed).toBe(true);
  });
});

describe('rate limits of the service', () => {
  async function setup(namespaces?: (stores: SessionNamespaces) => SessionNamespaces) {
    const fake = await createFakeProvider();
    const memory = memoryStores();
    const accounts = memoryAccounts();
    const service = new SessionService(namespaces ? namespaces(memory.namespaces) : memory.namespaces, fake.provider, accounts.directory, config);
    return { service };
  }

  it('refuses the call after the per-caller budget of a scope, for that caller only', async () => {
    const { service } = await setup();
    for (let call = 0; call < RATE_POLICY.register.perCaller; call += 1) await service.rateLimit('register', 'ip:203.0.113.1');
    await expect(service.rateLimit('register', 'ip:203.0.113.1')).rejects.toMatchObject({ code: 'rate_limited' });
    await expect(service.rateLimit('register', 'ip:203.0.113.2')).resolves.toBeUndefined();
    // The scopes are counted separately.
    await expect(service.rateLimit('login', 'ip:203.0.113.1')).resolves.toBeUndefined();
  });

  it('refuses when the global budget of a scope is used up, whoever asks', async () => {
    const { service } = await setup();
    const budget = RATE_POLICY.register.global!;
    for (let call = 0; call < budget; call += 1) await service.rateLimit('register', `ip:198.51.${Math.floor(call / 250)}.${call % 250}`);
    await expect(service.rateLimit('register', 'ip:192.0.2.9')).rejects.toMatchObject({ code: 'rate_limited' });
  });

  it('fails closed when the counter cannot be reached', async () => {
    const { service } = await setup((stores) => ({ ...stores, rate: () => ({ hit: async () => { throw new Error('counter unavailable'); }, alarm: async () => undefined }) }));
    await expect(service.rateLimit('login', 'ip:203.0.113.5')).rejects.toThrow('counter unavailable');
  });
});

describe('caller identification', () => {
  const request = (headers: Record<string, string>) => new Request('https://example.test/api/auth/login', { method: 'POST', headers });

  it('ignores every client-writable header', () => {
    expect(callerKey(request({ 'x-forwarded-for': '203.0.113.7', 'x-real-ip': '203.0.113.8', 'cf-connecting-ip': '203.0.113.9' }), {})).toBe('shared');
  });

  it('uses cf-connecting-ip only when the deployment says the edge sets it', () => {
    const env = { HEISEI_TRUST_CF_CONNECTING_IP: '1' };
    expect(callerKey(request({ 'cf-connecting-ip': '203.0.113.9' }), env)).toBe('ip:203.0.113.9');
    expect(callerKey(request({ 'cf-connecting-ip': '2001:DB8::1' }), env)).toBe('ip:2001:db8::1');
    expect(callerKey(request({ 'cf-connecting-ip': 'not an address; drop table' }), env)).toBe('shared');
    expect(callerKey(request({ 'x-forwarded-for': '203.0.113.7' }), env)).toBe('shared');
  });
});
