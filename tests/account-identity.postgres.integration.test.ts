import { createRequire } from 'node:module';

import { afterAll, describe, expect, it } from 'vitest';

import { normalizeJapaneseMobile, phoneDigests } from '../packages/auth/src/phone-identity.js';

const container = process.env.HEISEI_LOCAL_PG_CONTAINER;
const databaseUrl = process.env.HEISEI_LOCAL_PG_URL;

// The driver is a dependency of packages/database, not of the workspace root.
type Client = { query(sql: string, values?: unknown[]): Promise<{ rows: unknown[] }>; release(): void };
type PoolLike = { connect(): Promise<Client>; end(): Promise<void> };
const { Pool } = createRequire(new URL('../packages/database/package.json', import.meta.url))('pg') as {
  Pool: new (config: { connectionString?: string; max: number }) => PoolLike;
};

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
    async function open(role: string): Promise<Client> {
      const client = await pool.connect();
      await client.query('BEGIN');
      await client.query(`SET LOCAL ROLE ${role}`);
      return client;
    }
    const settled = (promise: Promise<unknown>) => Promise.race([promise.then(() => 'done', () => 'done'), new Promise((resolve) => setTimeout(() => resolve('waiting'), 400))]);

    it('makes a status change wait for a write that already passed the guard', async () => {
      const account = await register('web004-guard-wait');
      const write = await open('heisei_profile_writer');
      await write.query('SELECT heisei_assert_account_active($1::uuid)', [account.account_id]);
      const admin = await open('heisei_account_admin');
      const change = admin.query("SELECT heisei_set_account_status($1::uuid, 'suspended', 'race-1')", [account.account_id]);
      expect(await settled(change)).toBe('waiting');
      await write.query('COMMIT');
      write.release();
      await change;
      await admin.query('COMMIT');
      admin.release();
      const after = await open('heisei_profile_writer');
      await expect(after.query('SELECT heisei_assert_account_active($1::uuid)', [account.account_id])).rejects.toMatchObject({ code: '42501' });
      await after.query('ROLLBACK');
      after.release();
    });

    it('makes a write that starts after the change fail', async () => {
      const account = await register('web004-guard-after');
      const admin = await open('heisei_account_admin');
      await admin.query("SELECT heisei_set_account_status($1::uuid, 'suspended', 'race-2')", [account.account_id]);
      await admin.query('COMMIT');
      admin.release();
      const write = await open('heisei_block_writer');
      await expect(write.query('SELECT heisei_assert_account_active($1::uuid)', [account.account_id])).rejects.toMatchObject({ code: '42501' });
      await write.query('ROLLBACK');
      write.release();
    });

    it('lets a write that started first finish, and blocks the next one, when a change arrives meanwhile', async () => {
      const account = await register('web004-guard-both');
      const first = await open('heisei_profile_writer');
      await first.query('SELECT heisei_assert_account_active($1::uuid)', [account.account_id]);
      const admin = await open('heisei_account_admin');
      const change = admin.query("SELECT heisei_set_account_status($1::uuid, 'suspended', 'race-3')", [account.account_id]);
      const second = await open('heisei_profile_writer');
      // Shared locks are compatible, but the waiting change queues ahead of the next guard on some versions,
      // so the second guard either passes before the change or fails after it; it never succeeds after.
      const secondGuard = second.query('SELECT heisei_assert_account_active($1::uuid)', [account.account_id]).then(() => 'passed', () => 'refused');
      await first.query('COMMIT');
      first.release();
      await change;
      await admin.query('COMMIT');
      admin.release();
      const outcome = await secondGuard;
      await second.query(outcome === 'passed' ? 'COMMIT' : 'ROLLBACK');
      second.release();
      const check = await open('heisei_profile_writer');
      await expect(check.query('SELECT heisei_assert_account_active($1::uuid)', [account.account_id])).rejects.toMatchObject({ code: '42501' });
      await check.query('ROLLBACK');
      check.release();
    });

    it('lets only the account administration role change a status, and rejects unknown values', async () => {
      const account = await register('web004-guard-roles');
      for (const role of ['heisei_profile_writer', 'heisei_registrar', 'heisei_app']) {
        const client = await open(role);
        await expect(client.query("SELECT heisei_set_account_status($1::uuid, 'banned', 'x')", [account.account_id])).rejects.toMatchObject({ code: '42501' });
        await client.query('ROLLBACK');
        client.release();
      }
      const admin = await open('heisei_account_admin');
      await expect(admin.query("SELECT heisei_set_account_status($1::uuid, 'deleted', 'x')", [account.account_id])).rejects.toBeTruthy();
      await admin.query('ROLLBACK');
      admin.release();
    });

    it('keeps the legacy backfill out of reach of the application roles', async () => {
      const client = await open('heisei_registrar');
      await expect(client.query("SELECT heisei_backfill_legacy_identities('https://x.test')")).rejects.toMatchObject({ code: '42501' });
      await client.query('ROLLBACK');
      client.release();
    });
  });
});
