// A fake authentication provider for tests and local development. It signs real
// RS256 tokens with a key generated at runtime and verifies them with the same
// verifier a real adapter would use. It contacts nothing.

import { JwksJwtVerifier } from '@heisei/auth/jwt';
import { AuthProviderError, type AuthProvider, type ExternalAccountState, type ProviderTokens, type RevocationScope, type SignInCredential } from '@heisei/auth/provider';

import type { Account, AccountDirectory, AccountStatusPort } from '../session-service';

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
          issuer, subject: claims.sub, authTime: claims.authTime,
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
    ...(options.revokeUser ? { revokeUser: async (subject: string) => { if (options.revokeUser === 'fail') throw new AuthProviderError('unavailable'); revokedUsers.push(subject); } } : {}),
  };

  return { provider, issueToken, states, revoked, revokedUsers, verifier };
}

export function memoryAccounts() {
  const byIdentity = new Map<string, Account>();
  const key = (identity: { issuer: string; subject: string }) => JSON.stringify([identity.issuer, identity.subject]);
  const directory: AccountDirectory = {
    async register(identity) {
      let account = byIdentity.get(key(identity));
      if (!account) {
        account = { id: crypto.randomUUID(), status: 'active' };
        byIdentity.set(key(identity), account);
      }
      return account;
    },
    async find(identity) { return byIdentity.get(key(identity)) ?? null; },
    async identitiesOf(accountId) {
      return [...byIdentity.entries()].filter(([, account]) => account.id === accountId).map(([id]) => { const [issuer, subject] = JSON.parse(id) as [string, string]; return { issuer, subject }; });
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
  return { directory, byIdentity, status };
}
