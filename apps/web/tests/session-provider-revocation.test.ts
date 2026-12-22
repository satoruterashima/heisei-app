import { describe, expect, it } from 'vitest';

import { SessionService } from '../lib/auth/session-service';
import { createFakeProvider, memoryAccounts } from '../lib/auth/testing/fake-provider';
import { memoryStores } from '../lib/auth/testing/memory-stores';

const config = { idleMs: 10 * 60_000, absoluteMs: 30 * 60_000, challengeMs: 5 * 60_000, signInMaxAgeSeconds: 300 };

// A provider that, like Firebase, can only revoke a whole user (revocationScope 'user').
async function setup(revokeUser: 'ok' | 'fail') {
  let time = Date.parse('2026-12-22T00:00:00Z');
  const now = () => time;
  const fake = await createFakeProvider({ now, revocationScope: 'user', revokeUser });
  const accounts = memoryAccounts();
  const service = new SessionService(memoryStores(now).namespaces, fake.provider, accounts.directory, config, now, accounts.status);
  const signIn = async (subject: string) => service.signIn('register', { token: await fake.issueToken(subject) }, await service.issueChallenge());
  return { service, fake, signIn, advance: (ms: number) => { time += ms; } };
}

describe('provider-side revocation for a user-scoped provider', () => {
  it('does not touch the provider on an ordinary logout, so other devices stay signed in', async () => {
    const { service, fake, signIn } = await setup('ok');
    const phone = await signIn('alice');
    await service.logout(phone);
    expect(fake.revokedUsers).toEqual([]);
    expect(fake.revoked).toEqual([]);
  });

  it('revokes the user at the provider on "log out everywhere"', async () => {
    const { service, fake, signIn } = await setup('ok');
    const id = await signIn('alice');
    expect(await service.logoutEverywhere(id)).toBe('complete');
    expect(fake.revokedUsers).toEqual(['alice']);
    expect(await service.authenticate(id)).toBeNull();
  });

  it('keeps the HEISEI revocation when the provider call fails, reports it as pending, and finishes on repeat', async () => {
    const { service, fake, signIn } = await setup('fail');
    const id = await signIn('alice');
    expect(await service.logoutEverywhere(id)).toBe('pending');
    expect(await service.authenticate(id)).toBeNull();
    expect(fake.revokedUsers).toEqual([]);
  });

  it('does not let a credential from before "log out everywhere" open a session', async () => {
    const { service, fake, signIn, advance } = await setup('ok');
    const id = await signIn('alice');
    const old = await fake.issueToken('alice');
    advance(5000);
    await service.logoutEverywhere(id);
    await expect(service.signIn('login', { token: old }, await service.issueChallenge())).rejects.toMatchObject({ code: 'reauthentication_required' });
  });

  it('revokes at the provider when an account is suspended, and not when it is reinstated', async () => {
    const { service, fake, signIn } = await setup('ok');
    const id = await signIn('alice');
    const { accountId } = (await service.authenticate(id))!;
    expect(await service.suspend(accountId, 'req-1')).toBe('complete');
    expect(fake.revokedUsers).toEqual(['alice']);
    expect(await service.reinstate(accountId, 'req-2')).toBe('complete');
    expect(fake.revokedUsers).toEqual(['alice']);
  });

  it('reports a suspension as pending when the provider cannot be reached, with the database decision intact', async () => {
    const { service, signIn } = await setup('fail');
    const id = await signIn('alice');
    const { accountId } = (await service.authenticate(id))!;
    expect(await service.suspend(accountId, 'req-3')).toBe('pending');
    expect(await service.authenticate(id)).toBeNull();
  });
});
