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
});
