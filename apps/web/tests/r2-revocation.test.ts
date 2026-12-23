// WEB-004-B-R2: "log out everywhere" must not report the provider side as done unless the provider
// confirmed it; a failed ledger write is never ignored; and a worker that lost its lease cannot
// touch the row that another worker (or a newer request) now owns.

import { runProviderRevocationBatch } from '@heisei/auth/provider-revocation';
import { describe, expect, it } from 'vitest';

import { SessionService } from '../lib/auth/session-service';
import { createFakeProvider, memoryAccounts, memoryRevocationLedger } from '../lib/auth/testing/fake-provider';
import { memoryStores } from '../lib/auth/testing/memory-stores';

const config = { idleMs: 10 * 60_000, absoluteMs: 30 * 60_000, challengeMs: 5 * 60_000, signInMaxAgeSeconds: 300 };

async function setup(options: { revokeUser?: 'ok' | 'fail' | 'none'; failRecording?: boolean; ledger?: boolean; scope?: 'user' | 'session' } = {}) {
  let time = Date.parse('2026-12-22T00:00:00Z');
  const now = () => time;
  const state = { failRecording: options.failRecording === true };
  const fake = await createFakeProvider({ now, revocationScope: options.scope ?? 'user', ...(options.revokeUser === 'none' ? {} : { revokeUser: options.revokeUser ?? 'ok' }) });
  const accounts = memoryAccounts({ failRevocationRequests: () => state.failRecording });
  const ledger = options.ledger === false ? null : memoryRevocationLedger(accounts, now);
  const service = new SessionService(memoryStores(now).namespaces, fake.provider, accounts.directory, config, now, accounts.status, 3, ledger);
  const signIn = async (subject: string, mode: 'register' | 'login' = 'register') => service.signIn(mode, { token: await fake.issueToken(subject), refreshSecret: `rt:${subject}` }, await service.issueChallenge());
  return { service, fake, accounts, ledger, state, signIn, advance: (ms: number) => { time += ms; } };
}

describe('P0: a failed ledger write is never ignored', () => {
  it('keeps the HEISEI revocation, refuses the older credential, and reports pending (never complete)', async () => {
    const { service, fake, state, signIn, advance } = await setup({ failRecording: true, ledger: false });
    const id = await signIn('alice');
    const stale = await fake.issueToken('alice');
    advance(5_000);
    state.failRecording = true;
    expect(await service.logoutEverywhere(id)).toBe('pending');
    // The provider call itself was made and succeeded (identities come from identitiesOf here), yet nothing
    // is reported complete: there is no durable record that would let a worker repeat it.
    expect(fake.revokedUsers).toEqual(['alice']);
    expect(await service.authenticate(id)).toBeNull();
    await expect(service.signIn('login', { token: stale }, await service.issueChallenge())).rejects.toMatchObject({ code: 'reauthentication_required' });
  });

  it('retries the write, and a later success makes the repeat complete', async () => {
    const { service, fake, accounts, state, signIn, advance } = await setup({ ledger: true });
    const id = await signIn('alice');
    let failures = 2; // fewer than the retry budget (3): the write goes through on the third try
    state.failRecording = false;
    const original = accounts.directory.requestRevocation!;
    accounts.directory.requestRevocation = async (token, atMs) => { if (failures > 0) { failures -= 1; throw new Error('db down'); } return original.call(accounts.directory, token, atMs); };
    expect(await service.logoutEverywhere(id)).toBe('complete');
    expect(accounts.revocationRequests).toHaveLength(1);
    expect(fake.revokedUsers).toEqual(['alice']);
    advance(2_000);
  });

  it('with the ledger down for every try: pending, HEISEI sessions gone, old credentials refused, repeat records again', async () => {
    const { service, fake, accounts, ledger, state, signIn, advance } = await setup({ ledger: true });
    const id = await signIn('alice');
    const stale = await fake.issueToken('alice');
    advance(5_000);
    state.failRecording = true;
    expect(await service.logoutEverywhere(id)).toBe('pending');
    expect(accounts.revocationRequests).toHaveLength(0);
    expect(await service.authenticate(id)).toBeNull();
    await expect(service.signIn('login', { token: stale }, await service.issueChallenge())).rejects.toMatchObject({ code: 'reauthentication_required' });
    // Recovery: after a fresh sign-in the same call records and finishes it.
    state.failRecording = false;
    advance(2_000);
    const fresh = await signIn('alice', 'login');
    expect(await service.logoutEverywhere(fresh)).toBe('complete');
    expect(accounts.revocationRequests).toHaveLength(1);
    expect(ledger!.pending()).toHaveLength(0);
  });
});

describe('P0: complete only when the provider confirmed it', () => {
  it('a provider without a way to revoke a user is pending, and the provider is never asked', async () => {
    const { service, fake, ledger, signIn } = await setup({ revokeUser: 'none' });
    const id = await signIn('alice');
    expect(await service.logoutEverywhere(id)).toBe('pending');
    expect(fake.revokeUserCalls).toEqual([]);
    expect(ledger!.pending()).toHaveLength(1); // left for a worker that can
    expect(await service.authenticate(id)).toBeNull();
  });

  it('the same without a ledger', async () => {
    const { service, fake, signIn } = await setup({ revokeUser: 'none', ledger: false });
    const id = await signIn('alice');
    expect(await service.logoutEverywhere(id)).toBe('pending');
    expect(fake.revokeUserCalls).toEqual([]);
  });

  it('a failing provider is pending and the attempt is recorded as failed, with a back-off', async () => {
    const { service, fake, ledger, signIn } = await setup({ revokeUser: 'fail' });
    const id = await signIn('alice');
    expect(await service.logoutEverywhere(id)).toBe('pending');
    expect(fake.revokeUserCalls).toEqual(['alice']);
    expect(fake.revokedUsers).toEqual([]);
    expect([...ledger!.rows.values()][0]).toMatchObject({ failures: 1 });
    expect(await ledger!.claimPending(5)).toEqual([]); // waiting
  });

  it('is complete exactly when the provider confirmed, and the spy saw the call', async () => {
    const { service, fake, ledger, signIn } = await setup({ revokeUser: 'ok' });
    const id = await signIn('alice');
    expect(await service.logoutEverywhere(id)).toBe('complete');
    expect(fake.revokeUserCalls).toEqual(['alice']);
    expect(fake.revokedUsers).toEqual(['alice']);
    expect(ledger!.pending()).toHaveLength(0);
  });

  it('an empty list of identities is not a success: ledger and identitiesOf alike', async () => {
    const withLedger = await setup({ revokeUser: 'ok' });
    const id = await withLedger.signIn('alice');
    withLedger.ledger!.request = async () => [];
    expect(await withLedger.service.logoutEverywhere(id)).toBe('pending');
    expect(withLedger.fake.revokeUserCalls).toEqual([]);

    const without = await setup({ revokeUser: 'ok', ledger: false });
    const id2 = await without.signIn('bob');
    without.accounts.directory.identitiesOf = async () => [];
    expect(await without.service.logoutEverywhere(id2)).toBe('pending');
    // ...and a failing lookup is told apart from an empty one only by being pending as well: never complete.
    without.accounts.directory.identitiesOf = async () => { throw new Error('lookup down'); };
    const id3 = await without.signIn('carol');
    expect(await without.service.logoutEverywhere(id3)).toBe('pending');
    expect(without.fake.revokeUserCalls).toEqual([]);
  });

  it('a row another worker holds is not worked on here, and the result is pending', async () => {
    const { service, fake, ledger, signIn } = await setup({ revokeUser: 'ok' });
    const id = await signIn('alice');
    const accountId = (await service.authenticate(id))!.accountId;
    // Another worker takes the lease with the very same boundary (the clock is frozen): ours is not newer.
    const other = await ledger!.request(accountId, new Date(Date.parse('2026-12-22T00:00:00Z')));
    expect(other[0]!.attemptId).toBeTruthy();
    expect(await service.logoutEverywhere(id)).toBe('pending');
    expect(fake.revokeUserCalls).toEqual([]);
    expect([...ledger!.rows.values()][0]!.attemptId).toBe(other[0]!.attemptId); // the other holder is undisturbed
  });

  it('a session-scoped provider revokes each session token and reports pending if one fails', async () => {
    const ok = await setup({ scope: 'session', revokeUser: 'none' });
    const id = await ok.signIn('alice');
    expect(await ok.service.logoutEverywhere(id)).toBe('complete');
    expect(ok.fake.revoked).toHaveLength(1);
    const bad = await setup({ scope: 'session', revokeUser: 'none' });
    const id2 = await bad.signIn('bob');
    bad.fake.provider.revokeSession = async () => { throw new Error('provider down'); };
    expect(await bad.service.logoutEverywhere(id2)).toBe('pending');
    expect(await bad.service.authenticate(id2)).toBeNull();
  });
});

describe('P0: a worker that lost its lease cannot touch the row', () => {
  async function twoWorkers() {
    const ctx = await setup({ revokeUser: 'ok' });
    const id = await ctx.signIn('alice');
    const accountId = (await ctx.service.authenticate(id))!.accountId;
    ctx.state.failRecording = false;
    // Record only (as the API does): no lease is taken, a worker has to pick it up.
    const recorded = await ctx.ledger!.requestRecordOnly(accountId, new Date(Date.parse('2026-12-22T00:00:00Z')));
    expect(recorded[0]!.attemptId).toBeNull();
    const a = (await ctx.ledger!.claimPending(5))[0]!;
    ctx.advance(61_000); // A's lease runs out
    const b = (await ctx.ledger!.claimPending(5))[0]!;
    return { ...ctx, a, b, accountId };
  }

  it('gives every lease its own token', async () => {
    const { a, b } = await twoWorkers();
    expect(a.attemptId).toBeTruthy();
    expect(b.attemptId).toBeTruthy();
    expect(a.attemptId).not.toBe(b.attemptId);
  });

  it('A\'s late completion is refused, B keeps the lease, and only B\'s completion settles it', async () => {
    const { ledger, a, b } = await twoWorkers();
    await expect(ledger!.complete(a)).rejects.toMatchObject({ name: 'LeaseLostError' });
    const row = [...ledger!.rows.values()][0]!;
    expect(row.attemptId).toBe(b.attemptId);
    expect(row.completed).toBeLessThan(row.requested);
    expect(await ledger!.complete(b)).toBe(true);
  });

  it('A\'s late failure does not release B\'s lease or move B\'s schedule', async () => {
    const { ledger, a, b } = await twoWorkers();
    const before = { ...[...ledger!.rows.values()][0]! };
    await expect(ledger!.fail(a)).rejects.toMatchObject({ name: 'LeaseLostError' });
    const after = [...ledger!.rows.values()][0]!;
    expect(after.attemptId).toBe(b.attemptId);
    expect(after.leaseUntil).toBe(before.leaseUntil);
    expect(after.nextAttemptAt).toBe(before.nextAttemptAt);
    expect(after.failures).toBe(before.failures);
  });

  it('a newer request ends the lease in flight: the older holder cannot close the newer boundary', async () => {
    const { ledger, accountId, b, advance } = await twoWorkers();
    advance(1_000);
    await ledger!.requestRecordOnly(accountId, new Date(Date.parse('2026-12-22T00:00:00Z') + 120_000));
    await expect(ledger!.complete(b)).rejects.toMatchObject({ name: 'LeaseLostError' });
    expect(ledger!.pending()).toHaveLength(1);
  });

  it('a completion after the lease expired is refused even when nobody took over', async () => {
    const ctx = await setup({ revokeUser: 'ok' });
    const id = await ctx.signIn('alice');
    const accountId = (await ctx.service.authenticate(id))!.accountId;
    await ctx.ledger!.requestRecordOnly(accountId, new Date(Date.parse('2026-12-22T00:00:00Z')));
    const [work] = await ctx.ledger!.claimPending(5);
    ctx.advance(61_000);
    await expect(ctx.ledger!.complete(work!)).rejects.toMatchObject({ name: 'LeaseLostError' });
    expect(ctx.ledger!.pending()).toHaveLength(1);
  });

  it('the batch counts a lost lease separately and does not call fail for it', async () => {
    const { ledger, fake, a } = await twoWorkers();
    const stale = { claimPending: async () => [a], complete: ledger!.complete, fail: ledger!.fail };
    expect(await runProviderRevocationBatch(stale, fake.provider)).toMatchObject({ attempted: 1, completed: 0, leaseLost: 1 });
    const failing = await createFakeProvider({ revocationScope: 'user', revokeUser: 'fail' });
    expect(await runProviderRevocationBatch(stale, failing.provider)).toMatchObject({ attempted: 1, failed: 1, leaseLost: 1 }); // the provider failed, and the failure report was refused
    const row = [...ledger!.rows.values()][0]!;
    expect(row.failures).toBe(0); // A's failure was refused
  });

  it('a worker without the capability fails the work and never completes it', async () => {
    const ctx = await setup({ revokeUser: 'ok' });
    const id = await ctx.signIn('alice');
    const accountId = (await ctx.service.authenticate(id))!.accountId;
    await ctx.ledger!.requestRecordOnly(accountId, new Date(Date.parse('2026-12-22T00:00:00Z')));
    const incapable = await createFakeProvider({ revocationScope: 'user' }); // no revokeUser
    expect(await runProviderRevocationBatch(ctx.ledger!, incapable.provider)).toMatchObject({ attempted: 1, completed: 0, failed: 1 });
    expect(ctx.ledger!.pending()).toHaveLength(1);
  });
});
