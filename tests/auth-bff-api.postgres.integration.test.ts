// Contract test: BFF SessionService -> fake provider -> API (in process) -> isolated PostgreSQL.
// The fake provider signs real RS256 tokens; nothing contacts an external service.
import { execFileSync } from 'node:child_process';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApiAppWithDatabase } from '../apps/api/src/index.js';
import { createLocalTrustedPostgresExecutor } from '../packages/database/src/local-postgres-executor.js';
import type { TrustedPostgresExecutor } from '../packages/database/src/index.js';
import { apiAccountDirectory } from '../apps/web/lib/auth/api-accounts';
import { SessionService, AuthError } from '../apps/web/lib/auth/session-service';
import { createFakeProvider, FAKE_ISSUER } from '../apps/web/lib/auth/testing/fake-provider';
import { memoryStores } from '../apps/web/lib/auth/testing/memory-stores';

const container = process.env.HEISEI_LOCAL_PG_CONTAINER;
const databaseUrl = process.env.HEISEI_LOCAL_PG_URL;
const OTHER_ISSUER = 'https://other-provider.test';

function adminSql(sql: string): string {
  return execFileSync('docker', ['exec', '-i', container!, 'psql', '-h', '127.0.0.1', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'heisei_local'], { input: sql, encoding: 'utf8' }).trim();
}

const config = { idleMs: 7 * 86_400_000, absoluteMs: 30 * 86_400_000, challengeMs: 300_000, signInMaxAgeSeconds: 300 };

describe.skipIf(!container || !databaseUrl)('BFF -> API -> PostgreSQL identity contract (isolated database)', () => {
  let executor: TrustedPostgresExecutor;
  beforeAll(async () => {
    executor = await createLocalTrustedPostgresExecutor({ connectionString: databaseUrl, max: 6 });
  });
  afterAll(async () => {
    await (executor as { close?: () => Promise<void> }).close?.();
  });

  async function bff(issuer: string) {
    const fake = await createFakeProvider({ issuer });
    // One API per provider: its verifier trusts exactly one issuer.
    const api = createApiAppWithDatabase({ verifier: fake.verifier, executor });
    const accounts = apiAccountDirectory({ baseUrl: 'http://api.test', fetcher: (request) => Promise.resolve(api.fetch(request)) });
    const { namespaces } = memoryStores();
    const service = new SessionService(namespaces, fake.provider, accounts, config);
    const signIn = async (mode: 'login' | 'register', subject: string) => {
      const challenge = await service.issueChallenge();
      const token = await fake.issueToken(subject, { email_verified: true });
      return service.signIn(mode, { token }, challenge);
    };
    return { fake, api, service, signIn };
  }

  it('registers once and signs in with the mapped (issuer, subject)', async () => {
    const { service, signIn } = await bff(FAKE_ISSUER);
    const subject = `contract-${crypto.randomUUID()}`;
    const first = await signIn('register', subject);
    const again = await signIn('register', subject);
    const login = await signIn('login', subject);
    const accountIds = await Promise.all([first, again, login].map(async (id) => (await service.authenticate(id))?.accountId));
    expect(new Set(accountIds).size).toBe(1);
    expect(adminSql(`SELECT count(*) FROM auth_identities WHERE issuer = '${FAKE_ISSUER}' AND subject = '${subject}'`)).toBe('1');
  });

  it('refuses to register a subject already held under another issuer, without merging or taking it over', async () => {
    // Formal rule for this phase: profiles.auth_subject is unique on its own (migration 0000)
    // and the RLS policies of 0000/0004 key on it, so the same subject at a second issuer is
    // rejected rather than bound to the first account. See ADR-0005 "Identity uniqueness".
    const a = await bff(FAKE_ISSUER);
    const b = await bff(OTHER_ISSUER);
    const subject = `shared-${crypto.randomUUID()}`;
    const idA = await a.signIn('register', subject);
    const accountA = (await a.service.authenticate(idA))?.accountId;
    expect(accountA).toBeTruthy();
    await expect(b.signIn('register', subject)).rejects.toBeInstanceOf(Error);
    await expect(b.signIn('login', subject)).rejects.toMatchObject({ code: 'not_registered' });
    expect(adminSql(`SELECT count(*) FROM auth_identities WHERE subject = '${subject}'`)).toBe('1');
    expect(adminSql(`SELECT count(*) FROM profiles WHERE auth_subject = '${subject}'`)).toBe('1');
    expect((await a.service.authenticate(idA))?.accountId).toBe(accountA);
  });

  it('creates one account for concurrent registrations of the same identity', async () => {
    const { service, signIn } = await bff(FAKE_ISSUER);
    const subject = `race-${crypto.randomUUID()}`;
    const ids = await Promise.all(Array.from({ length: 6 }, () => signIn('register', subject)));
    const accounts = new Set(await Promise.all(ids.map(async (id) => (await service.authenticate(id))?.accountId)));
    expect(accounts.size).toBe(1);
    expect(adminSql(`SELECT count(*) FROM auth_identities WHERE subject = '${subject}'`)).toBe('1');
  });

  it('fails closed for a legacy profile that only has auth_subject and no issuer mapping', async () => {
    const legacySubject = `legacy-${crypto.randomUUID()}`;
    adminSql(`INSERT INTO profiles (id, username, display_name, auth_subject, auth_level) VALUES (gen_random_uuid(), 'legacy_${legacySubject.slice(-12).replace(/-/gu, '')}', 'legacy', '${legacySubject}', 1)`);
    const { signIn } = await bff(FAKE_ISSUER);
    // Login is not possible: the issuer of the legacy subject is unknown and is never assumed.
    await expect(signIn('login', legacySubject)).rejects.toMatchObject({ code: 'not_registered' });
    // Registration must not take over the subject either.
    await expect(signIn('register', legacySubject)).rejects.toBeInstanceOf(Error);
    expect(adminSql(`SELECT count(*) FROM auth_identities WHERE subject = '${legacySubject}'`)).toBe('0');
  });

  it('lets a legacy account in only through an explicit, operator-named issuer', async () => {
    const legacySubject = `legacy-map-${crypto.randomUUID()}`;
    // A legacy level-1 account carries its email evidence, as real level-1 rows do; the identity
    // loader refuses a level that its evidence does not support.
    adminSql(`WITH p AS (INSERT INTO profiles (id, username, display_name, auth_subject, auth_level) VALUES (gen_random_uuid(), 'legacy_${legacySubject.slice(-12).replace(/-/gu, '')}', 'legacy', '${legacySubject}', 1) RETURNING id) INSERT INTO user_verifications (user_id, kind, status, verified_at, verification_version) SELECT id, 'email_verified', 'verified', now(), 'legacy-test' FROM p`);
    const trusted = await bff(FAKE_ISSUER);
    const named = await bff(OTHER_ISSUER);
    await expect(trusted.signIn('login', legacySubject)).rejects.toMatchObject({ code: 'not_registered' });
    expect(Number(adminSql(`SELECT heisei_backfill_legacy_identities('${OTHER_ISSUER}')`))).toBeGreaterThanOrEqual(1);
    // Only the issuer the operator named matches; the other issuer still cannot enter.
    await expect(trusted.signIn('login', legacySubject)).rejects.toMatchObject({ code: 'not_registered' });
    const id = await named.signIn('login', legacySubject);
    expect((await named.service.authenticate(id))?.accountId).toBeTruthy();
    expect(() => adminSql("SELECT heisei_backfill_legacy_identities(' ')")).toThrow();
  });

  it('never merges accounts by email address', async () => {
    const { service, signIn } = await bff(FAKE_ISSUER);
    const idA = await signIn('register', `mail-a-${crypto.randomUUID()}`);
    const idB = await signIn('register', `mail-b-${crypto.randomUUID()}`);
    expect((await service.authenticate(idA))?.accountId).not.toBe((await service.authenticate(idB))?.accountId);
  });

  it('rejects registration without a verified token and ignores the request body', async () => {
    const { api, fake } = await bff(FAKE_ISSUER);
    const anonymous = await api.request('/api/v1/account/register', { method: 'POST' });
    expect(anonymous.status).toBe(401);
    const forged = await api.request('/api/v1/account/register', {
      method: 'POST',
      headers: { authorization: 'Bearer not.a.token', 'content-type': 'application/json' },
      body: JSON.stringify({ issuer: FAKE_ISSUER, subject: 'forged' }),
    });
    expect(forged.status).toBe(401);
    // A valid token with a body naming another identity registers the token's identity only.
    const subject = `body-${crypto.randomUUID()}`;
    const token = await fake.issueToken(subject);
    const response = await api.request('/api/v1/account/register', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ issuer: 'https://evil.test', subject: 'victim' }),
    });
    expect(response.status).toBe(201);
    expect(adminSql(`SELECT count(*) FROM auth_identities WHERE subject IN ('victim')`)).toBe('0');
    expect(adminSql(`SELECT count(*) FROM auth_identities WHERE subject = '${subject}' AND issuer = '${FAKE_ISSUER}'`)).toBe('1');
  });

  it('does not accept a token of another issuer or an access-token purpose', async () => {
    const trusted = await bff(FAKE_ISSUER);
    const foreign = await bff(OTHER_ISSUER);
    const foreignToken = await foreign.fake.issueToken(`x-${crypto.randomUUID()}`);
    const wrongIssuer = await trusted.api.request('/api/v1/account/register', { method: 'POST', headers: { authorization: `Bearer ${foreignToken}` } });
    expect(wrongIssuer.status).toBe(401);
    const accessToken = await trusted.fake.issueToken(`y-${crypto.randomUUID()}`, { token_use: 'access' });
    const wrongPurpose = await trusted.api.request('/api/v1/account/register', { method: 'POST', headers: { authorization: `Bearer ${accessToken}` } });
    expect(wrongPurpose.status).toBe(401);
  });

  it('keeps the mapping consistent when a suspended account tries to sign in', async () => {
    const { signIn, service } = await bff(FAKE_ISSUER);
    const subject = `susp-${crypto.randomUUID()}`;
    const id = await signIn('register', subject);
    const accountId = (await service.authenticate(id))!.accountId;
    adminSql(`SELECT heisei_set_account_status('${accountId}'::uuid, 'suspended', 'contract-test')`);
    await expect(signIn('login', subject)).rejects.toBeInstanceOf(AuthError);
  });
});
