import { describe, expect, it } from 'vitest';
import {
  AccessPolicyService,
  JwksJwtVerifier,
  type AuthIdentity,
  type JwtClaims,
} from '../packages/auth/src/index.js';
import { createApiApp } from '../apps/api/src/index.js';

const claims: JwtClaims = {
  sub: 'access-subject', iss: 'issuer', aud: 'audience', exp: Math.floor(Date.now() / 1000) + 300,
};
const identity: AuthIdentity = {
  userId: '00000000-0000-4000-8000-000000000001', authLevel: 2, membership: 'free', roles: ['member'], status: 'active',
};
// HEISEI-WEB-003 Phase 2: a real UUID, not the bare string 'target' the HTTP-level
// tests below used before the GET /api/v1/access route started normalizing/validating
// targetUserId (see apps/api/src/index.ts) -- that route now rejects a non-UUID
// targetUserId, so these fixtures must look like what the route actually
// receives in production.
const targetUserIdFixture = '00000000-0000-4000-8000-000000000002';

describe('AccessPolicyService', () => {
  const service = new AccessPolicyService();

  it('allows anonymous public reads but denies protected operations', () => {
    expect(service.decide({ context: null, operation: 'public_read' })).toMatchObject({ allowed: true, reason: 'allowed' });
    expect(service.decide({ context: null, operation: 'post' })).toMatchObject({ allowed: false, reason: 'unauthenticated' });
  });

  it.each([
    ['profile_draft', 1, true], ['post', 1, false], ['post', 2, true],
    ['direct_message', 2, false], ['direct_message', 3, true],
  ] as const)('applies level rule for %s at L%s', (operation, level, allowed) => {
    const result = service.decide({
      context: { claims, identity: { ...identity, authLevel: level } }, operation,
      targetUserId: operation === 'direct_message' && level >= 3 ? 'target' : undefined,
      blockRelation: operation === 'direct_message' && level >= 3 ? { blockedByActor: false, blockedByTarget: false } : undefined,
      relationshipApproved: operation === 'direct_message' && level >= 3 ? true : undefined,
      prerequisitesApproved: operation === 'direct_message' && level >= 3 ? true : undefined,
    });
    expect(result.allowed).toBe(allowed);
  });

  it.each(['ai_suspended', 'suspended', 'banned'] as const)('denies normal operations for %s', (status) => {
    expect(service.decide({ context: { claims, identity: { ...identity, status } }, operation: 'post' })).toMatchObject({ allowed: false, reason: 'account_not_active' });
    expect(service.decide({ context: { claims, identity: { ...identity, status } }, operation: 'appeal' })).toMatchObject({ allowed: true });
  });

  it('fails closed for missing block data and blocks either direction', () => {
    const context = { claims, identity: { ...identity, authLevel: 3 as const } };
    expect(service.decide({ context, operation: 'direct_message', targetUserId: 'target' })).toMatchObject({ allowed: false, reason: 'relationship_unavailable' });
    expect(service.decide({ context, operation: 'direct_message', targetUserId: 'target', blockRelation: { blockedByActor: true, blockedByTarget: false } })).toMatchObject({ allowed: false, reason: 'blocked' });
    expect(service.decide({ context, operation: 'direct_message', targetUserId: 'target', blockRelation: { blockedByActor: false, blockedByTarget: true } })).toMatchObject({ allowed: false, reason: 'blocked' });
  });

  it('requires role, official membership, and explicit server-side MFA', () => {
    const official = { claims, identity: { ...identity, authLevel: 4 as const, membership: 'official' as const, roles: ['community_moderator'] as const } };
    expect(service.decide({ context: official, operation: 'official_manage', approvedScope: true, prerequisitesApproved: true })).toMatchObject({ allowed: true });
    expect(service.decide({ context: { claims, identity: { ...identity, authLevel: 4, roles: ['member'] } }, operation: 'admin_manage', mfaVerified: true })).toMatchObject({ reason: 'role_required' });
    expect(service.decide({ context: { claims, identity: { ...identity, authLevel: 4, roles: ['admin'] } }, operation: 'admin_manage' })).toMatchObject({ reason: 'mfa_required' });
    expect(service.decide({ context: official, operation: 'official_manage', prerequisitesApproved: true })).toMatchObject({ reason: 'scope_required' });
    expect(service.decide({ context: official, operation: 'official_manage', approvedScope: true })).toMatchObject({ reason: 'approval_required' });
  });

  it('rejects unknown operations', () => {
    expect(service.decide({ context: null, operation: 'grant_admin' })).toMatchObject({ allowed: false, reason: 'invalid_operation' });
  });
});

describe('GET /api/v1/access', () => {
  it('returns anonymous public and denied protected decisions without a JWT', async () => {
    const app = createApiApp();
    const response = await app.request('/api/v1/access?operation=public_read');
    expect(response.status).toBe(200);
    expect((await response.json()).data.decision).toMatchObject({ allowed: true, reason: 'allowed' });
    const denied = await app.request('/api/v1/access?operation=post');
    expect((await denied.json()).data.decision).toMatchObject({ allowed: false, reason: 'unauthenticated' });
  });

  it('authenticates an optional JWT and fails closed when relation data is unavailable', async () => {
    const app = createApiApp({
      verifier: { verify: async (token) => token === 'valid' ? claims : { ...claims, sub: 'forged' } },
      identityLoader: { load: async (subject) => subject === claims.sub ? { ...identity, authLevel: 3 } : null },
    });
    const response = await app.request(`/api/v1/access?operation=direct_message&targetUserId=${targetUserIdFixture}`, { headers: { authorization: 'Bearer valid' } });
    expect(response.status).toBe(200);
    expect((await response.json()).data.decision).toMatchObject({ allowed: false, reason: 'relationship_unavailable' });
    expect((await app.request('/api/v1/access?operation=post', { headers: { authorization: 'Bearer forged' } })).status).toBe(401);
  });

  it.each([
    ['missing', undefined],
    ['basic', 'Basic token'],
    ['malformed-bearer', 'Bearer a b'],
  ])('rejects %s Authorization header', async (_name, authorization) => {
    const app = createApiApp({ verifier: { verify: async () => claims }, identityLoader: { load: async () => identity } });
    const response = await app.request('/api/v1/access?operation=post', authorization ? { headers: { authorization } } : undefined);
    expect(response.status).toBe(authorization ? 401 : 200);
    if (!authorization) expect((await response.json()).data.decision.reason).toBe('unauthenticated');
  });

  it('uses an actual RS256 JWT and trusted approvals for an access decision', async () => {
    const pair = await crypto.subtle.generateKey(
      { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
      true, ['sign', 'verify'],
    );
    const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
    const encode = (value: string | Uint8Array) => {
      const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value;
      let binary = '';
      for (const byte of bytes) binary += String.fromCharCode(byte);
      return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/u, '');
    };
    const header = encode(JSON.stringify({ alg: 'RS256', kid: 'access-key', typ: 'JWT' }));
    const payload = encode(JSON.stringify({ sub: claims.sub, iss: 'issuer', aud: 'audience', exp: Math.floor(Date.now() / 1000) + 300 }));
    const input = `${header}.${payload}`;
    const signature = await crypto.subtle.sign({ name: 'RSASSA-PKCS1-v1_5' }, pair.privateKey, new TextEncoder().encode(input));
    const token = `${input}.${encode(new Uint8Array(signature))}`;
    const app = createApiApp({
      verifier: new JwksJwtVerifier({ issuer: 'issuer', audience: 'audience', jwksUri: 'https://issuer.test/jwks', fetcher: async () => new Response(JSON.stringify({ keys: [{ ...jwk, kid: 'access-key', alg: 'RS256' }] })) }),
      identityLoader: { load: async () => ({ ...identity, authLevel: 3 }) },
      loadBlockRelation: async () => ({ blockedByActor: false, blockedByTarget: false }),
      approveRelationship: async () => true,
      approvePrerequisites: async () => true,
    });
    const response = await app.request(`/api/v1/access?operation=direct_message&targetUserId=${targetUserIdFixture}`, { headers: { authorization: `Bearer ${token}` } });
    expect(response.status).toBe(200);
    expect((await response.json()).data.decision).toMatchObject({ allowed: true, reason: 'allowed' });
  });

  it('normalizes a mixed-case targetUserId and rejects a malformed one (HEISEI-WEB-003)', async () => {
    const seenTargetIds: string[] = [];
    const app = createApiApp({
      verifier: { verify: async (token) => token === 'valid' ? { ...claims, sub: claims.sub } : { ...claims, sub: 'forged' } },
      identityLoader: { load: async (subject) => subject === claims.sub ? { ...identity, authLevel: 3 } : null },
      loadBlockRelation: async (_actor, target) => {
        seenTargetIds.push(target);
        return { blockedByActor: false, blockedByTarget: false };
      },
      approveRelationship: async () => true,
      approvePrerequisites: async () => true,
    });

    const mixedCase = targetUserIdFixture.replace('a', 'A');
    const mixedCaseResponse = await app.request(
      `/api/v1/access?operation=direct_message&targetUserId=${mixedCase}`,
      { headers: { authorization: 'Bearer valid' } },
    );
    expect(mixedCaseResponse.status).toBe(200);
    expect((await mixedCaseResponse.json()).data.decision).toMatchObject({ allowed: true, reason: 'allowed' });
    expect(seenTargetIds).toEqual([targetUserIdFixture]); // normalized to lowercase before reaching loadBlockRelation

  });

  const other = '00000000-0000-4000-8000-000000000003';
  const relationApp = (lookups: string[], blocked: string[] = []) => createApiApp({
    verifier: { verify: async () => claims },
    identityLoader: { load: async () => ({ ...identity, authLevel: 3 }) },
    loadBlockRelation: async (_actor, target) => {
      lookups.push(target);
      return { blockedByActor: false, blockedByTarget: blocked.includes(target) };
    },
    approveRelationship: async (_actor, target) => target === targetUserIdFixture,
    approvePrerequisites: async () => true,
  });
  const ask = async (target: ReturnType<typeof createApiApp>, query: string) => {
    const response = await target.request(`/api/v1/access?${query}`, { headers: { authorization: 'Bearer valid' } });
    return { status: response.status, body: await response.json() };
  };

  it.each([
    ['malformed', 'targetUserId=not-a-uuid'],
    ['empty', 'targetUserId='],
    ['padded', `targetUserId=%20${other}`],
    ['repeated', `targetUserId=${targetUserIdFixture}&targetUserId=${other}`],
    ['repeated identical', `targetUserId=${other}&targetUserId=${other}`],
  ])('returns 400 for a %s targetUserId without any lookup', async (_name, query) => {
    const lookups: string[] = [];
    for (const operation of ['operation=comment&', 'operation=direct_message&', '']) {
      const result = await ask(relationApp(lookups), `${operation}${query}`);
      expect(result.status).toBe(400);
      expect(result.body.error.code).toBe('invalid_request');
    }
    expect(lookups).toEqual([]);
  });

  it('denies a target-based operation when targetUserId is omitted', async () => {
    const lookups: string[] = [];
    const result = await ask(relationApp(lookups), 'operation=comment');
    expect(result.body.data.decision).toMatchObject({ allowed: false, reason: 'relationship_unavailable' });
    expect(lookups).toEqual([]);
  });

  it('answers the same for an unknown user as for an unrelated one', async () => {
    const unknown = '00000000-0000-4000-8000-0000000000ff';
    const app = relationApp([]);
    for (const operation of ['comment', 'direct_message']) {
      const [a, b] = [await ask(app, `operation=${operation}&targetUserId=${unknown}`), await ask(app, `operation=${operation}&targetUserId=${other}`)];
      expect(a.status).toBe(200);
      expect(a.body.data).toEqual(b.body.data);
    }
  });

  it('denies a blocked target and still consults the block relation for the actor itself', async () => {
    const lookups: string[] = [];
    const app = relationApp(lookups, [other, identity.userId]);
    for (const target of [other, identity.userId]) {
      const result = await ask(app, `operation=comment&targetUserId=${target}`);
      expect(result.body.data.decision).toMatchObject({ allowed: false, reason: 'blocked' });
    }
    expect(lookups).toEqual([other, identity.userId]);
  });

  it('returns all decisions when operation is omitted', async () => {
    const response = await createApiApp().request('/api/v1/access');
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.data.decisions.length).toBeGreaterThan(10);
  });
});
