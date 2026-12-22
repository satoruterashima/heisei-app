// Formal lifetimes (CEO approved 2026-12-22): idle 7 days, absolute 30 days,
// critical operations within 10 minutes of the provider authentication.
// These tests use the in-memory actors with a controlled clock; the same actors
// run in real workerd in session-do.runtime.test.ts (scaled durations).
import { describe, expect, it } from 'vitest';

import { CRITICAL_ACTION_MAX_AUTH_AGE_SECONDS, sessionConfig } from '../lib/auth/config';
import { SessionService } from '../lib/auth/session-service';
import type { SessionNamespaces } from '../lib/auth/session-core';
import { createFakeProvider, memoryAccounts } from '../lib/auth/testing/fake-provider';
import { memoryStores } from '../lib/auth/testing/memory-stores';

const DAY = 86_400_000;
const config = sessionConfig({});

async function setup(wrapNamespaces: (stores: SessionNamespaces) => SessionNamespaces = (stores) => stores) {
  let time = Date.parse('2026-12-22T00:00:00Z');
  const now = () => time;
  const fake = await createFakeProvider({ now });
  const memory = memoryStores(now);
  const accounts = memoryAccounts();
  const service = new SessionService(wrapNamespaces(memory.namespaces), fake.provider, accounts.directory, config, now, accounts.status, 3);
  const signIn = async (subject: string) => service.signIn('register', { token: await fake.issueToken(subject) }, await service.issueChallenge());
  return { service, signIn, fake, accounts, advance: (ms: number) => { time += ms; } };
}

describe('formal session lifetimes', () => {
  it('uses 7 days idle, 30 days absolute and 10 minutes for critical operations', () => {
    expect(config.idleMs).toBe(7 * DAY);
    expect(config.absoluteMs).toBe(30 * DAY);
    expect(CRITICAL_ACTION_MAX_AUTH_AGE_SECONDS).toBe(600);
  });

  it('expires after exactly 7 idle days, and not one millisecond earlier', async () => {
    const { service, signIn, advance } = await setup();
    const id = await signIn('idle-edge');
    advance(7 * DAY - 1);
    expect(await service.authenticate(id, { touch: false })).not.toBeNull();
    advance(1);
    expect(await service.authenticate(id, { touch: false })).toBeNull();
  });

  it('extends the idle deadline only for an authenticated operation', async () => {
    const { service, signIn, advance } = await setup();
    const id = await signIn('idle-touch');
    // Polling and refresh never extend: a day-by-day status check does not keep a session alive.
    for (let day = 0; day < 6; day += 1) {
      advance(DAY);
      expect(await service.authenticate(id, { touch: false })).not.toBeNull();
    }
    advance(DAY);
    expect(await service.authenticate(id, { touch: false })).toBeNull();

    // A real operation moves the deadline by a full idle period.
    const second = await signIn('idle-touch-2');
    advance(6 * DAY);
    expect(await service.authenticate(second)).not.toBeNull();
    advance(6 * DAY);
    expect(await service.authenticate(second, { touch: false })).not.toBeNull();
  });

  it('never extends the absolute deadline, however often the session is used', async () => {
    const { service, signIn, advance } = await setup();
    const id = await signIn('absolute-edge');
    for (let day = 0; day < 29; day += 1) {
      advance(DAY);
      expect(await service.authenticate(id)).not.toBeNull();
    }
    advance(DAY - 1);
    expect(await service.authenticate(id)).not.toBeNull();
    advance(1);
    expect(await service.authenticate(id)).toBeNull();
  });

  it('accepts a critical operation at exactly 10 minutes and refuses it a second later', async () => {
    const { service, signIn, advance } = await setup();
    const id = await signIn('critical-edge');
    advance(600_000);
    await expect(service.withCriticalSession(id, CRITICAL_ACTION_MAX_AUTH_AGE_SECONDS, async () => 'done')).resolves.toBe('done');
    advance(1_000);
    await expect(service.withCriticalSession(id, CRITICAL_ACTION_MAX_AUTH_AGE_SECONDS, async () => 'done')).rejects.toMatchObject({ code: 'reauthentication_required' });
  });

  it('does not refresh the authentication time or the absolute deadline when the token is refreshed', async () => {
    const { service, signIn, advance } = await setup();
    const id = await signIn('refresh-bounds');
    const before = await service.authenticate(id, { touch: false });
    advance(2 * 3600_000);
    const token = await service.upstreamToken(id);
    expect(token).toBeTruthy();
    const after = await service.authenticate(id, { touch: false });
    expect(after?.authTime).toBe(before?.authTime);
    expect(after?.absoluteExpiresAt).toBe(before?.absoluteExpiresAt);
    // The token was refreshed, yet the critical-operation window still counts from the sign-in.
    await expect(service.withCriticalSession(id, CRITICAL_ACTION_MAX_AUTH_AGE_SECONDS, async () => 1)).rejects.toMatchObject({ code: 'reauthentication_required' });
  });

  it('does not let a refresh alone keep an idle session alive', async () => {
    const { service, signIn, advance } = await setup();
    const id = await signIn('refresh-idle');
    for (let day = 0; day < 6; day += 1) {
      advance(DAY);
      await service.upstreamToken(id);
    }
    advance(DAY);
    expect(await service.authenticate(id, { touch: false })).toBeNull();
  });
});

describe('account suspension', () => {
  it('records the decision in the database first and ends the sessions', async () => {
    const { service, signIn, accounts } = await setup();
    const id = await signIn('suspend-basic');
    const accountId = (await service.authenticate(id))!.accountId;
    await expect(service.suspend(accountId, 'req-1')).resolves.toBe('complete');
    expect([...accounts.byIdentity.values()].find((account) => account.id === accountId)?.status).toBe('suspended');
    expect(await service.authenticate(id)).toBeNull();
  });

  it('keeps the suspension when notifying the session objects fails, and finishes it on retry', async () => {
    let failures = 3;
    const { service, signIn, accounts, fake } = await setup((stores) => ({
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
              throw new Error('object unavailable');
            }
            return real.setDisabled(disabled);
          },
        };
      },
    }));
    const id = await signIn('suspend-partial');
    const accountId = (await service.authenticate(id))!.accountId;

    await expect(service.suspend(accountId, 'req-2')).resolves.toBe('pending');
    // The decision stands even though the objects were not told.
    expect([...accounts.byIdentity.values()].find((account) => account.id === accountId)?.status).toBe('suspended');
    // A new sign-in is refused from the database state, whatever the objects say.
    await expect(service.signIn('login', { token: await fake.issueToken('suspend-partial') }, await service.issueChallenge())).rejects.toMatchObject({ code: 'account_not_active' });

    await expect(service.suspend(accountId, 'req-2')).resolves.toBe('complete');
    expect(await service.authenticate(id)).toBeNull();
  });

  it('does not bring an old session back when the suspension is lifted', async () => {
    const { service, signIn, fake, advance } = await setup();
    const id = await signIn('suspend-lift');
    const accountId = (await service.authenticate(id))!.accountId;
    await service.suspend(accountId, 'req-3');
    await expect(service.reinstate(accountId, 'req-4')).resolves.toBe('complete');
    expect(await service.authenticate(id)).toBeNull();
    // A fresh sign-in works again and gets a different session. (A credential from the very second of
    // the revocation is refused, so the new sign-in happens a little later.)
    advance(2_000);
    const fresh = await service.signIn('login', { token: await fake.issueToken('suspend-lift') }, await service.issueChallenge());
    expect(fresh).not.toBe(id);
    expect(await service.authenticate(fresh)).not.toBeNull();
  });

  it('treats ordinary logout, logout everywhere and suspension as different operations', async () => {
    const { service, signIn, fake, advance } = await setup();
    const a = await signIn('kinds');
    const b = await service.signIn('login', { token: await fake.issueToken('kinds') }, await service.issueChallenge());
    await service.logout(a);
    expect(await service.authenticate(a)).toBeNull();
    expect(await service.authenticate(b)).not.toBeNull();
    await service.logoutEverywhere(b);
    expect(await service.authenticate(b)).toBeNull();
    // Logging out everywhere is not a suspension: the account can sign in again (after the revocation's second).
    advance(2_000);
    await expect(service.signIn('login', { token: await fake.issueToken('kinds') }, await service.issueChallenge())).resolves.toBeTruthy();
  });

  it('never uses the provider\'s per-user revocation for an ordinary logout', async () => {
    const { signIn, fake, service } = await setup();
    const id = await signIn('revoke-scope');
    await service.logout(id);
    // The fake provider (scope "session") records per-session revocations only.
    expect(fake.revoked).toHaveLength(1);
    expect(fake.provider.revocationScope).toBe('session');
  });
});
