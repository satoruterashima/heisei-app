// WEB-004-B-R1: the screens' flows against the local mocks. The mock Firebase is NOT Firebase: these
// tests prove the HEISEI client and the control flow, and that action codes work once and expire.

import { describe, expect, it } from 'vitest';

import { FirebaseClientError, createFirebaseRestClient } from '../lib/auth/firebase-client';
import { createFakeProvider, memoryAccounts } from '../lib/auth/testing/fake-provider';
import { createMockIdp } from '../lib/auth/testing/mock-idp';
import { createMockPhoneService } from '../lib/auth/testing/mock-phone';

async function idpSetup() {
  let time = Date.parse('2026-12-22T00:00:00Z');
  const now = () => time;
  const fake = await createFakeProvider({ now });
  const idp = createMockIdp(fake.issueToken, now);
  const requests: string[] = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    requests.push(url);
    const method = /accounts:(\w+)\?/u.exec(url)![1]!;
    const result = await idp.handle(method, JSON.parse(String(init?.body)));
    return new Response(JSON.stringify(result.body), { status: result.status });
  }) as typeof fetch;
  const client = createFirebaseRestClient({ apiKey: 'test-key', baseUrl: '/api/test-idp/v1/accounts', fetcher });
  return { idp, client, requests, advance: (ms: number) => { time += ms; } };
}

describe('email verification and password reset against the mock', () => {
  it('registers unverified, mails a code once, and the code verifies the address exactly once', async () => {
    const { idp, client } = await idpSetup();
    const credential = await client.signUp('a@example.test', 'password-1');
    expect(idp.users.get('a@example.test')!.emailVerified).toBe(false);
    await client.sendVerificationEmail(credential);
    const mail = idp.outbox.find((item) => item.kind === 'verify_email')!;
    expect(mail.to).toBe('a@example.test');
    await client.confirmEmail(mail.code);
    expect(idp.users.get('a@example.test')!.emailVerified).toBe(true);
    await expect(client.confirmEmail(mail.code)).rejects.toMatchObject({ code: 'invalid_code' }); // used
    await expect(client.confirmEmail('oob-unknown')).rejects.toMatchObject({ code: 'invalid_code' });
    // A fresh sign-in now yields a token that says the address is verified.
    const token = (await client.signIn('a@example.test', 'password-1')).take().idToken;
    expect(JSON.parse(atob(token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/')))).toMatchObject({ email_verified: true });
  });

  it('reports an expired code as expired', async () => {
    const { idp, client, advance } = await idpSetup();
    const credential = await client.signUp('b@example.test', 'password-1');
    await client.sendVerificationEmail(credential);
    advance(2 * 3_600_000);
    await expect(client.confirmEmail(idp.outbox[0]!.code)).rejects.toMatchObject({ code: 'expired_code' });
    expect(idp.users.get('b@example.test')!.emailVerified).toBe(false);
  });

  it('resets a password once; the old password and the used code stop working', async () => {
    const { idp, client } = await idpSetup();
    await client.signUp('c@example.test', 'old-password-1');
    await client.sendPasswordReset('c@example.test');
    await client.sendPasswordReset('nobody@example.test'); // same outcome, nothing mailed
    expect(idp.outbox.filter((item) => item.kind === 'password_reset')).toHaveLength(1);
    const code = idp.outbox.find((item) => item.kind === 'password_reset')!.code;
    await expect(client.confirmPasswordReset(code, 'short')).rejects.toMatchObject({ code: 'weak_password' });
    await client.confirmPasswordReset(code, 'new-password-1');
    await expect(client.confirmPasswordReset(code, 'another-password-1')).rejects.toMatchObject({ code: 'invalid_code' });
    await expect(client.signIn('c@example.test', 'old-password-1')).rejects.toMatchObject({ code: 'invalid_credentials' });
    expect((await client.signIn('c@example.test', 'new-password-1')).held).toBe(true);
    // A verification code cannot be used to reset a password, and the other way round.
    const credential = await client.signUp('d@example.test', 'password-1');
    await client.sendVerificationEmail(credential);
    await expect(client.confirmPasswordReset(idp.outbox.at(-1)!.code, 'new-password-1')).rejects.toBeInstanceOf(FirebaseClientError);
  });

  it('only a same-origin mock path may replace the provider host', async () => {
    const { client, requests } = await idpSetup();
    await client.signUp('e@example.test', 'password-1');
    expect(requests[0]).toMatch(/^\/api\/test-idp\/v1\/accounts:signUp\?/u);
    const seen: string[] = [];
    const hostile = createFirebaseRestClient({ apiKey: 'k', baseUrl: 'https://evil.example/accounts', fetcher: (async (input: string | URL | Request) => { seen.push(String(input)); return new Response('{}', { status: 400 }); }) as typeof fetch });
    await hostile.sendPasswordReset('x@example.test').catch(() => undefined);
    expect(seen[0]).toMatch(/^https:\/\/identitytoolkit\.googleapis\.com\/v1\/accounts:sendOobCode\?/u);
  });
});

describe('phone verification against the mock sender', () => {
  const policy = { perIp: { limit: 5, windowMs: 3_600_000 }, perAccount: { limit: 10, windowMs: 86_400_000 }, perPhone: { limit: 3, windowMs: 86_400_000 }, resendIntervalMs: 60_000, dailyGlobal: { limit: 4, windowMs: 86_400_000 }, codeTtlMs: 300_000, maxVerifyAttempts: 3 };
  function phoneSetup(options: { failSend?: () => boolean } = {}) {
    let time = Date.parse('2026-12-22T00:00:00Z');
    const accounts = memoryAccounts();
    const outbox: Parameters<typeof createMockPhoneService>[0]['outbox'] = [];
    const phone = createMockPhoneService({ policy, now: () => time, outbox, onVerified: (id) => accounts.grantEvidence(id, 'phone_verified'), ...options });
    return { phone, outbox, accounts, advance: (ms: number) => { time += ms; } };
  }
  const NUMBER = '090-0000-0001';

  it('sends nothing without the bot check, and records the number only for the right code', async () => {
    const { phone, outbox, accounts } = phoneSetup();
    expect(await phone.service.request({ accountId: 'a1', phone: NUMBER, ip: 'ip:1', botToken: 'bot' })).toEqual({ status: 'rejected', reason: 'bot_check_failed' });
    expect(outbox).toHaveLength(0);
    expect(await phone.service.request({ accountId: 'a1', phone: NUMBER, ip: 'ip:1', botToken: 'human' })).toEqual({ status: 'sent' });
    expect(outbox).toHaveLength(1);
    expect(await phone.service.verify({ accountId: 'a1', phone: NUMBER, code: outbox[0]!.code === '000000' ? '000001' : '000000' })).toMatchObject({ status: 'rejected', reason: 'wrong_code' });
    expect(accounts.evidence.size).toBe(0);
    expect(await phone.service.verify({ accountId: 'a1', phone: NUMBER, code: outbox[0]!.code })).toEqual({ status: 'verified' });
    expect(accounts.evidence.get('a1')?.kinds.has('phone_verified')).toBe(true);
    // The code works once.
    expect(await phone.service.verify({ accountId: 'a1', phone: NUMBER, code: outbox[0]!.code })).toMatchObject({ status: 'rejected', reason: 'no_pending_code' });
  });

  it('limits resend, per phone, per account and the daily total; a limited request sends nothing', async () => {
    const { phone, outbox, advance } = phoneSetup();
    const ask = (account: string, number: string) => phone.service.request({ accountId: account, phone: number, ip: `ip:${account}`, botToken: 'human' });
    expect(await ask('a1', NUMBER)).toEqual({ status: 'sent' });
    expect(await ask('a1', NUMBER)).toMatchObject({ status: 'rate_limited', scope: 'resend' });
    advance(61_000);
    expect(await ask('a1', NUMBER)).toEqual({ status: 'sent' });
    advance(61_000);
    expect(await ask('a1', NUMBER)).toMatchObject({ status: 'rate_limited', scope: 'phone' });
    expect(await ask('a2', '090-0000-0002')).toEqual({ status: 'sent' });
    expect(await ask('a3', '090-0000-0003')).toEqual({ status: 'sent' });
    expect(await ask('a4', '090-0000-0004')).toMatchObject({ status: 'rate_limited', scope: 'global' });
    expect(outbox).toHaveLength(4);
  });

  it('expires codes, stops after too many wrong codes, and refuses a number another account holds', async () => {
    const { phone, outbox, advance } = phoneSetup();
    await phone.service.request({ accountId: 'a1', phone: NUMBER, ip: 'ip:1', botToken: 'human' });
    advance(301_000);
    expect(await phone.service.verify({ accountId: 'a1', phone: NUMBER, code: outbox[0]!.code })).toMatchObject({ status: 'rejected', reason: 'expired' });
    advance(61_000);
    await phone.service.request({ accountId: 'a1', phone: NUMBER, ip: 'ip:1', botToken: 'human' });
    const wrong = outbox[1]!.code === '111111' ? '222222' : '111111';
    for (let attempt = 0; attempt < 3; attempt += 1) await phone.service.verify({ accountId: 'a1', phone: NUMBER, code: wrong });
    expect(await phone.service.verify({ accountId: 'a1', phone: NUMBER, code: wrong })).toMatchObject({ status: 'rejected', reason: 'too_many_attempts' });
    expect(await phone.service.verify({ accountId: 'a1', phone: NUMBER, code: outbox[1]!.code })).toMatchObject({ status: 'rejected', reason: 'no_pending_code' });
    // Another account verifies the same number first.
    advance(61_000);
    await phone.service.request({ accountId: 'a2', phone: '090-0000-0005', ip: 'ip:2', botToken: 'human' });
    await phone.service.verify({ accountId: 'a2', phone: '090-0000-0005', code: outbox.at(-1)!.code });
    expect(await phone.service.request({ accountId: 'a3', phone: '090-0000-0005', ip: 'ip:3', botToken: 'human' })).toEqual({ status: 'rejected', reason: 'phone_unavailable' });
  });

  it('fails closed when the sender fails: no code stays valid', async () => {
    let failing = true;
    const { phone, outbox } = phoneSetup({ failSend: () => failing });
    expect(await phone.service.request({ accountId: 'a1', phone: NUMBER, ip: 'ip:1', botToken: 'human' })).toEqual({ status: 'unavailable' });
    expect(outbox).toHaveLength(0);
    expect(phone.pending.size).toBe(0);
    failing = false;
  });

  it('reaches level 2 only with email, phone and the declaration together, and never level 3', async () => {
    const { phone, outbox, accounts } = phoneSetup();
    const id = 'account-1';
    accounts.grantEvidence(id, 'email_verified');
    await phone.service.request({ accountId: id, phone: NUMBER, ip: 'ip:1', botToken: 'human' });
    await phone.service.verify({ accountId: id, phone: NUMBER, code: outbox[0]!.code });
    expect(accounts.evidence.get(id)!.level).toBe(1);
    accounts.grantEvidence(id, 'age_self_declared');
    expect(accounts.evidence.get(id)!.level).toBe(2);
  });
});
