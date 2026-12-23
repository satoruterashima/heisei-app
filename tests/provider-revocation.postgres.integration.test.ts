// WEB-004-B-R2: lease ownership (fencing) of the provider revocation ledger, migration 0011,
// against an isolated PostgreSQL. A worker that lost its lease can neither close nor reschedule
// the row that another worker or a newer request now owns.
// Skipped (and reported as skipped by run_real) when no isolated database is configured.

import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

import { afterAll, describe, expect, it } from 'vitest';

import { runProviderRevocationBatch } from '../packages/auth/src/provider-revocation.js';
import { AuthProviderError } from '../packages/auth/src/provider.js';
import { LeaseLostError, PostgresProviderRevocationStore } from '../packages/database/src/account-registry.js';
import type { PostgresQueryExecutor, TrustedPostgresExecutor } from '../packages/database/src/postgres-stores.js';

const container = process.env.HEISEI_LOCAL_PG_CONTAINER;
const databaseUrl = process.env.HEISEI_LOCAL_PG_URL;

type Client = { query(sql: string, values?: unknown[]): Promise<{ rows: unknown[] }>; release(destroy?: boolean): void };
type PoolLike = { connect(): Promise<Client>; end(): Promise<void> };
const { Pool } = createRequire(new URL('../packages/database/package.json', import.meta.url))('pg') as {
  Pool: new (config: { connectionString?: string; max: number }) => PoolLike;
};

const ISSUER = 'https://fake-provider.test';
const unique = () => randomUUID().slice(0, 8);
const past = (seconds: number) => new Date(Date.now() - seconds * 1000);

function adminSql(sql: string): string {
  return execFileSync('docker', ['exec', '-i', container!, 'psql', '-h', '127.0.0.1', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'heisei_local'], { input: sql, encoding: 'utf8' }).trim();
}

type Work = { issuer: string; subject: string; requested_boundary: string; attempt_id: string | null };

describe.skipIf(!container || !databaseUrl)('provider revocation lease fencing (migration 0011, isolated PostgreSQL)', () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 12 });
  afterAll(() => pool.end());

  async function asRole<T>(role: string, operation: (client: Client) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL ROLE ${role}`);
      const result = await operation(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
  const admin = <T>(sql: string, values: unknown[] = []) => asRole('heisei_account_admin', async (client) => (await client.query(sql, values)).rows as T[]);
  const registrar = <T>(sql: string, values: unknown[] = []) => asRole('heisei_registrar', async (client) => (await client.query(sql, values)).rows as T[]);

  // The store the BFF/worker use, on the same pool and role.
  const executor: TrustedPostgresExecutor = {
    withAccountAdmin: <T>(operation: (query: PostgresQueryExecutor) => Promise<T>) =>
      asRole('heisei_account_admin', (client) => operation({ query: async (text, values) => ({ rows: (await client.query(text, [...values])).rows as never[] }) })),
  } as unknown as TrustedPostgresExecutor;
  const store = new PostgresProviderRevocationStore(executor);

  const register = async (subject: string) => (await registrar<{ account_id: string }>('SELECT * FROM heisei_register_account($1, $2, $3)', [ISSUER, subject, true]))[0]!.account_id;
  const request = (accountId: string, boundary: Date, takeLease: boolean) =>
    admin<Work>('SELECT * FROM heisei_request_provider_revocation($1::uuid, $2::timestamptz, $3::boolean)', [accountId, boundary.toISOString(), takeLease]);
  const claim = (limit = 50) => admin<Work>('SELECT * FROM heisei_claim_provider_revocations($1)', [limit]);
  const complete = (work: { subject: string; attempt_id: string | null }, boundary: string | Date) =>
    admin<{ settled: boolean }>('SELECT heisei_complete_provider_revocation($1, $2, $3::timestamptz, $4::uuid) AS settled', [ISSUER, work.subject, new Date(boundary).toISOString(), work.attempt_id]);
  const fail = (work: { subject: string; attempt_id: string | null }) => admin('SELECT heisei_fail_provider_revocation($1, $2, $3::uuid)', [ISSUER, work.subject, work.attempt_id]);
  const row = (subject: string) => adminSql(`SELECT concat_ws('|', coalesce(attempt_id::text, '-'), coalesce((lease_until > now())::text, 'false'), attempts, coalesce(completed_boundary::text, '-'), requested_boundary::text) FROM provider_revocations WHERE subject = '${subject}'`).split('|');
  const expireLease = (subject: string) => adminSql(`UPDATE provider_revocations SET lease_until = now() - interval '1 second' WHERE subject = '${subject}'`);
  // Other tests' rows must not be taken by this test's claims.
  const isolate = (subject: string) => adminSql(`UPDATE provider_revocations SET next_attempt_at = now() + interval '1 day' WHERE subject <> '${subject}' AND next_attempt_at < now() + interval '1 hour'`);
  const mine = (works: Work[], subject: string) => works.filter((work) => work.subject === subject);

  async function pending(boundary = past(30)) {
    const subject = `rv-${unique()}`;
    const accountId = await register(subject);
    isolate(subject);
    await request(accountId, boundary, false); // as the API does: recorded, nobody holds it
    return { subject, accountId };
  }

  it('records a request without a lease when asked to only record, and with a token when the caller will do the work', async () => {
    const subject = `rv-${unique()}`;
    const accountId = await register(subject);
    expect(mine(await request(accountId, past(60), false), subject)[0]!.attempt_id).toBeNull();
    expect(row(subject)[0]).toBe('-');
    const other = `rv-${unique()}`;
    const otherAccount = await register(other);
    const taken = mine(await request(otherAccount, past(60), true), other)[0]!;
    expect(taken.attempt_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(row(other)[0]).toBe(taken.attempt_id);
  });

  it('gives a row to exactly one of many concurrent claims, each lease with its own token', async () => {
    const { subject } = await pending();
    const claims = await Promise.all(Array.from({ length: 8 }, () => claim(5)));
    const got = claims.flatMap((works) => mine(works, subject));
    expect(got).toHaveLength(1);
    expect(got[0]!.attempt_id).toBeTruthy();
    expect(row(subject)[1]).toBe('true');
  });

  it('refuses A\'s late completion after B took the row over, and keeps B\'s lease and state', async () => {
    const { subject } = await pending();
    const a = mine(await claim(5), subject)[0]!;                                  // 1. worker A takes it
    expireLease(subject);                                                          // 2. A's lease runs out
    const b = mine(await claim(5), subject)[0]!;                                  // 3. worker B takes the same request
    expect(b.attempt_id).not.toBe(a.attempt_id);
    await expect(complete(a, a.requested_boundary)).rejects.toThrow(/lease_lost/); // 4. A answers late
    const [owner, live, attempts, completed] = row(subject);                       // 5. B's ownership and state are intact
    expect(owner).toBe(b.attempt_id);
    expect(live).toBe('true');
    expect(attempts).toBe('2');
    expect(completed).toBe('-');
    expect(await claim(5).then((works) => mine(works, subject))).toHaveLength(0);  // still leased to B
    expect((await complete(b, b.requested_boundary))[0]!.settled).toBe(true);      // only B's completion settles it
    expect(row(subject)[3]).not.toBe('-');
    await expect(complete(a, a.requested_boundary)).rejects.toThrow(/lease_lost/); // and A stays refused afterwards
  });

  it('refuses A\'s late failure and leaves B\'s lease and retry schedule alone', async () => {
    const { subject } = await pending();
    const a = mine(await claim(5), subject)[0]!;
    expireLease(subject);
    const b = mine(await claim(5), subject)[0]!;
    const before = adminSql(`SELECT lease_until::text || '|' || next_attempt_at::text || '|' || attempts FROM provider_revocations WHERE subject = '${subject}'`);
    await expect(fail(a)).rejects.toThrow(/lease_lost/);
    expect(adminSql(`SELECT lease_until::text || '|' || next_attempt_at::text || '|' || attempts FROM provider_revocations WHERE subject = '${subject}'`)).toBe(before);
    expect(row(subject)[0]).toBe(b.attempt_id);
    expect(row(subject)[1]).toBe('true');
  });

  it('refuses a completion whose lease expired even when nobody took over', async () => {
    const { subject } = await pending();
    const a = mine(await claim(5), subject)[0]!;
    expireLease(subject);
    await expect(complete(a, a.requested_boundary)).rejects.toThrow(/lease_lost/);
    expect(row(subject)[3]).toBe('-');
    expect(mine(await claim(5), subject)).toHaveLength(1); // offered again
  });

  it('does not let an older success close a newer request, and a newer request ends the lease in flight', async () => {
    const { subject, accountId } = await pending(past(120));
    const a = mine(await claim(5), subject)[0]!;                       // A works on the older boundary
    await request(accountId, past(30), false);                         // a newer request arrives (recorded only)
    expect(row(subject)[0]).toBe('-');                                 // A's token is gone
    await expect(complete(a, a.requested_boundary)).rejects.toThrow(/lease_lost/);
    expect(row(subject)[3]).toBe('-');                                 // nothing was closed
    const b = mine(await claim(5), subject)[0]!;                       // the newer boundary is offered
    expect(new Date(b.requested_boundary).getTime()).toBeGreaterThan(new Date(a.requested_boundary).getTime());
    expect((await complete(b, b.requested_boundary))[0]!.settled).toBe(true);
  });

  it('keeps a live lease when an older or equal request arrives, and reports no token to that caller', async () => {
    const { subject, accountId } = await pending(past(60));
    const a = mine(await claim(5), subject)[0]!;
    const again = mine(await request(accountId, new Date(a.requested_boundary), true), subject)[0]!;
    expect(again.attempt_id).toBeNull();
    expect(row(subject)[0]).toBe(a.attempt_id);
    const older = mine(await request(accountId, past(600), true), subject)[0]!;
    expect(older.attempt_id).toBeNull();
    expect(new Date(older.requested_boundary).getTime()).toBe(new Date(a.requested_boundary).getTime()); // never lowered
    expect((await complete(a, a.requested_boundary))[0]!.settled).toBe(true);
  });

  it('lets a requester who takes the lease replace the token of a worker in flight when its boundary is newer', async () => {
    const { subject, accountId } = await pending(past(120));
    const a = mine(await claim(5), subject)[0]!;
    const bff = mine(await request(accountId, past(10), true), subject)[0]!;
    expect(bff.attempt_id).toBeTruthy();
    expect(bff.attempt_id).not.toBe(a.attempt_id);
    await expect(complete(a, a.requested_boundary)).rejects.toThrow(/lease_lost/);
    expect((await complete(bff, bff.requested_boundary))[0]!.settled).toBe(true);
  });

  it('keeps the work when the worker stops midway: the lease runs out and the row is offered again with a higher attempt count', async () => {
    const { subject } = await pending();
    mine(await claim(5), subject); // the worker "crashes" here: neither complete nor fail
    expect(mine(await claim(5), subject)).toHaveLength(0); // still leased
    expireLease(subject);
    const again = mine(await claim(5), subject);
    expect(again).toHaveLength(1);
    expect(row(subject)[2]).toBe('2');
  });

  it('leaves the lease intact when the database fails around a completion (rollback), and the retry succeeds', async () => {
    const { subject } = await pending();
    const a = mine(await claim(5), subject)[0]!;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE heisei_account_admin');
      await client.query('SELECT heisei_complete_provider_revocation($1, $2, $3::timestamptz, $4::uuid)', [ISSUER, subject, new Date(a.requested_boundary).toISOString(), a.attempt_id]);
      await client.query('ROLLBACK'); // the connection died / the transaction failed before commit
    } finally {
      client.release();
    }
    expect(row(subject)[0]).toBe(a.attempt_id);
    expect(row(subject)[3]).toBe('-');
    expect((await complete(a, a.requested_boundary))[0]!.settled).toBe(true);
  });

  it('backs off 10 s, then 20 s, capped at one hour, and resets the count when the work is settled', async () => {
    const { subject } = await pending();
    const first = mine(await claim(5), subject)[0]!;
    await fail(first);
    expect(adminSql(`SELECT next_attempt_at > now() + interval '5 seconds' AND next_attempt_at <= now() + interval '10 seconds' FROM provider_revocations WHERE subject = '${subject}'`)).toBe('t');
    expect(mine(await claim(5), subject)).toHaveLength(0); // waiting
    adminSql(`UPDATE provider_revocations SET next_attempt_at = now() WHERE subject = '${subject}'`);
    const second = mine(await claim(5), subject)[0]!;
    await fail(second);
    expect(adminSql(`SELECT next_attempt_at > now() + interval '15 seconds' AND next_attempt_at <= now() + interval '20 seconds' FROM provider_revocations WHERE subject = '${subject}'`)).toBe('t');
    adminSql(`UPDATE provider_revocations SET next_attempt_at = now(), attempts = 40 WHERE subject = '${subject}'`);
    const late = mine(await claim(5), subject)[0]!;
    await fail(late);
    expect(adminSql(`SELECT next_attempt_at <= now() + interval '1 hour' AND next_attempt_at > now() + interval '50 minutes' FROM provider_revocations WHERE subject = '${subject}'`)).toBe('t');
    adminSql(`UPDATE provider_revocations SET next_attempt_at = now() WHERE subject = '${subject}'`);
    const last = mine(await claim(5), subject)[0]!;
    expect((await complete(last, last.requested_boundary))[0]!.settled).toBe(true);
    expect(row(subject)[2]).toBe('0');
  });

  it('never closes beyond what was requested, whatever boundary the caller claims', async () => {
    const { subject } = await pending();
    const a = mine(await claim(5), subject)[0]!;
    await complete(a, new Date(Date.now() + 86_400_000));
    expect(adminSql(`SELECT completed_boundary = requested_boundary FROM provider_revocations WHERE subject = '${subject}'`)).toBe('t');
  });

  it('works through the store and the batch: an admin-port failure fails the work, a capable worker completes it', async () => {
    const { subject } = await pending();
    const incapable = { revokeUser: async () => { throw new AuthProviderError('unavailable'); } };
    expect(await runProviderRevocationBatch(store, incapable, { limit: 5, issuer: ISSUER })).toMatchObject({ failed: 1, completed: 0, leaseLost: 0 });
    expect(row(subject)[0]).toBe('-'); // lease released with a back-off
    expect(mine(await claim(5), subject)).toHaveLength(0);
    adminSql(`UPDATE provider_revocations SET next_attempt_at = now() WHERE subject = '${subject}'`);
    const called: string[] = [];
    const capable = { revokeUser: async (s: string) => { called.push(s); } };
    expect(await runProviderRevocationBatch(store, capable, { limit: 5, issuer: ISSUER })).toMatchObject({ completed: 1, failed: 0 });
    expect(called).toContain(subject);
    expect(row(subject)[3]).not.toBe('-');
  });

  it('the batch reports a lost lease instead of a failure, and the store raises LeaseLostError for a stale token', async () => {
    const { subject } = await pending();
    const [a] = (await store.claimPending(5)).filter((work) => work.subject === subject);
    expireLease(subject);
    await store.claimPending(5); // B
    await expect(store.complete(a!)).rejects.toBeInstanceOf(LeaseLostError);
    await expect(store.fail(a!)).rejects.toBeInstanceOf(LeaseLostError);
    const stale = { claimPending: async () => [a!], complete: (work: typeof a) => store.complete(work!), fail: (work: typeof a) => store.fail(work!) };
    expect(await runProviderRevocationBatch(stale as never, { revokeUser: async () => undefined })).toMatchObject({ attempted: 1, completed: 0, leaseLost: 1 });
    // A request recorded without a lease has no token to complete with.
    await expect(store.complete({ ...a!, attemptId: null })).rejects.toBeInstanceOf(LeaseLostError);
  });

  it('removes the old, token-less signatures and keeps the ledger closed to other roles', async () => {
    await expect(admin('SELECT heisei_complete_provider_revocation($1, $2, now())', [ISSUER, 'x'])).rejects.toThrow(/does not exist/);
    await expect(admin('SELECT heisei_fail_provider_revocation($1, $2)', [ISSUER, 'x'])).rejects.toThrow(/does not exist/);
    await expect(admin('SELECT * FROM heisei_request_provider_revocation($1::uuid, now())', [randomUUID()])).rejects.toThrow(/does not exist/);
    await expect(registrar('SELECT * FROM heisei_claim_provider_revocations(1)')).rejects.toThrow(/permission denied/);
    await expect(asRole('heisei_app', (client) => client.query('SELECT * FROM provider_revocations'))).rejects.toThrow(/permission denied/);
    await expect(admin('SELECT heisei_complete_provider_revocation($1, $2, now(), NULL)', [ISSUER, 'x'])).rejects.toThrow(/invalid_revocation/);
    expect(adminSql("SELECT string_agg(column_name, ',' ORDER BY ordinal_position) FROM information_schema.columns WHERE table_name = 'provider_revocations'")).toBe(
      'issuer,subject,user_id,requested_boundary,completed_boundary,attempts,next_attempt_at,lease_until,last_attempt_at,created_at,updated_at,attempt_id');
  });

  it('keeps refusing a suspended account while a revocation is pending, and an older credential after a recorded boundary', async () => {
    const subject = `rv-${unique()}`;
    const accountId = await register(subject);
    isolate(subject);
    await request(accountId, past(30), false);
    await admin('SELECT heisei_set_account_status($1::uuid, $2, $3)', [accountId, 'suspended', 'req-r2']);
    const at = (seconds: number) => past(seconds).toISOString();
    await expect(registrar('SELECT * FROM heisei_sync_identity_evidence($1, $2, true, $3::timestamptz, $4::timestamptz)', [ISSUER, subject, at(10), at(10)])).rejects.toThrow(/account_not_active/);
    // The pending work is untouched by the refusal.
    expect(mine(await claim(5), subject)).toHaveLength(1);
  });
});
