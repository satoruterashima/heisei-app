// WEB-004-B-R1: migration 0010 against an isolated PostgreSQL (CI or a local disposable container).
// Skipped (and reported as skipped by run_real) when no isolated database is configured.

import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

import { afterAll, describe, expect, it } from 'vitest';

import { phoneDigests } from '../packages/auth/src/phone-identity.js';

const container = process.env.HEISEI_LOCAL_PG_CONTAINER;
const databaseUrl = process.env.HEISEI_LOCAL_PG_URL;

type Client = { query(sql: string, values?: unknown[]): Promise<{ rows: unknown[] }>; release(destroy?: boolean): void };
type PoolLike = { connect(): Promise<Client>; end(): Promise<void> };
const { Pool } = createRequire(new URL('../packages/database/package.json', import.meta.url))('pg') as {
  Pool: new (config: { connectionString?: string; max: number }) => PoolLike;
};

const ISSUER = 'https://fake-provider.test';
const unique = () => randomUUID().slice(0, 8);
const key = { version: 'v1', secret: new Uint8Array(32).fill(7) };
// Evidence and credential times are relative to "an hour ago": always in the past, never in the future.
const base = Date.now() - 3_600_000;
const at = (offsetSeconds: number) => new Date(base + offsetSeconds * 1000).toISOString();

function adminSql(sql: string): string {
  return execFileSync('docker', ['exec', '-i', container!, 'psql', '-h', '127.0.0.1', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'heisei_local'], { input: sql, encoding: 'utf8' }).trim();
}

describe.skipIf(!container || !databaseUrl)('authentication evidence and provider revocation (migration 0010, isolated PostgreSQL)', () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 8 });
  afterAll(() => pool.end());

  async function as<T>(role: string, sql: string, values: unknown[] = []): Promise<T[]> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL ROLE ${role}`);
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
  const registrar = <T>(sql: string, values: unknown[] = []) => as<T>('heisei_registrar', sql, values);
  const admin = <T>(sql: string, values: unknown[] = []) => as<T>('heisei_account_admin', sql, values);

  const register = async (subject: string, emailVerified = false, issuer = ISSUER) =>
    (await registrar<{ account_id: string }>('SELECT * FROM heisei_register_account($1, $2, $3)', [issuer, subject, emailVerified]))[0]!.account_id;
  const sync = async (subject: string, verified: boolean, evidenceOffset: number, authOffset = evidenceOffset, issuer = ISSUER) =>
    (await registrar<{ account_id: string; auth_level: number; applied: boolean }>(
      'SELECT * FROM heisei_sync_identity_evidence($1, $2, $3, $4::timestamptz, $5::timestamptz)', [issuer, subject, verified, at(evidenceOffset), at(authOffset)],
    ))[0]!;
  const level = (accountId: string) => Number(adminSql(`SELECT auth_level FROM profiles WHERE id = '${accountId}'`));
  const rows = (accountId: string, kind: string) => adminSql(`SELECT status || ':' || coalesce(evidence_at::text, '-') FROM user_verifications WHERE user_id = '${accountId}' AND kind = '${kind}' ORDER BY created_at, status`).split('\n').filter(Boolean);

  it('raises the level to 1 from verified email evidence, once, and audits it', async () => {
    const subject = `ev-${unique()}`;
    const id = await register(subject, false);
    expect(level(id)).toBe(0);
    const first = await sync(subject, true, 10);
    expect(first).toMatchObject({ account_id: id, auth_level: 1, applied: true });
    expect(level(id)).toBe(1);
    expect(Number(adminSql(`SELECT count(*) FROM audit_logs WHERE target_user_id = '${id}' AND action = 'account.email_verified'`))).toBe(1);
    // The same evidence again, and an older one: nothing changes.
    expect((await sync(subject, true, 10)).applied).toBe(false);
    expect((await sync(subject, true, 5)).applied).toBe(false);
    expect(rows(id, 'email_verified')).toHaveLength(1);
    expect(Number(adminSql(`SELECT count(*) FROM audit_logs WHERE target_user_id = '${id}' AND action = 'account.email_verified'`))).toBe(1);
  });

  it('lowers the level when the mailbox is no longer verified and keeps the older "verified" from coming back', async () => {
    const subject = `ev-${unique()}`;
    const id = await register(subject, true);
    await sync(subject, true, 10);
    expect(level(id)).toBe(1);
    expect(await sync(subject, false, 30)).toMatchObject({ auth_level: 0, applied: true });
    expect(level(id)).toBe(0);
    expect((await sync(subject, true, 20)).applied).toBe(false); // older than the revocation
    expect(level(id)).toBe(0);
    expect(await sync(subject, true, 40)).toMatchObject({ auth_level: 1, applied: true });
    expect(level(id)).toBe(1);
    // One verified row at most at any time (the partial unique index), the old one stays as revoked.
    expect(Number(adminSql(`SELECT count(*) FROM user_verifications WHERE user_id = '${id}' AND kind = 'email_verified' AND status = 'verified'`))).toBe(1);
  });

  it('never accepts evidence for an unknown identity, another issuer, or from the future', async () => {
    const subject = `ev-${unique()}`;
    const id = await register(subject, false);
    await expect(sync(`nobody-${unique()}`, true, 10)).rejects.toThrow(/identity_not_found/);
    await expect(sync(subject, true, 10, 10, 'https://other-provider.test')).rejects.toThrow(/identity_not_found/);
    await expect(registrar('SELECT * FROM heisei_sync_identity_evidence($1, $2, $3, now() + interval \'1 hour\', now())', [ISSUER, subject, true])).rejects.toThrow(/invalid_evidence/);
    await expect(registrar('SELECT * FROM heisei_sync_identity_evidence($1, $2, NULL, now(), now())', [ISSUER, subject])).rejects.toThrow(/invalid_evidence/);
    expect(level(id)).toBe(0);
  });

  it('does not touch another account when the evidence names one account', async () => {
    const a = `ev-${unique()}`;
    const b = `ev-${unique()}`;
    const idA = await register(a, false);
    const idB = await register(b, false);
    await sync(a, true, 10);
    expect(level(idA)).toBe(1);
    expect(level(idB)).toBe(0);
    expect(rows(idB, 'email_verified')).toHaveLength(0);
  });

  it('refuses evidence and declarations for a suspended account and leaves everything as it was', async () => {
    const subject = `ev-${unique()}`;
    const id = await register(subject, false);
    await admin('SELECT heisei_set_account_status($1::uuid, $2, $3)', [id, 'suspended', 'req-evidence']);
    await expect(sync(subject, true, 10)).rejects.toThrow(/account_not_active/);
    await expect(registrar('SELECT heisei_declare_age($1::uuid)', [id])).rejects.toThrow(/account_not_active/);
    expect(level(id)).toBe(0);
    expect(rows(id, 'email_verified')).toHaveLength(0);
  });

  it('computes levels from evidence only: the age declaration and the phone never reach level 3 or 4', async () => {
    const subject = `ev-${unique()}`;
    const id = await register(subject, false);
    await expect(registrar('SELECT heisei_declare_age($1::uuid)', [id])).rejects.toThrow(/email_not_verified/);
    // A phone number alone gives evidence but no level: level 2 also needs email and the declaration.
    await registrar('SELECT heisei_claim_phone($1::uuid, $2::jsonb)', [id, JSON.stringify(await phoneDigests(`+81${randomUUID().replace(/\D/g, '').padEnd(10, '7').slice(0, 10)}`, [key]))]);
    expect(level(id)).toBe(0);
    await sync(subject, true, 10);
    expect(level(id)).toBe(1);
    expect((await registrar<{ heisei_declare_age: number }>('SELECT heisei_declare_age($1::uuid)', [id]))[0]!.heisei_declare_age).toBe(2);
    expect((await registrar<{ heisei_declare_age: number }>('SELECT heisei_declare_age($1::uuid)', [id]))[0]!.heisei_declare_age).toBe(2); // idempotent
    expect(rows(id, 'age_self_declared')).toHaveLength(1);
    expect(adminSql(`SELECT count(*) FROM user_verifications WHERE user_id = '${id}' AND kind IN ('age_verified','identity_verified')`)).toBe('0');
    expect(level(id)).toBe(2);
    // The mailbox stops being verified: level 2 can no longer be held.
    await sync(subject, false, 50);
    expect(level(id)).toBe(0);
  });

  it('keeps every write of evidence atomic: a transaction that fails afterwards leaves no trace', async () => {
    const subject = `ev-${unique()}`;
    const id = await register(subject, false);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE heisei_registrar');
      await client.query('SELECT * FROM heisei_sync_identity_evidence($1, $2, true, $3::timestamptz, $3::timestamptz)', [ISSUER, subject, at(10)]);
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
    expect(level(id)).toBe(0);
    expect(rows(id, 'email_verified')).toHaveLength(0);
  });

  it('settles concurrent evidence by time, not by arrival order', async () => {
    const subject = `ev-${unique()}`;
    const id = await register(subject, false);
    const plan: Array<[boolean, number]> = [[true, 10], [false, 20], [true, 30], [false, 40], [true, 50], [false, 60]];
    await Promise.all(plan.map(([verified, offset]) => sync(subject, verified, offset).catch(() => undefined)));
    // Whatever the order of arrival, the newest evidence (60: not verified) decides.
    expect(level(id)).toBe(0);
    expect(Number(adminSql(`SELECT count(*) FROM user_verifications WHERE user_id = '${id}' AND kind = 'email_verified' AND status = 'verified'`))).toBe(0);
    expect(adminSql(`SELECT max(evidence_at) = '${at(60)}'::timestamptz FROM user_verifications WHERE user_id = '${id}' AND kind = 'email_verified'`)).toBe('t');
  });

  it('refuses a credential older than a recorded provider revocation, and accepts a newer one', async () => {
    const subject = `ev-${unique()}`;
    const id = await register(subject, false);
    const boundary = new Date(base + 100_000);
    const works = await admin<{ issuer: string; subject: string }>('SELECT * FROM heisei_request_provider_revocation($1::uuid, $2::timestamptz)', [id, boundary.toISOString()]);
    expect(works).toEqual([expect.objectContaining({ issuer: ISSUER, subject })]);
    await expect(sync(subject, true, 150, 99)).rejects.toThrow(/credential_revoked/);
    await expect(sync(subject, true, 150, 100)).rejects.toThrow(/credential_revoked/); // same second: cannot be told apart, refused
    expect((await sync(subject, true, 150, 101)).applied).toBe(true);
    expect(level(id)).toBe(1);
  });

  it('rejects a revocation request dated in the future or for nobody', async () => {
    const id = await register(`ev-${unique()}`, false);
    await expect(admin('SELECT * FROM heisei_request_provider_revocation($1::uuid, now() + interval \'1 hour\')', [id])).rejects.toThrow(/invalid_revocation/);
    expect(await admin('SELECT * FROM heisei_request_provider_revocation($1::uuid, now())', [randomUUID()])).toEqual([]);
  });

  it('keeps the revocation ledger durable, leased, retried with a delay, and never closed by an older request', async () => {
    const subject = `ev-${unique()}`;
    const id = await register(subject, false);
    const older = new Date(base + 200_000).toISOString();
    const newer = new Date(base + 300_000).toISOString();
    await admin('SELECT * FROM heisei_request_provider_revocation($1::uuid, $2::timestamptz)', [id, older]);
    // Two workers claim at once: exactly one gets this identity.
    const claims = await Promise.all([
      admin<{ subject: string }>('SELECT * FROM heisei_claim_provider_revocations(50)'),
      admin<{ subject: string }>('SELECT * FROM heisei_claim_provider_revocations(50)'),
    ]);
    expect(claims.flat().filter((row) => row.subject === subject)).toHaveLength(1);
    expect((await admin<{ subject: string }>('SELECT * FROM heisei_claim_provider_revocations(50)')).filter((row) => row.subject === subject)).toHaveLength(0); // leased
    // A failure delays the next offer.
    await admin('SELECT heisei_fail_provider_revocation($1, $2)', [ISSUER, subject]);
    expect((await admin<{ subject: string }>('SELECT * FROM heisei_claim_provider_revocations(50)')).filter((row) => row.subject === subject)).toHaveLength(0);
    expect(adminSql(`SELECT next_attempt_at > now() FROM provider_revocations WHERE subject = '${subject}'`)).toBe('t');
    // A newer request arrives while the older one is in flight; completing the older one must not close it.
    await admin('SELECT * FROM heisei_request_provider_revocation($1::uuid, $2::timestamptz)', [id, newer]);
    expect((await admin<{ heisei_complete_provider_revocation: boolean }>('SELECT heisei_complete_provider_revocation($1, $2, $3::timestamptz)', [ISSUER, subject, older]))[0]!.heisei_complete_provider_revocation).toBe(false);
    expect(adminSql(`SELECT requested_boundary = '${newer}'::timestamptz AND completed_boundary = '${older}'::timestamptz FROM provider_revocations WHERE subject = '${subject}'`)).toBe('t');
    expect((await admin<{ heisei_complete_provider_revocation: boolean }>('SELECT heisei_complete_provider_revocation($1, $2, $3::timestamptz)', [ISSUER, subject, newer]))[0]!.heisei_complete_provider_revocation).toBe(true);
    expect((await admin<{ subject: string }>('SELECT * FROM heisei_claim_provider_revocations(50)')).filter((row) => row.subject === subject)).toHaveLength(0);
    // An older request after a newer one never lowers the boundary.
    await admin('SELECT * FROM heisei_request_provider_revocation($1::uuid, $2::timestamptz)', [id, older]);
    expect(adminSql(`SELECT requested_boundary = '${newer}'::timestamptz FROM provider_revocations WHERE subject = '${subject}'`)).toBe('t');
    // The ledger holds no secret: its columns are fixed.
    expect(adminSql("SELECT string_agg(column_name, ',' ORDER BY ordinal_position) FROM information_schema.columns WHERE table_name = 'provider_revocations'")).toBe(
      'issuer,subject,user_id,requested_boundary,completed_boundary,attempts,next_attempt_at,lease_until,last_attempt_at,created_at,updated_at');
  });

  it('keeps the new tables and functions out of reach of the application roles', async () => {
    await expect(as('heisei_app', 'SELECT * FROM provider_revocations')).rejects.toThrow(/permission denied/);
    await expect(as('heisei_app', 'SELECT heisei_supported_level($1::uuid)', [randomUUID()])).rejects.toThrow(/permission denied/);
    await expect(as('heisei_app', 'SELECT * FROM heisei_sync_identity_evidence($1, $2, true, now(), now())', [ISSUER, 'x'])).rejects.toThrow(/permission denied/);
    await expect(registrar('SELECT * FROM heisei_claim_provider_revocations(1)')).rejects.toThrow(/permission denied/);
    await expect(admin('SELECT * FROM heisei_sync_identity_evidence($1, $2, true, now(), now())', [ISSUER, 'x'])).rejects.toThrow(/permission denied/);
  });
});
