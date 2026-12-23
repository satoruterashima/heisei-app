// WEB-004-B-R1: authentication evidence, durable provider-side revocation and the email,
// age and phone steps, with the real Firebase adapter and the real session service. The
// accounts here follow the rules of migration 0010 (the real rules are checked against
// PostgreSQL in tests/auth-evidence.postgres.integration.test.ts).

import { describe, expect, it } from 'vitest';

import { runProviderRevocationBatch } from '@heisei/auth/provider-revocation';
import type { FirebaseAdminPort } from '@heisei/auth/firebase';

import { SessionService } from '../lib/auth/session-service';
import { createFirebaseFixture, FIREBASE_TEST_PROJECT } from '../lib/auth/testing/firebase-fixtures';
import { memoryAccounts, memoryRevocationLedger } from '../lib/auth/testing/fake-provider';
import { memoryStores } from '../lib/auth/testing/memory-stores';

const config = { idleMs: 7 * 86_400_000, absoluteMs: 30 * 86_400_000, challengeMs: 5 * 60_000, signInMaxAgeSeconds: 300 };
const ISSUER = `https://securetoken.google.com/${FIREBASE_TEST_PROJECT}`;

async function setup(options: { admin?: FirebaseAdminPort; ledger?: boolean } = {}) {
  let time = Date.parse('2026-12-22T00:00:00Z');
  const now = () => time;
  const fixture = await createFirebaseFixture({ now, ...(options.admin ? { admin: options.admin } : {}) });
  const accounts = memoryAccounts();
  const ledger = options.ledger ? memoryRevocationLedger(accounts, now) : null;
  const service = new SessionService(memoryStores(now).namespaces, fixture.provider, accounts.directory, config, now, accounts.status, 3, ledger);
  const enter = async (mode: 'login' | 'register', token: string, refreshSecret?: string) =>
    service.signIn(mode, { token, ...(refreshSecret ? { refreshSecret } : {}) }, await service.issueChallenge());
  const seconds = () => Math.floor(time / 1000);
  return { service, fixture, accounts, ledger, enter, seconds, advance: (ms: number) => { time += ms; } };
}

describe('authentication evidence', () => {
  it('raises the level to 1 only after a later token proves the mailbox, and never from a body', async () => {
    const { service, fixture, enter, advance } = await setup();
    const first = await enter('register', await fixture.issueToken('uid-1'));
    expect(await service.verificationStatus(first)).toEqual({ authLevel: 0, evidence: [] });
    advance(30_000);
    const second = await enter('login', await fixture.issueToken('uid-1', { email_verified: true }));
    expect(await service.verificationStatus(second)).toEqual({ authLevel: 1, evidence: ['email_verified'] });
  });

  it('ignores an older token that arrives later, and lowers the level when the mailbox is no longer verified', async () => {
    const { service, fixture, enter, advance, seconds } = await setup();
    await enter('register', await fixture.issueToken('uid-1', { email_verified: true }));
    advance(10_000);
    const stale = await fixture.issueToken('uid-1', { email_verified: true, iat: seconds() - 5 });
    advance(10_000);
    // The address changed: a newer token says "not verified".
    const changed = await enter('login', await fixture.issueToken('uid-1', { email_verified: false }));
    expect(await service.verificationStatus(changed)).toEqual({ authLevel: 0, evidence: [] });
    // The older "verified" token must not bring the evidence back.
    const replay = await enter('login', stale);
    expect(await service.verificationStatus(replay)).toEqual({ authLevel: 0, evidence: [] });
  });

  it('does not treat a refresh (new iat, old auth_time) as a new sign-in', async () => {
    const { fixture, enter, advance, seconds } = await setup();
    const authTime = seconds();
    advance(400_000);
    await expect(enter('register', await fixture.issueToken('uid-1', { auth_time: authTime, iat: seconds() }))).rejects.toMatchObject({ code: 'reauthentication_required' });
  });

  it('refuses a credential from before "log out everywhere" even when its iat is newer', async () => {
    const { service, fixture, accounts, enter, advance, seconds } = await setup();
    const id = await enter('register', await fixture.issueToken('uid-1', { email_verified: true }), 'rt:uid-1:one');
    const authTime = seconds();
    advance(5_000);
    await service.logoutEverywhere(id);
    advance(5_000);
    const refreshed = await fixture.issueToken('uid-1', { email_verified: true, auth_time: authTime, iat: seconds() });
    await expect(enter('login', refreshed)).rejects.toMatchObject({ code: 'reauthentication_required' });
    // A genuinely new sign-in works.
    advance(5_000);
    await expect(enter('login', await fixture.issueToken('uid-1', { email_verified: true }))).resolves.toBeTruthy();
    expect(accounts.revocationRequests.length).toBe(1);
  });

  it('refuses the same stale credential from the evidence side when the session objects were lost', async () => {
    const { service, fixture, accounts, enter, advance, seconds } = await setup();
    const id = await enter('register', await fixture.issueToken('uid-1', { email_verified: true }), 'rt:uid-1:one');
    const authTime = seconds();
    advance(5_000);
    await service.logoutEverywhere(id);
    advance(5_000);
    // A second service with empty session objects (the Durable Object state is gone) shares only the database.
    const fresh = new SessionService(memoryStores(() => seconds() * 1000).namespaces, fixture.provider, accounts.directory, config, () => seconds() * 1000, accounts.status);
    const stale = await fixture.issueToken('uid-1', { email_verified: true, auth_time: authTime, iat: seconds() });
    await expect(fresh.signIn('login', { token: stale }, await fresh.issueChallenge())).rejects.toMatchObject({ code: 'reauthentication_required' });
  });

  it('refuses evidence for a suspended account and a sign-in for an unknown identity', async () => {
    const { service, fixture, accounts, enter, advance } = await setup();
    const id = await enter('register', await fixture.issueToken('uid-1'));
    const accountId = (await service.authenticate(id))!.accountId;
    await service.suspend(accountId, 'req-1');
    advance(10_000);
    await expect(enter('login', await fixture.issueToken('uid-1', { email_verified: true }))).rejects.toMatchObject({ code: 'account_not_active' });
    expect(accounts.evidence.get(accountId)?.level).toBe(0);
    await expect(enter('login', await fixture.issueToken('nobody'))).rejects.toMatchObject({ code: 'not_registered' });
  });

  it('keeps the age declaration, phone, age verification and identity verification apart', async () => {
    const { service, fixture, accounts, enter, advance } = await setup();
    const first = await enter('register', await fixture.issueToken('uid-1'));
    await expect(service.declareAge(first)).rejects.toMatchObject({ code: 'email_not_verified' });
    advance(10_000);
    const id = await enter('login', await fixture.issueToken('uid-1', { email_verified: true }));
    expect((await service.declareAge(id)).authLevel).toBe(1); // the declaration alone gives no level
    const accountId = (await service.authenticate(id))!.accountId;
    accounts.grantEvidence(accountId, 'phone_verified');
    expect(await service.verificationStatus(id)).toEqual({ authLevel: 2, evidence: ['age_self_declared', 'email_verified', 'phone_verified'] });
    // Nothing here can reach level 3 or 4: those need vendor evidence that does not exist yet.
    expect((await service.verificationStatus(id))!.authLevel).toBeLessThan(3);
  });
});

describe('provider-side revocation', () => {
  it('records the request durably, completes it, and reports pending when the provider fails', async () => {
    const calls: string[] = [];
    let failing = true;
    const admin: FirebaseAdminPort = {
      async lookup() { return { disabled: false }; },
      async revokeRefreshTokens(uid) { calls.push(uid); if (failing) throw new Error('down'); },
    };
    const { service, fixture, ledger, enter, advance } = await setup({ admin, ledger: true });
    const id = await enter('register', await fixture.issueToken('uid-1'), 'rt:uid-1:one');
    const accountId = (await service.authenticate(id))!.accountId;
    expect(await service.suspend(accountId, 'req-1')).toBe('pending');
    expect(ledger!.pending()).toHaveLength(1);
    expect([...ledger!.rows.values()][0]?.failures).toBe(1);
    // The HEISEI side is complete even though the provider failed.
    expect(await service.authenticate(id)).toBeNull();
    // A worker finishes it later.
    failing = false;
    advance(11_000); // the failed attempt waits before the row is offered again
    const result = await runProviderRevocationBatch(ledger!, fixture.provider);
    expect(result).toMatchObject({ attempted: 1, completed: 1, failed: 0 });
    expect(ledger!.pending()).toHaveLength(0);
    expect(calls).toEqual(['uid-1', 'uid-1']);
  });

  it('does not let the completion of an older request close a newer one', async () => {
    const { service, fixture, accounts, ledger, enter, advance, seconds } = await setup({ ledger: true });
    const clock = () => seconds() * 1000;
    const id = await enter('register', await fixture.issueToken('uid-1'));
    const accountId = (await service.authenticate(id))!.accountId;
    const early = await ledger!.request(accountId, new Date(clock() - 20_000));
    advance(1_000);
    await ledger!.request(accountId, new Date(clock()));
    // The newer request ended the lease of the older one: its completion is refused, not applied.
    await expect(ledger!.complete(early[0]!)).rejects.toMatchObject({ name: 'LeaseLostError' });
    expect(ledger!.pending()).toHaveLength(1);
    expect(accounts.boundaries.size).toBe(1);
  });

  it('does not call the provider for a normal logout', async () => {
    const calls: string[] = [];
    const { service, fixture, enter } = await setup({ admin: { async lookup() { return { disabled: false }; }, async revokeRefreshTokens(uid) { calls.push(uid); } }, ledger: true });
    const id = await enter('register', await fixture.issueToken('uid-1'), 'rt:uid-1:one');
    await service.logout(id);
    expect(calls).toEqual([]);
  });

  it('a lifted suspension does not bring an old session back, and old credentials stay refused', async () => {
    const { service, fixture, enter, advance, seconds } = await setup({ ledger: true });
    const old = await fixture.issueToken('uid-1');
    const id = await enter('register', old, 'rt:uid-1:one');
    const accountId = (await service.authenticate(id))!.accountId;
    await service.suspend(accountId, 'req-1');
    advance(5_000);
    await service.reinstate(accountId, 'req-2');
    expect(await service.authenticate(id)).toBeNull();
    // A credential from before the suspension is refused even after the account is active again.
    const stale = await fixture.issueToken('uid-1', { auth_time: seconds() - 10 });
    await expect(enter('login', stale)).rejects.toMatchObject({ code: 'reauthentication_required' });
  });
});

describe('emails sent through HEISEI', () => {
  it('resends the verification email with HEISEI-side limits, and never for a stranger', async () => {
    const { service, fixture, enter } = await setup();
    const id = await enter('register', await fixture.issueToken('uid-1'), 'rt:uid-1:one');
    for (let count = 0; count < 5; count += 1) await service.resendVerificationEmail(id);
    await expect(service.resendVerificationEmail(id)).rejects.toMatchObject({ code: 'rate_limited' });
    expect(fixture.network.oobBodies).toHaveLength(5);
    expect(fixture.network.oobBodies[0]).toMatchObject({ requestType: 'VERIFY_EMAIL' });
    await expect(service.resendVerificationEmail('x'.repeat(43))).rejects.toMatchObject({ code: 'unauthenticated' });
  });

  it('answers a password-reset request the same way for any address and reports only an outage', async () => {
    const { service, fixture } = await setup();
    await expect(service.requestPasswordReset('known@example.test')).resolves.toBeUndefined();
    fixture.network.oobStatus = 'invalid_token';
    await expect(service.requestPasswordReset('unknown@example.test')).resolves.toBeUndefined();
    fixture.network.oobStatus = 'quota';
    await expect(service.requestPasswordReset('known@example.test')).rejects.toMatchObject({ code: 'provider_unavailable' });
    await expect(service.requestPasswordReset('not an address')).resolves.toBeUndefined();
  });
});

describe('issuer is part of the identity', () => {
  it('keeps the account bound to the verified issuer and subject', async () => {
    const { accounts, fixture, enter } = await setup();
    await enter('register', await fixture.issueToken('uid-1', { email: 'same@example.test', email_verified: true }));
    expect([...accounts.byIdentity.keys()]).toEqual([JSON.stringify([ISSUER, 'uid-1'])]);
  });
});

describe('Firebase adapter email calls', () => {
  it('talks to one fixed endpoint, only for a token it would accept, and maps failures', async () => {
    const { fixture } = await setup();
    const token = await fixture.issueToken('uid-1');
    await fixture.provider.sendVerificationEmail!(token);
    expect(fixture.network.requests.at(-1)).toBe('https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode');
    // A forged or foreign token is never forwarded to the provider.
    const before = fixture.network.oobBodies.length;
    await expect(fixture.provider.sendVerificationEmail!('not.a.token')).rejects.toMatchObject({ failure: 'rejected' });
    await expect(fixture.provider.sendVerificationEmail!(await fixture.issueToken('uid-1', { aud: 'other-project-123' }))).rejects.toMatchObject({ failure: 'rejected' });
    expect(fixture.network.oobBodies).toHaveLength(before);
    fixture.network.oobStatus = 'quota';
    await expect(fixture.provider.sendVerificationEmail!(token)).rejects.toMatchObject({ failure: 'unavailable' });
    fixture.network.oobStatus = 'invalid_token';
    await expect(fixture.provider.sendVerificationEmail!(token)).rejects.toMatchObject({ failure: 'rejected' });
  });

  it('never lets the address choose the endpoint, and ignores malformed addresses', async () => {
    const { fixture } = await setup();
    await fixture.provider.sendPasswordReset!('a@example.test');
    const before = fixture.network.requests.length;
    await fixture.provider.sendPasswordReset!('a@example.test\r\nhost: evil');
    await fixture.provider.sendPasswordReset!('x'.repeat(300));
    expect(fixture.network.requests).toHaveLength(before);
    expect(new Set(fixture.network.requests.filter((url) => url.includes('sendOobCode')))).toEqual(new Set(['https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode']));
  });
});
