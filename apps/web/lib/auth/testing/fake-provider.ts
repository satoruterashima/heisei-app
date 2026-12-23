// A fake authentication provider for tests and local development. It signs real
// RS256 tokens with a key generated at runtime and verifies them with the same
// verifier a real adapter would use. It contacts nothing.

import { JwksJwtVerifier } from '@heisei/auth/jwt';
import { AuthProviderError, type AuthProvider, type ExternalAccountState, type ProviderTokens, type RevocationScope, type SignInCredential } from '@heisei/auth/provider';

import { highestLevelSupportedBy } from '@heisei/auth/auth-level';

import { AuthError, type Account, type AccountDirectory, type AccountStatusPort, type RevocationLedger } from '../session-service';

export const FAKE_ISSUER = 'https://fake-provider.test';
export const FAKE_AUDIENCE = 'heisei-test';
const KID = 'fake-key-1';

const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/u, '');
const json = (value: unknown) => encode(new TextEncoder().encode(JSON.stringify(value)));

export async function createFakeProvider(options: { now?: () => number; revocationScope?: RevocationScope; issuer?: string; revokeUser?: 'ok' | 'fail' } = {}) {
  const issuer = options.issuer ?? FAKE_ISSUER;
  const now = options.now ?? Date.now;
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true, ['sign', 'verify'],
  );
  const jwk = { ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid: KID, alg: 'RS256' };
  const verifier = new JwksJwtVerifier({
    issuer,
    audience: FAKE_AUDIENCE,
    jwksUri: `${issuer}/jwks`,
    requiredClaims: { token_use: 'id' },
    now,
    fetcher: async () => new Response(JSON.stringify({ keys: [jwk] })),
  });

  const issueToken = async (subject: string, claims: Record<string, unknown> = {}) => {
    const seconds = Math.floor(now() / 1000);
    const input = `${json({ alg: 'RS256', kid: KID, typ: 'JWT' })}.${json({
      iss: issuer, aud: FAKE_AUDIENCE, sub: subject, token_use: 'id',
      iat: seconds, auth_time: seconds, exp: seconds + 3600, jti: crypto.randomUUID(), ...claims,
    })}`;
    const signature = await crypto.subtle.sign({ name: 'RSASSA-PKCS1-v1_5' }, pair.privateKey, new TextEncoder().encode(input));
    return `${input}.${encode(new Uint8Array(signature))}`;
  };

  const states = new Map<string, ExternalAccountState>();
  const revoked: string[] = [];
  const revokedUsers: string[] = [];
  /** Every call of revokeUser, successful or not (a spy: proves whether the provider was really asked). */
  const revokeUserCalls: string[] = [];
  const tokensFor = async (subject: string, refreshSecret: string): Promise<ProviderTokens> => ({
    upstreamToken: await issueToken(subject),
    upstreamExpiresAt: Math.floor(now() / 1000) + 3600,
    purpose: 'identity',
    refreshSecret,
  });

  const provider: AuthProvider = {
    revocationScope: options.revocationScope ?? 'session',
    async verifySignIn({ token }: SignInCredential) {
      let claims;
      try {
        claims = await verifier.verify(token);
      } catch {
        throw new AuthProviderError('rejected');
      }
      if (claims.authTime === undefined) throw new AuthProviderError('rejected');
      return {
        identity: {
          issuer, subject: claims.sub, authTime: claims.authTime, ...(claims.iat === undefined ? {} : { issuedAt: claims.iat }),
          emailVerified: claims.emailVerified === true, phoneVerified: claims.phoneVerified === true,
        },
        tokens: {
          upstreamToken: token, upstreamExpiresAt: claims.exp, purpose: 'identity' as const,
          refreshSecret: `refresh:${claims.sub}:${crypto.randomUUID()}`,
        },
      };
    },
    async refresh(refreshSecret) {
      const [, subject] = refreshSecret.split(':');
      if (!subject || revoked.includes(refreshSecret)) throw new AuthProviderError('rejected');
      return tokensFor(subject, refreshSecret);
    },
    async revokeSession(refreshSecret) { revoked.push(refreshSecret); },
    async accountState(subject) { return states.get(subject) ?? 'active'; },
    ...(options.revokeUser ? { revokeUser: async (subject: string) => { revokeUserCalls.push(subject); if (options.revokeUser === 'fail') throw new AuthProviderError('unavailable'); revokedUsers.push(subject); } } : {}),
  };

  return { provider, issueToken, states, revoked, revokedUsers, revokeUserCalls, verifier };
}

type Evidence = { kinds: Set<string>; emailAt: number; level: number };

/** The subject and issuer of a token that was already verified; test fixtures only. */
function claimsOf(token: string): { iss: string; sub: string } {
  const payload = JSON.parse(atob(token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as { iss: string; sub: string };
  return { iss: payload.iss, sub: payload.sub };
}

/**
 * An in-memory account directory that follows the rules of migration 0010: the level is only ever
 * computed from evidence, newer evidence wins, and a credential older than a recorded revocation
 * boundary is refused. It is the test double for the database; the real rules are checked against
 * PostgreSQL in the integration tests.
 */
export function memoryAccounts(options: { failRevocationRequests?: () => boolean } = {}) {
  const byIdentity = new Map<string, Account>();
  const evidence = new Map<string, Evidence>();
  const boundaries = new Map<string, number>();
  const revocationRequests: string[] = [];
  const key = (identity: { issuer: string; subject: string }) => JSON.stringify([identity.issuer, identity.subject]);
  const evidenceOf = (accountId: string): Evidence => {
    let held = evidence.get(accountId);
    if (!held) evidence.set(accountId, (held = { kinds: new Set(), emailAt: 0, level: 0 }));
    return held;
  };
  const accountOf = (token: string) => {
    const { iss, sub } = claimsOf(token);
    return byIdentity.get(key({ issuer: iss, subject: sub }));
  };
  const recompute = (held: Evidence, raise: boolean) => {
    const supported = highestLevelSupportedBy(held.kinds);
    held.level = raise ? Math.max(held.level, supported) : Math.min(held.level, supported);
  };
  const directory: AccountDirectory = {
    async register(identity) {
      let account = byIdentity.get(key(identity));
      if (!account) {
        account = { id: crypto.randomUUID(), status: 'active' };
        byIdentity.set(key(identity), account);
        const held = evidenceOf(account.id);
        if (identity.emailVerified) {
          held.kinds.add('email_verified');
          held.emailAt = identity.issuedAt ?? identity.authTime;
          recompute(held, true);
        }
      }
      return account;
    },
    async find(identity) { return byIdentity.get(key(identity)) ?? null; },
    async identitiesOf(accountId) {
      return [...byIdentity.entries()].filter(([, account]) => account.id === accountId).map(([id]) => { const [issuer, subject] = JSON.parse(id) as [string, string]; return { issuer, subject }; });
    },
    async syncEvidence(identity) {
      const account = byIdentity.get(key(identity));
      if (!account) throw new AuthError('not_registered');
      if (account.status !== 'active') throw new AuthError('account_not_active');
      const boundary = boundaries.get(key(identity));
      if (boundary !== undefined && identity.authTime <= Math.floor(boundary / 1000)) throw new AuthError('reauthentication_required');
      const held = evidenceOf(account.id);
      const at = identity.issuedAt ?? identity.authTime;
      if (held.emailAt && at <= held.emailAt) return;
      held.emailAt = at;
      if (identity.emailVerified) {
        held.kinds.add('email_verified');
        recompute(held, true);
      } else {
        held.kinds.delete('email_verified');
        recompute(held, false);
      }
    },
    async declareAge(token) {
      const account = accountOf(token);
      if (!account || account.status !== 'active') throw new AuthError('unauthenticated');
      const held = evidenceOf(account.id);
      if (!held.kinds.has('email_verified')) throw new AuthError('email_not_verified');
      held.kinds.add('age_self_declared');
      recompute(held, true);
      return { authLevel: held.level };
    },
    async status(token) {
      const account = accountOf(token);
      if (!account) throw new AuthError('unauthenticated');
      const held = evidenceOf(account.id);
      return { authLevel: held.level, evidence: [...held.kinds].sort() };
    },
    async requestRevocation(token, atMs) {
      if (options.failRevocationRequests?.()) throw new Error('revocation_unavailable');
      const account = accountOf(token);
      if (!account) throw new Error('revocation_unavailable');
      revocationRequests.push(account.id);
      for (const [id, owner] of byIdentity.entries()) if (owner.id === account.id) boundaries.set(id, atMs);
    },
  };
  const status: AccountStatusPort = {
    async setStatus(accountId, next) {
      for (const account of byIdentity.values()) {
        if (account.id === accountId) {
          account.status = next;
          return true;
        }
      }
      return false;
    },
  };
  /** Marks an identity's evidence as phone-verified and recomputes the level (what heisei_claim_phone does). */
  const grantEvidence = (accountId: string, kind: string) => {
    const held = evidenceOf(accountId);
    held.kinds.add(kind);
    recompute(held, true);
  };
  return { directory, byIdentity, status, evidence, boundaries, revocationRequests, grantEvidence };
}

const LEASE_MS = 60_000;
const lostLease = () => Object.assign(new Error('lease_lost'), { name: 'LeaseLostError' });

/**
 * In-memory revocation ledger with the semantics of provider_revocations (migrations 0010 and 0011):
 * leases with a fencing token, a newer request ends the lease in flight, completion needs the current
 * token and a live lease, and a failure backs off. The real rules are checked against PostgreSQL.
 */
export function memoryRevocationLedger(accounts: ReturnType<typeof memoryAccounts>, now: () => number = Date.now) {
  type Row = { issuer: string; subject: string; requested: number; completed: number; failures: number; attempts: number; nextAttemptAt: number; leaseUntil: number; attemptId: string | null };
  const rows = new Map<string, Row>();
  let counter = 0;
  const token = () => `attempt-${(counter += 1)}`;
  const toWork = (row: Row, attemptId: string | null) => ({ issuer: row.issuer, subject: row.subject, boundary: new Date(row.requested), attemptId });
  const pendingRow = (row: Row) => row.completed < row.requested;
  const doRequest = async (accountId: string, boundary: Date, takeLease: boolean) => {
      const works = [];
      for (const [id, account] of accounts.byIdentity.entries()) {
        if (account.id !== accountId) continue;
        const [issuer, subject] = JSON.parse(id) as [string, string];
        const row = rows.get(id) ?? { issuer, subject, requested: 0, completed: 0, failures: 0, attempts: 0, nextAttemptAt: 0, leaseUntil: 0, attemptId: null };
        const newer = boundary.getTime() > row.requested;
        row.requested = Math.max(row.requested, boundary.getTime());
        if (newer) { row.attempts = 0; row.nextAttemptAt = now(); }
        const free = row.leaseUntil <= now();
        let mine: string | null = null;
        if (takeLease && (newer || free)) { mine = token(); row.attemptId = mine; row.leaseUntil = now() + LEASE_MS; }
        else if (newer) { row.attemptId = null; row.leaseUntil = 0; }
        rows.set(id, row);
        accounts.boundaries.set(id, row.requested);
        works.push(toWork(row, mine));
      }
      return works;
  };
  const ledger: RevocationLedger & {
    rows: Map<string, Row>;
    pending(): Row[];
    claimPending(limit: number): Promise<Array<{ issuer: string; subject: string; boundary: Date; attemptId: string | null }>>;
    requestRecordOnly(accountId: string, boundary: Date): Promise<Array<{ issuer: string; subject: string; boundary: Date; attemptId: string | null }>>;
  } = {
    rows,
    pending: () => [...rows.values()].filter(pendingRow),
    request: (accountId, boundary) => doRequest(accountId, boundary, true),
    requestRecordOnly: (accountId, boundary) => doRequest(accountId, boundary, false),
    async claimPending(limit) {
      const out = [];
      for (const row of rows.values()) {
        if (out.length >= limit) break;
        if (!pendingRow(row) || row.nextAttemptAt > now() || row.leaseUntil > now()) continue;
        row.attempts += 1;
        row.attemptId = token();
        row.leaseUntil = now() + LEASE_MS;
        out.push(toWork(row, row.attemptId));
      }
      return out;
    },
    async complete(work) {
      const row = rows.get(JSON.stringify([work.issuer, work.subject]));
      if (!row || !work.attemptId || row.attemptId !== work.attemptId || row.leaseUntil <= now()) throw lostLease();
      row.completed = Math.max(row.completed, Math.min(work.boundary.getTime(), row.requested));
      row.leaseUntil = 0;
      row.attemptId = null;
      if (!pendingRow(row)) row.attempts = 0;
      return !pendingRow(row);
    },
    async fail(work) {
      const row = rows.get(JSON.stringify([work.issuer, work.subject]));
      if (!row || !work.attemptId || row.attemptId !== work.attemptId) throw lostLease();
      row.failures += 1;
      row.leaseUntil = 0;
      row.attemptId = null;
      row.nextAttemptAt = now() + Math.min(3_600_000, 10_000 * 2 ** (Math.min(Math.max(row.attempts, 1), 10) - 1));
    },
  };
  return ledger;
}
