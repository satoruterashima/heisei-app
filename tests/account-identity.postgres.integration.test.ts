import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

import { afterAll, afterEach, describe, expect, it } from 'vitest';

import { normalizeJapaneseMobile, phoneDigests } from '../packages/auth/src/phone-identity.js';

const container = process.env.HEISEI_LOCAL_PG_CONTAINER;
const databaseUrl = process.env.HEISEI_LOCAL_PG_URL;

// The driver is a dependency of packages/database, not of the workspace root.
type Client = { query(sql: string, values?: unknown[]): Promise<{ rows: unknown[] }>; release(destroy?: boolean): void };
type PoolLike = { connect(): Promise<Client>; end(): Promise<void> };
const { Pool } = createRequire(new URL('../packages/database/package.json', import.meta.url))('pg') as {
  Pool: new (config: { connectionString?: string; max: number }) => PoolLike;
};

// Fresh subjects per run, so the same suite can be repeated against one database without sharing accounts.
const unique = () => randomUUID().slice(0, 8);
const ISSUER = 'https://fake-provider.test';
// Obviously fictitious numbers, used only to produce digests.
const phone = (last: string) => normalizeJapaneseMobile(`090-0000-00${last}`)!;
const oldKey = { version: 'v1', secret: new Uint8Array(32).fill(1) };
const newKey = { version: 'v2', secret: new Uint8Array(32).fill(2) };

describe.skipIf(!container || !databaseUrl)('account identity migration on isolated PostgreSQL', () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 8 });
  afterAll(() => pool.end());

  async function asRegistrar<T extends Record<string, unknown>>(sql: string, values: unknown[]): Promise<T[]> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE heisei_registrar');
      const result = await client.query(sql, values);
      await client.query('COMMIT');
      return result.rows as T[];
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  const register = async (subject: string, emailVerified = true, issuer = ISSUER) => (await asRegistrar<{ account_id: string; created: boolean }>(
    'SELECT * FROM heisei_register_account($1, $2, $3)', [issuer, subject, emailVerified],
  ))[0];
  const claim = async (userId: string, number: string, keys = [oldKey]) => asRegistrar(
    'SELECT heisei_claim_phone($1, $2::jsonb)', [userId, JSON.stringify(await phoneDigests(number, keys))],
  );

  it('registers one account for concurrent calls with the same identity', async () => {
    const results = await Promise.all(Array.from({ length: 6 }, () => register('web004-concurrent')));
    expect(new Set(results.map((row) => row.account_id)).size).toBe(1);
    expect(results.filter((row) => row.created)).toHaveLength(1);
  });

  it('refuses a subject that is already used instead of linking it', async () => {
    await expect(register('integration-subject-1')).rejects.toMatchObject({ code: '23505' });
    await register('web004-issuer-bound');
    await expect(register('web004-issuer-bound', true, 'https://other-provider.test')).rejects.toMatchObject({ code: '23505' });
  });

  it('lets only one account hold a phone number, also under a rotated key', async () => {
    const first = await register('web004-phone-1');
    const second = await register('web004-phone-2');
    await claim(first.account_id, phone('11'));
    await claim(first.account_id, phone('11'));
    await expect(claim(second.account_id, phone('11'))).rejects.toMatchObject({ code: '23505' });
    await expect(claim(second.account_id, phone('11'), [newKey, oldKey])).rejects.toMatchObject({ code: '23505' });
  });

  it('settles concurrent claims of one number', async () => {
    const accounts = await Promise.all(['a', 'b', 'c'].map((suffix) => register(`web004-race-${suffix}`)));
    const results = await Promise.allSettled(accounts.map((account) => claim(account.account_id, phone('22'))));
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  });

  it('does not let the registrar role read the tables directly', async () => {
    await expect(asRegistrar('SELECT * FROM auth_identities', [])).rejects.toMatchObject({ code: '42501' });
    await expect(asRegistrar('SELECT * FROM phone_claims', [])).rejects.toMatchObject({ code: '42501' });
  });

  describe('account status and guarded writes', () => {
    // Every transaction below is a separate connection that these tests drive by hand. Each one is tracked so that
    // a failing assertion can never leave a connection (and its locks) behind for the next test or for pool.end().
    type Session = { client: Client; pid: number; role: string; ended: boolean };
    type Outcome = { ok: true } | { ok: false; error: unknown };
    type Pending = { done: boolean; settled: Promise<Outcome> };
    const sessions: Session[] = [];
    const GUARD = 'SELECT heisei_assert_account_active($1::uuid)';
    const SUSPEND = "SELECT heisei_set_account_status($1::uuid, 'suspended', $2)";

    async function open(role: string): Promise<Session> {
      const client = await pool.connect();
      const session: Session = { client, pid: 0, role, ended: false };
      sessions.push(session);
      await client.query('BEGIN');
      await client.query(`SET LOCAL ROLE ${role}`);
      session.pid = Number(((await client.query('SELECT pg_backend_pid() AS pid')).rows[0] as { pid: number }).pid);
      return session;
    }
    // Ends the transaction and returns the connection to the pool; a connection whose COMMIT/ROLLBACK failed is destroyed.
    async function finish(session: Session, how: 'COMMIT' | 'ROLLBACK'): Promise<void> {
      session.ended = true;
      let clean = false;
      try {
        await session.client.query(how);
        clean = true;
      } finally {
        session.client.release(!clean);
      }
    }
    // A query that is expected to stay in flight. Its outcome is always collected, so it can never be left unhandled.
    function track(promise: Promise<unknown>): Pending {
      const pending: Pending = { done: false, settled: Promise.resolve({ ok: true }) };
      pending.settled = promise.then(
        (): Outcome => { pending.done = true; return { ok: true }; },
        (error: unknown): Outcome => { pending.done = true; return { ok: false, error }; },
      );
      return pending;
    }
    async function within<T>(promise: Promise<T>, what: string, ms = 8000): Promise<T> {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          promise,
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms waiting for: ${what}`)), ms); }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
    // Which backends is this backend waiting for, as seen by PostgreSQL itself (separate monitoring connection).
    async function blockersOf(pid: number): Promise<number[]> {
      const monitor = await pool.connect();
      try {
        const row = (await monitor.query('SELECT pg_blocking_pids($1::int) AS pids', [pid])).rows[0] as { pids: number[] };
        return row.pids;
      } finally {
        monitor.release();
      }
    }
    async function waitFor(probe: () => Promise<boolean>, what: string, ms = 8000): Promise<void> {
      const deadline = Date.now() + ms;
      while (!(await probe())) {
        if (Date.now() > deadline) throw new Error(`timed out after ${ms}ms waiting for: ${what}`);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }
    // A waiter on several share-lockers (a multixact) is released by PostgreSQL one holder at a time, so it is reported as
    // blocked by one of them at any moment: "waits for" means blocked by at least one of the given sessions.
    const waitsFor = (waiter: Session, holders: Session[]) => waitFor(
      async () => { const pids = await blockersOf(waiter.pid); return holders.some((holder) => pids.includes(holder.pid)); },
      `backend ${waiter.pid} (${waiter.role}) to wait for one of ${holders.map((holder) => holder.pid).join(', ')}`,
    );
    const expectRefused = async (session: Session, userId: string) => {
      await expect(session.client.query(GUARD, [userId])).rejects.toMatchObject({ code: '42501' });
      await finish(session, 'ROLLBACK');
    };
    const expectRefusedFresh = async (role: string, userId: string) => expectRefused(await open(role), userId);

    afterEach(() => {
      for (const session of sessions) {
        if (!session.ended) {
          session.ended = true;
          session.client.release(true); // destroys the socket; the server rolls the transaction back and frees its locks
        }
      }
      sessions.length = 0;
    });

    // A: the write took the guard first.
    it('makes a status change wait for a write that already passed the guard', async () => {
      const account = await register(`web004-guard-wait-${unique()}`);
      const write = await open('heisei_profile_writer');
      const txBefore = (await write.client.query('SELECT txid_current() AS tx')).rows[0] as { tx: string };
      await write.client.query(GUARD, [account.account_id]);
      // The guard's lock belongs to the same transaction that will carry the write.
      expect(((await write.client.query('SELECT txid_current() AS tx')).rows[0] as { tx: string }).tx).toBe(txBefore.tx);

      const admin = await open('heisei_account_admin');
      const change = track(admin.client.query(SUSPEND, [account.account_id, 'race-1']));
      await waitsFor(admin, [write]);
      expect(change.done).toBe(false);

      await finish(write, 'COMMIT');
      expect(await within(change.settled, 'the status change after the write committed')).toEqual({ ok: true });
      await finish(admin, 'COMMIT');
      await expectRefusedFresh('heisei_profile_writer', account.account_id);
    }, 20000);

    // B: the status change was committed first.
    it('makes a write that starts after the change fail', async () => {
      const account = await register(`web004-guard-after-${unique()}`);
      const admin = await open('heisei_account_admin');
      await admin.client.query(SUSPEND, [account.account_id, 'race-2']);
      await finish(admin, 'COMMIT');
      await expectRefusedFresh('heisei_block_writer', account.account_id);
    }, 20000);

    // C1: a write is in flight, the change queues, and a second write arrives. The second guard either gets in next to the
    // first (shared row locks are compatible) or waits behind the change; it never succeeds after the change committed.
    // Each branch finishes the second transaction on its own, never waiting for the change first.
    it('lets a write that started first finish, and blocks the next one, when a change arrives meanwhile', async () => {
      const account = await register(`web004-guard-both-${unique()}`);
      const first = await open('heisei_profile_writer');
      await first.client.query(GUARD, [account.account_id]);
      const admin = await open('heisei_account_admin');
      const change = track(admin.client.query(SUSPEND, [account.account_id, 'race-3']));
      await waitsFor(admin, [first]);

      const second = await open('heisei_profile_writer');
      const secondGuard = track(second.client.query(GUARD, [account.account_id]));
      // Wait until PostgreSQL has decided: the guard answered, or it is queued behind another backend.
      await waitFor(async () => secondGuard.done || (await blockersOf(second.pid)).length > 0, 'the second guard to answer or to queue');

      let order: 'second-joined-first' | 'second-queued-behind-change';
      if (secondGuard.done) {
        expect(await secondGuard.settled).toEqual({ ok: true });
        order = 'second-joined-first';
        // The change now waits for both writers; the second one commits without waiting for the change.
        await waitsFor(admin, [first, second]);
        await finish(second, 'COMMIT');
        await waitsFor(admin, [first]);
        expect(change.done).toBe(false);
        await finish(first, 'COMMIT');
      } else {
        order = 'second-queued-behind-change';
        expect(await blockersOf(second.pid)).toContain(admin.pid);
        await finish(first, 'COMMIT');
        expect(await within(change.settled, 'the status change after the first write committed')).toEqual({ ok: true });
        await finish(admin, 'COMMIT');
        const refused = await within(secondGuard.settled, 'the queued guard after the change committed');
        expect(refused.ok).toBe(false);
        expect((refused as { error: { code?: string } }).error).toMatchObject({ code: '42501' });
        await finish(second, 'ROLLBACK');
      }
      if (order === 'second-joined-first') {
        expect(await within(change.settled, 'the status change after both writes committed')).toEqual({ ok: true });
        await finish(admin, 'COMMIT');
      }
      console.info(`[account-identity] guard order observed: ${order}`);
      await expectRefusedFresh('heisei_profile_writer', account.account_id);
    }, 20000);

    // C2: several writes already hold the guard when the change arrives. All of them may finish; the change commits only after
    // the last one, and anything started afterwards is refused.
    it('lets every write that passed the guard finish before the change takes effect, then refuses new ones', async () => {
      const account = await register(`web004-guard-many-${unique()}`);
      const writers: Session[] = [];
      for (const role of ['heisei_profile_writer', 'heisei_block_writer', 'heisei_app']) {
        const writer = await open(role);
        await writer.client.query(GUARD, [account.account_id]);
        writers.push(writer);
      }
      const admin = await open('heisei_account_admin');
      const change = track(admin.client.query(SUSPEND, [account.account_id, 'race-4']));
      await waitsFor(admin, writers);

      await finish(writers[1]!, 'COMMIT'); // not in start order
      await finish(writers[0]!, 'COMMIT');
      await waitsFor(admin, [writers[2]!]);
      expect(change.done).toBe(false);
      await finish(writers[2]!, 'COMMIT');
      expect(await within(change.settled, 'the status change after the last write committed')).toEqual({ ok: true });
      await finish(admin, 'COMMIT');

      await expectRefusedFresh('heisei_profile_writer', account.account_id);
      await expectRefusedFresh('heisei_app', account.account_id);
    }, 20000);

    it('lets only the account administration role change a status, and rejects unknown values', async () => {
      const account = await register(`web004-guard-roles-${unique()}`);
      for (const role of ['heisei_profile_writer', 'heisei_registrar', 'heisei_app']) {
        const session = await open(role);
        await expect(session.client.query("SELECT heisei_set_account_status($1::uuid, 'banned', 'x')", [account.account_id])).rejects.toMatchObject({ code: '42501' });
        await finish(session, 'ROLLBACK');
      }
      const admin = await open('heisei_account_admin');
      await expect(admin.client.query("SELECT heisei_set_account_status($1::uuid, 'deleted', 'x')", [account.account_id])).rejects.toMatchObject({ code: '22023' });
      await finish(admin, 'ROLLBACK');
    });

    it('keeps the legacy backfill out of reach of the application roles', async () => {
      const session = await open('heisei_registrar');
      await expect(session.client.query("SELECT heisei_backfill_legacy_identities('https://x.test')")).rejects.toMatchObject({ code: '42501' });
      await finish(session, 'ROLLBACK');
    });
  });
});
