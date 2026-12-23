import { describe, expect, it } from 'vitest';

import type { FirebaseAdminPort } from '@heisei/auth/firebase';

import { SessionService } from '../lib/auth/session-service';
import { createFirebaseFixture } from '../lib/auth/testing/firebase-fixtures';
import { memoryAccounts } from '../lib/auth/testing/fake-provider';
import { memoryStores } from '../lib/auth/testing/memory-stores';

const config = { idleMs: 7 * 86_400_000, absoluteMs: 30 * 86_400_000, challengeMs: 5 * 60_000, signInMaxAgeSeconds: 300 };

// The real Firebase adapter inside the real session service, with the in-memory stores.
async function setup(admin?: FirebaseAdminPort) {
  let time = Date.parse('2026-12-22T00:00:00Z');
  const now = () => time;
  const fixture = await createFirebaseFixture({ now, ...(admin ? { admin } : {}) });
  const accounts = memoryAccounts();
  const service = new SessionService(memoryStores(now).namespaces, fixture.provider, accounts.directory, config, now, accounts.status);
  const enter = async (mode: 'login' | 'register', token: string, refreshSecret?: string) =>
    service.signIn(mode, { token, ...(refreshSecret ? { refreshSecret } : {}) }, await service.issueChallenge());
  return { service, fixture, accounts, enter, advance: (ms: number) => { time += ms; }, now };
}

describe('Firebase adapter inside the session service', () => {
  it('registers from a Firebase token, binding the account to the verified issuer and subject', async () => {
    const { service, fixture, accounts, enter } = await setup();
    const id = await enter('register', await fixture.issueToken('uid-1'), 'rt:uid-1:first');
    expect(await service.authenticate(id)).toMatchObject({ emailVerified: false, phoneVerified: false });
    expect([...accounts.byIdentity.keys()]).toEqual([JSON.stringify(['https://securetoken.google.com/heisei-test-project', 'uid-1'])]);
  });

  it('rejects reuse of the same ID token (BFF exchange replay)', async () => {
    const { fixture, enter } = await setup();
    const token = await fixture.issueToken('uid-1');
    await enter('register', token);
    await expect(enter('login', token)).rejects.toMatchObject({ code: 'credential_replayed' });
  });

  it('rejects another project\'s token, a forged signature and a custom-token style credential', async () => {
    const { fixture, enter } = await setup();
    await expect(enter('register', await fixture.issueToken('uid-1', { aud: 'other-project-123' }))).rejects.toMatchObject({ code: 'credential_rejected' });
    await expect(enter('register', await fixture.issueToken('uid-1', { firebase: { sign_in_provider: 'custom' } }))).rejects.toMatchObject({ code: 'credential_rejected' });
    const good = await fixture.issueToken('uid-1');
    const [header, payload, signature] = good.split('.');
    await expect(enter('register', `${header}.${payload}.${signature!.split('').reverse().join('')}`)).rejects.toMatchObject({ code: 'credential_rejected' });
  });

  it('requires a recent authentication time, so an old sign-in cannot be exchanged', async () => {
    const { fixture, enter, advance, now } = await setup();
    const token = await fixture.issueToken('uid-1', { auth_time: Math.floor(now() / 1000) - 3600, iat: Math.floor(now() / 1000) });
    advance(1000);
    await expect(enter('register', token)).rejects.toMatchObject({ code: 'reauthentication_required' });
  });

  it('keeps email and phone states exactly as the provider reported them and never raises anything else', async () => {
    const { service, fixture, enter } = await setup();
    const unverified = await enter('register', await fixture.issueToken('uid-1'));
    expect(await service.authenticate(unverified)).toMatchObject({ emailVerified: false, phoneVerified: false });
    const verified = await enter('register', await fixture.issueToken('uid-2', { email_verified: true, phone_number: '+819000000000' }));
    expect(await service.authenticate(verified)).toMatchObject({ emailVerified: true, phoneVerified: true });
  });

  it('does not link accounts by email: the same address under another subject is a separate account', async () => {
    const { fixture, accounts, enter } = await setup();
    await enter('register', await fixture.issueToken('uid-1', { email: 'same@example.test', email_verified: true }));
    await enter('register', await fixture.issueToken('uid-2', { email: 'same@example.test', email_verified: true }));
    expect(accounts.byIdentity.size).toBe(2);
  });

  it('refuses to sign in when keys cannot be fetched', async () => {
    const { fixture, enter } = await setup();
    fixture.network.jwksDown = true;
    await expect(enter('register', await fixture.issueToken('uid-1'))).rejects.toMatchObject({ code: 'provider_unavailable' });
  });

  it('refuses a user Firebase reports as disabled or deleted', async () => {
    const users = new Map<string, { disabled: boolean }>([['uid-off', { disabled: true }], ['uid-ok', { disabled: false }]]);
    const { fixture, enter } = await setup({ lookup: async (uid) => users.get(uid) ?? null, revokeRefreshTokens: async () => {} });
    await expect(enter('register', await fixture.issueToken('uid-off'))).rejects.toMatchObject({ code: 'account_not_active' });
    await expect(enter('register', await fixture.issueToken('uid-gone'))).rejects.toMatchObject({ code: 'account_not_active' });
    await expect(enter('register', await fixture.issueToken('uid-ok'))).resolves.toBeTypeOf('string');
  });

  it('refreshes through Firebase when the ID token has expired, with one provider call for concurrent requests', async () => {
    const { service, fixture, enter, advance } = await setup();
    const id = await enter('register', await fixture.issueToken('uid-1'), 'rt:uid-1:first');
    advance(3_700_000);
    const results = await Promise.allSettled([service.upstreamToken(id), service.upstreamToken(id), service.upstreamToken(id)]);
    expect(fixture.network.refreshCalls).toBe(1);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected').every((result) => (result as PromiseRejectedResult).reason.code === 'busy')).toBe(true);
    await expect(service.upstreamToken(id)).resolves.toBeTypeOf('string');
    expect(fixture.network.refreshCalls).toBe(1);
  });

  it('ends the HEISEI session when Firebase says the refresh credential is finished, and keeps it through an outage', async () => {
    const finished = await setup();
    const id = await finished.enter('register', await finished.fixture.issueToken('uid-1'), 'rt:uid-1:first');
    finished.advance(3_700_000);
    finished.fixture.network.refreshStatus = 'finished';
    await expect(finished.service.upstreamToken(id)).rejects.toMatchObject({ code: 'unauthenticated' });
    expect(await finished.service.authenticate(id)).toBeNull();

    const outage = await setup();
    const id2 = await outage.enter('register', await outage.fixture.issueToken('uid-2'), 'rt:uid-2:first');
    outage.advance(3_700_000);
    outage.fixture.network.refreshStatus = 'outage';
    await expect(outage.service.upstreamToken(id2)).rejects.toMatchObject({ code: 'provider_unavailable' });
    expect(await outage.service.authenticate(id2)).not.toBeNull();
  });

  it('ordinary logout ends only this session and never calls Firebase; log out everywhere calls the admin port', async () => {
    const revoked: string[] = [];
    const { service, fixture, enter, accounts } = await setup({ lookup: async () => ({ disabled: false }), revokeRefreshTokens: async (uid) => { revoked.push(uid); } });
    const phone = await enter('register', await fixture.issueToken('uid-1'));
    const laptop = await enter('login', await fixture.issueToken('uid-1', { jti: 'x' }));
    const before = fixture.network.requests.length;
    await service.logout(phone);
    expect(fixture.network.requests.length).toBe(before);
    expect(revoked).toEqual([]);
    expect(await service.authenticate(laptop)).not.toBeNull();
    expect(await service.logoutEverywhere(laptop)).toBe('complete');
    expect(revoked).toEqual(['uid-1']);
    expect(accounts.byIdentity.size).toBe(1);
  });

  it('turns every device away after a suspension, even though the Firebase user is still enabled', async () => {
    const { service, fixture, enter } = await setup();
    const id = await enter('register', await fixture.issueToken('uid-1'));
    const { accountId } = (await service.authenticate(id))!;
    expect(await service.suspend(accountId, 'firebase-suspend-1')).toBe('pending'); // no administrator credentials here
    expect(await service.authenticate(id)).toBeNull();
    await expect(enter('login', await fixture.issueToken('uid-1', { jti: 'again' }))).rejects.toMatchObject({ code: 'account_not_active' });
  });
});
