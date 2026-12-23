import { describe, expect, it } from 'vitest';

import { PROPOSED_SMS_POLICY, SmsVerificationService, generateCode, type CodeStore, type CounterStore, type PendingCode, type PhoneClaimPort, type SmsPolicy } from '../packages/auth/src/index.js';

// No SMS is sent: the sender records what it was asked to send.
const KEYS = [{ version: 'v1', secret: new Uint8Array(32).fill(7) }];
const PHONE = '090-0000-0011';

function harness(overrides: { policy?: Partial<SmsPolicy>; botOk?: boolean; counterDown?: boolean; senderFails?: boolean; claimsDown?: boolean } = {}) {
  const clock = { now: 1_800_000_000_000 };
  const sent: Array<{ to: string; code: string }> = [];
  const windows = new Map<string, { count: number; resetAt: number }>();
  const counters: CounterStore = {
    async hit(key, limit, windowMs) {
      if (overrides.counterDown) throw new Error('counter down');
      const entry = windows.get(key);
      if (!entry || entry.resetAt <= clock.now) { windows.set(key, { count: 1, resetAt: clock.now + windowMs }); return { allowed: true, retryAfterMs: 0 }; }
      if (entry.count >= limit) return { allowed: false, retryAfterMs: entry.resetAt - clock.now };
      entry.count += 1;
      return { allowed: true, retryAfterMs: 0 };
    },
  };
  const pending = new Map<string, PendingCode>();
  const codes: CodeStore = {
    async put(key, code) { pending.set(key, code); },
    async get(key) { return pending.get(key) ?? null; },
    async bump(key) { const entry = pending.get(key); if (!entry) return null; entry.attempts += 1; return entry.attempts; },
    async delete(key) { pending.delete(key); },
  };
  const owners = new Map<string, string>(); // digest -> account
  const claims: PhoneClaimPort = {
    async heldByOther(accountId, digests) { if (overrides.claimsDown) throw new Error('down'); return digests.some((d) => { const owner = owners.get(d.digest); return owner !== undefined && owner !== accountId; }); },
    async claim(accountId, digests) {
      for (const d of digests) { const owner = owners.get(d.digest); if (owner && owner !== accountId) throw Object.assign(new Error('unique'), { code: '23505' }); }
      for (const d of digests) owners.set(d.digest, accountId);
    },
  };
  const service = new SmsVerificationService({
    policy: { ...PROPOSED_SMS_POLICY, ...overrides.policy },
    sender: { async send(to, code) { if (overrides.senderFails) throw new Error('provider down'); sent.push({ to, code }); } },
    botCheck: { async verify(token) { return overrides.botOk !== false && token === 'human'; } },
    counters, codes, claims, keys: KEYS, now: () => clock.now,
  });
  const ask = (accountId = 'acct-1', ip = '203.0.113.1', phone = PHONE, botToken: string | null = 'human') => service.request({ accountId, phone, ip, ...(botToken ? { botToken } : {}) });
  return { service, ask, sent, clock, owners, pending };
}

describe('SMS verification boundary (mock sender, nothing is sent)', () => {
  it('sends one code to a normalized number and verifies it once', async () => {
    const { service, ask, sent, owners } = harness();
    expect(await ask()).toEqual({ status: 'sent' });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe('+819000000011');
    expect(sent[0]!.code).toMatch(/^\d{6}$/u);
    expect(await service.verify({ accountId: 'acct-1', phone: PHONE, code: sent[0]!.code })).toEqual({ status: 'verified' });
    expect(owners.size).toBe(1);
    expect(await service.verify({ accountId: 'acct-1', phone: PHONE, code: sent[0]!.code })).toMatchObject({ status: 'rejected', reason: 'no_pending_code' });
  });

  it('stores neither the number nor the code in clear', async () => {
    const { ask, sent, pending, owners } = harness();
    await ask();
    const stored = JSON.stringify([...pending.entries(), ...owners.entries()]);
    expect(stored).not.toContain('9000000011');
    expect(stored).not.toContain(sent[0]!.code);
  });

  it('refuses a number that is not a Japanese mobile number, before any cost', async () => {
    const { ask, sent } = harness();
    expect(await ask('acct-1', '203.0.113.1', '03-1234-5678')).toEqual({ status: 'rejected', reason: 'invalid_phone' });
    expect(await ask('acct-1', '203.0.113.1', '+14155550100')).toEqual({ status: 'rejected', reason: 'invalid_phone' });
    expect(sent).toHaveLength(0);
  });

  it('sends nothing without a passing bot check, or when the check cannot run', async () => {
    const missing = harness();
    expect(await missing.ask('acct-1', '203.0.113.1', PHONE, null)).toEqual({ status: 'rejected', reason: 'bot_check_failed' });
    const failing = harness({ botOk: false });
    expect(await failing.ask()).toEqual({ status: 'rejected', reason: 'bot_check_failed' });
    expect(missing.sent.length + failing.sent.length).toBe(0);
  });

  it('enforces the resend interval per number', async () => {
    const { ask, sent, clock } = harness();
    await ask();
    expect(await ask()).toMatchObject({ status: 'rate_limited', scope: 'resend' });
    clock.now += 61_000;
    expect(await ask()).toEqual({ status: 'sent' });
    expect(sent).toHaveLength(2);
  });

  it('limits one number, one account and one IP independently', async () => {
    const phoneCase = harness({ policy: { resendIntervalMs: 1000 } });
    for (let index = 0; index < 3; index += 1) { expect(await phoneCase.ask('a', '203.0.113.1')).toEqual({ status: 'sent' }); phoneCase.clock.now += 1500; }
    expect(await phoneCase.ask('a', '203.0.113.1')).toMatchObject({ status: 'rate_limited' });

    const accountCase = harness({ policy: { resendIntervalMs: 1000, perPhone: { limit: 100, windowMs: 86_400_000 }, perIp: { limit: 100, windowMs: 3_600_000 } } });
    for (let index = 0; index < 5; index += 1) { expect(await accountCase.ask('a', '203.0.113.1', `090-0000-00${20 + index}`)).toEqual({ status: 'sent' }); }
    expect(await accountCase.ask('a', '203.0.113.1', '090-0000-0099')).toMatchObject({ status: 'rate_limited', scope: 'account' });
    expect(await accountCase.ask('b', '203.0.113.1', '090-0000-0099')).toEqual({ status: 'sent' });

    const ipCase = harness({ policy: { resendIntervalMs: 1000, perAccount: { limit: 100, windowMs: 86_400_000 }, perPhone: { limit: 100, windowMs: 86_400_000 } } });
    for (let index = 0; index < 5; index += 1) expect(await ipCase.ask(`acct-${index}`, '198.51.100.9', `090-0000-00${30 + index}`)).toEqual({ status: 'sent' });
    expect(await ipCase.ask('acct-9', '198.51.100.9', '090-0000-0039')).toMatchObject({ status: 'rate_limited', scope: 'ip' });
  });

  it('stops at the global daily cap, however many callers there are', async () => {
    const { ask, sent } = harness({ policy: { dailyGlobal: { limit: 3, windowMs: 86_400_000 } } });
    const results = [];
    for (let index = 0; index < 5; index += 1) results.push(await ask(`acct-${index}`, `203.0.113.${index + 1}`, `090-0000-00${40 + index}`));
    expect(results.filter((result) => result.status === 'sent')).toHaveLength(3);
    expect(results[3]).toMatchObject({ status: 'rate_limited', scope: 'global' });
    expect(sent).toHaveLength(3);
  });

  it('fails closed: no counter, no claim lookup or no sender means no SMS and no retry', async () => {
    const noCounter = harness({ counterDown: true });
    expect(await noCounter.ask()).toEqual({ status: 'unavailable' });
    const noClaims = harness({ claimsDown: true });
    expect(await noClaims.ask()).toEqual({ status: 'unavailable' });
    const noSender = harness({ senderFails: true });
    expect(await noSender.ask()).toEqual({ status: 'unavailable' });
    expect(noSender.pending.size).toBe(0);
    expect(noCounter.sent.length + noClaims.sent.length).toBe(0);
  });

  it('does not send to a number another account already holds', async () => {
    const { ask, sent, service } = harness();
    await ask('acct-1');
    await service.verify({ accountId: 'acct-1', phone: PHONE, code: sent[0]!.code });
    expect(await ask('acct-2', '203.0.113.2')).toEqual({ status: 'rejected', reason: 'phone_unavailable' });
    expect(sent).toHaveLength(1);
  });

  it('rejects a wrong or expired code, and locks after too many attempts', async () => {
    const wrong = harness();
    await wrong.ask();
    const right = wrong.sent[0]!.code;
    const bad = right === '000000' ? '111111' : '000000';
    for (let index = 0; index < 5; index += 1) expect(await wrong.service.verify({ accountId: 'acct-1', phone: PHONE, code: bad })).toMatchObject({ reason: 'wrong_code' });
    expect(await wrong.service.verify({ accountId: 'acct-1', phone: PHONE, code: right })).toMatchObject({ reason: 'too_many_attempts' });
    expect(await wrong.service.verify({ accountId: 'acct-1', phone: PHONE, code: right })).toMatchObject({ reason: 'no_pending_code' });

    const late = harness();
    await late.ask();
    late.clock.now += 5 * 60_000 + 1;
    expect(await late.service.verify({ accountId: 'acct-1', phone: PHONE, code: late.sent[0]!.code })).toMatchObject({ reason: 'expired' });
  });

  it('does not accept a code for another account or another number', async () => {
    const { ask, sent, service } = harness();
    await ask('acct-1');
    expect(await service.verify({ accountId: 'acct-2', phone: PHONE, code: sent[0]!.code })).toMatchObject({ reason: 'no_pending_code' });
    expect(await service.verify({ accountId: 'acct-1', phone: '090-0000-0012', code: sent[0]!.code })).toMatchObject({ reason: 'no_pending_code' });
  });

  it('refuses to be built without a complete policy', () => {
    expect(() => harness({ policy: { dailyGlobal: { limit: 0, windowMs: 1000 } } })).toThrow();
    expect(() => harness({ policy: { resendIntervalMs: 0 } })).toThrow();
  });

  it('generates six-digit codes that are not constant', () => {
    const values = new Set(Array.from({ length: 200 }, generateCode));
    expect(values.size).toBeGreaterThan(150);
    for (const value of values) expect(value).toMatch(/^\d{6}$/u);
  });
});
