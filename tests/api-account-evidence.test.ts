// WEB-004-B-R1: the API routes that record evidence, the age declaration and the revocation
// request. The registry is a stub: what these tests pin down is what the routes read (the verified
// claims only), what they refuse, and that no level or identity can come from the request.

import { describe, expect, it } from 'vitest';

import type { JwtClaims } from '../packages/auth/src/types.js';
import { EvidenceRejectedError, type AccountRegistry } from '../packages/database/src/index.js';
import { createApiApp } from '../apps/api/src/index.js';

const USER = '11111111-1111-4111-8111-111111111111';
const claimsFor = (extra: Partial<JwtClaims> = {}): JwtClaims => ({ iss: 'https://issuer.test', sub: 'subject-1', aud: 'a', exp: 4_000_000_000, iat: 1_800_000_100, authTime: 1_800_000_000, emailVerified: true, ...extra });

function build(registry: Partial<AccountRegistry>, claims: JwtClaims | null = claimsFor(), revocations?: { request: (id: string, at: Date) => Promise<unknown[]> }) {
  const app = createApiApp({
    auth: {
      verifier: { verify: async (token: string) => { if (!claims || token !== 'good') throw new Error('bad'); return claims; } },
      identityLoader: { load: async () => ({ userId: USER, authLevel: 1, membership: 'free', roles: ['member'], status: 'active' }) },
    },
    accountRegistry: { register: async () => ({ userId: USER, status: 'active', created: false }), ...registry } as AccountRegistry,
    ...(revocations ? { providerRevocations: revocations as never } : {}),
  });
  const call = (path: string, init: { method?: string; token?: string; body?: unknown } = {}) =>
    app.request(path, {
      method: init.method ?? 'POST',
      headers: { ...(init.token === undefined ? { authorization: 'Bearer good' } : init.token ? { authorization: `Bearer ${init.token}` } : {}), 'content-type': 'application/json' },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  return { call };
}

describe('POST /api/v1/account/evidence', () => {
  it('passes only the verified claims to the registry and ignores the request body', async () => {
    const seen: unknown[] = [];
    const { call } = build({ syncEvidence: async (...args) => { seen.push(args); return { userId: USER, authLevel: 1, applied: true }; } });
    const response = await call('/api/v1/account/evidence', { body: { authLevel: 4, emailVerified: false, issuer: 'https://evil.test', subject: 'someone-else' } });
    expect(response.status).toBe(200);
    expect(seen).toEqual([['https://issuer.test', 'subject-1', true, 1_800_000_100, 1_800_000_000]]);
    expect(await response.json()).toMatchObject({ data: { authLevel: 1, applied: true } });
  });

  it('needs a verified token that carries iat and auth_time', async () => {
    const registry = { syncEvidence: async () => ({ userId: USER, authLevel: 1, applied: true }) };
    expect((await build(registry).call('/api/v1/account/evidence', { token: '' })).status).toBe(401);
    expect((await build(registry).call('/api/v1/account/evidence', { token: 'forged' })).status).toBe(401);
    expect((await build(registry, claimsFor({ iat: undefined })).call('/api/v1/account/evidence')).status).toBe(401);
    expect((await build(registry, claimsFor({ authTime: undefined })).call('/api/v1/account/evidence')).status).toBe(401);
  });

  it('maps refusals to stable codes and database trouble to 503 without details', async () => {
    const refuse = (reason: 'identity_not_found' | 'account_not_active' | 'credential_revoked') => build({ syncEvidence: async () => { throw new EvidenceRejectedError(reason); } }).call('/api/v1/account/evidence');
    expect((await refuse('identity_not_found')).status).toBe(404);
    expect(await (await refuse('credential_revoked')).json()).toMatchObject({ error: { code: 'credential_revoked' } });
    expect((await refuse('account_not_active')).status).toBe(403);
    const down = await build({ syncEvidence: async () => { throw new Error('connection to 10.0.0.1 refused'); } }).call('/api/v1/account/evidence');
    expect(down.status).toBe(503);
    expect(JSON.stringify(await down.json())).not.toContain('10.0.0.1');
  });

  it('is unavailable when the registry cannot record evidence', async () => {
    expect((await build({}).call('/api/v1/account/evidence')).status).toBe(503);
  });
});

describe('POST /api/v1/account/age-declaration', () => {
  it('records a declaration for the authenticated account only', async () => {
    const seen: string[] = [];
    const { call } = build({ declareAge: async (id) => { seen.push(id); return 1; } });
    const response = await call('/api/v1/account/age-declaration', { body: { over18: true } });
    expect(response.status).toBe(200);
    expect(seen).toEqual([USER]);
    expect((await response.json() as { data: { authLevel: number } }).data.authLevel).toBe(1);
  });

  it('accepts exactly { over18: boolean } and records nothing for "no"', async () => {
    const seen: string[] = [];
    const { call } = build({ declareAge: async (id) => { seen.push(id); return 1; } });
    expect((await call('/api/v1/account/age-declaration', { body: { over18: true, authLevel: 4 } })).status).toBe(400);
    expect((await call('/api/v1/account/age-declaration', { body: { over18: 'yes' } })).status).toBe(400);
    expect((await call('/api/v1/account/age-declaration', { body: {} })).status).toBe(400);
    expect((await call('/api/v1/account/age-declaration', { body: { over18: false } })).status).toBe(422);
    expect((await call('/api/v1/account/age-declaration', { token: '' , body: { over18: true } })).status).toBe(401);
    expect(seen).toEqual([]);
  });

  it('reports a missing email verification as 403', async () => {
    const { call } = build({ declareAge: async () => { throw new EvidenceRejectedError('email_not_verified'); } });
    const response = await call('/api/v1/account/age-declaration', { body: { over18: true } });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: 'email_not_verified' } });
  });
});

describe('verification status and the revocation request', () => {
  it('returns the evidence of the authenticated account only', async () => {
    const asked: string[] = [];
    const { call } = build({ evidenceKinds: async (id) => { asked.push(id); return ['email_verified']; } });
    const response = await call('/api/v1/account/verification-status', { method: 'GET' });
    expect(await response.json()).toMatchObject({ data: { authLevel: 1, evidence: ['email_verified'] } });
    expect(asked).toEqual([USER]);
    expect((await call('/api/v1/account/verification-status?user=other', { method: 'GET', token: '' })).status).toBe(401);
  });

  it('records a revocation request for the authenticated account, never for a named one', async () => {
    const asked: Array<[string, Date]> = [];
    const { call } = build({}, claimsFor(), { request: async (id, at) => { asked.push([id, at]); return [{}, {}]; } });
    const response = await call('/api/v1/account/provider-revocation', { body: { userId: 'someone-else' } });
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ data: { recorded: 2 } });
    expect(asked).toHaveLength(1);
    expect(asked[0]![0]).toBe(USER);
    expect((await build({}).call('/api/v1/account/provider-revocation')).status).toBe(503);
    expect((await build({}, claimsFor(), { request: async () => { throw new Error('db'); } }).call('/api/v1/account/provider-revocation')).status).toBe(503);
  });
});
