// Firebase Authentication / Identity Platform adapter (WEB-004-B).
//
// Only web-standard APIs are used (fetch, Web Crypto), so it runs on Cloudflare Workers.
// Nothing here talks to Firebase unless the caller passes the real `fetch`: tests pass a
// fake. The only hosts this module can reach are the two constants below; no URL comes
// from configuration or from a token.
//
// What the adapter proves: who signed in (issuer, subject), when, and which of email and
// phone the provider has verified. It never raises an authorization level.

import { JwksJwtVerifier, JwtVerificationError } from './jwt.js';
import {
  AuthProviderError,
  type AuthProvider,
  type ExternalAccountState,
  type ExternalIdentity,
  type ProviderSession,
  type ProviderTokens,
  type SignInCredential,
} from './provider.js';

/** Public signing keys of Firebase ID tokens, in JWK form. Fixed on purpose. */
export const FIREBASE_JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
/** Exchanges a refresh token for a new ID token. Fixed on purpose. */
export const FIREBASE_TOKEN_URL = 'https://securetoken.googleapis.com/v1/token';

const PROJECT_ID = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/u;
// The web API key is a public identifier, not a secret, but it is still not logged or echoed.
const API_KEY = /^[A-Za-z0-9_-]{20,80}$/u;
const MAX_SUBJECT_LENGTH = 128;
const CLOCK_SKEW_SECONDS = 60;
/** Refresh answers that mean "this credential is finished", as opposed to "try again later". */
const FINAL_REFRESH_ERRORS = new Set([
  'TOKEN_EXPIRED', 'USER_DISABLED', 'USER_NOT_FOUND', 'INVALID_REFRESH_TOKEN', 'INVALID_GRANT_TYPE', 'MISSING_REFRESH_TOKEN', 'CREDENTIAL_MISMATCH',
]);

/**
 * Calls that need administrator credentials (a service account). They are a port because
 * holding those credentials is a separate approval; without one, account state is not
 * looked up and a user-wide revocation is not possible.
 */
export interface FirebaseAdminPort {
  /** `null` when the user no longer exists. */
  lookup(uid: string): Promise<{ disabled: boolean } | null>;
  /** Invalidates every refresh token of the user. Idempotent. */
  revokeRefreshTokens(uid: string): Promise<void>;
}

export type FirebaseAuthOptions = {
  projectId: string;
  /** The Firebase web API key; needed only to refresh tokens. */
  webApiKey?: string;
  /** Sign-in methods HEISEI accepts. Defaults to email and password only. */
  allowedSignInProviders?: readonly string[];
  admin?: FirebaseAdminPort;
  fetcher?: typeof fetch;
  now?: () => number;
  requestTimeoutMs?: number;
  cacheMaxAgeMs?: number;
};

export const FIREBASE_IDENTITY_TOOLKIT_URL = 'https://identitytoolkit.googleapis.com/v1/accounts';

export const firebaseIssuer = (projectId: string) => `https://securetoken.google.com/${projectId}`;

type TokenResponse = { id_token?: unknown; refresh_token?: unknown; user_id?: unknown; error?: { message?: unknown } };
type FirebaseClaim = { sign_in_provider?: unknown };

export function createFirebaseAuthProvider(options: FirebaseAuthOptions): AuthProvider & { readonly issuer: string; verifyIdToken(token: string): Promise<ExternalIdentity & { expiresAt: number }> } {
  const { projectId } = options;
  if (!PROJECT_ID.test(projectId)) throw new Error('Invalid Firebase project id');
  if (options.webApiKey !== undefined && !API_KEY.test(options.webApiKey)) throw new Error('Invalid Firebase web API key');
  const allowed = new Set(options.allowedSignInProviders ?? ['password']);
  if (allowed.size === 0 || allowed.has('anonymous')) throw new Error('Anonymous sign-in must not be allowed');
  const fetcher = options.fetcher ?? fetch;
  const now = options.now ?? (() => Date.now());
  const timeout = options.requestTimeoutMs ?? 5000;
  const issuer = firebaseIssuer(projectId);

  const verifier = new JwksJwtVerifier({
    issuer,
    audience: projectId,
    jwksUri: FIREBASE_JWKS_URL,
    extraClaims: ['firebase'],
    phoneNumberImpliesVerified: true,
    fetcher: ((input: Parameters<typeof fetch>[0]) => fetcher(input, { signal: AbortSignal.timeout(timeout) })) as typeof fetch,
    now,
    ...(options.cacheMaxAgeMs === undefined ? {} : { cacheMaxAgeMs: options.cacheMaxAgeMs }),
  });

  async function verifyIdToken(token: string) {
    let claims;
    try {
      claims = await verifier.verify(token);
    } catch (error) {
      // Only a failure to obtain keys is "try again later"; everything else is a bad credential.
      throw new AuthProviderError(error instanceof JwtVerificationError && error.reason === 'jwks_unavailable' ? 'unavailable' : 'rejected');
    }
    const seconds = now() / 1000;
    const signInProvider = (claims.extra?.firebase as FirebaseClaim | undefined)?.sign_in_provider;
    if (
      claims.sub.length > MAX_SUBJECT_LENGTH || claims.sub.trim() !== claims.sub ||
      claims.authTime === undefined || claims.authTime <= 0 || claims.authTime > seconds + CLOCK_SKEW_SECONDS ||
      (claims.iat !== undefined && claims.authTime > claims.iat + CLOCK_SKEW_SECONDS) ||
      typeof signInProvider !== 'string' || !allowed.has(signInProvider)
    ) throw new AuthProviderError('rejected');
    return {
      issuer,
      subject: claims.sub,
      authTime: claims.authTime,
      ...(claims.iat === undefined ? {} : { issuedAt: claims.iat }),
      emailVerified: claims.emailVerified === true,
      phoneVerified: claims.phoneVerified === true,
      expiresAt: claims.exp,
    };
  }

  async function refreshTokens(refreshSecret: string): Promise<ProviderTokens> {
    if (!options.webApiKey || !refreshSecret || refreshSecret.length > 8192) throw new AuthProviderError(refreshSecret ? 'unavailable' : 'rejected');
    let response: Response;
    try {
      response = await fetcher(`${FIREBASE_TOKEN_URL}?key=${options.webApiKey}`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshSecret }).toString(),
        signal: AbortSignal.timeout(timeout),
      });
    } catch {
      throw new AuthProviderError('unavailable');
    }
    let body: TokenResponse | null = null;
    try {
      body = (await response.json()) as TokenResponse | null;
    } catch {
      body = null;
    }
    if (!response.ok) {
      const reason = typeof body?.error?.message === 'string' ? body.error.message.split(' ')[0] : undefined;
      throw new AuthProviderError(response.status === 400 && reason !== undefined && FINAL_REFRESH_ERRORS.has(reason) ? 'rejected' : 'unavailable');
    }
    if (!body || typeof body.id_token !== 'string' || typeof body.user_id !== 'string') throw new AuthProviderError('unavailable');
    const verified = await verifyIdToken(body.id_token);
    // The refreshed token must belong to the user the refresh token was issued to.
    if (verified.subject !== body.user_id) throw new AuthProviderError('rejected');
    return {
      upstreamToken: body.id_token,
      upstreamExpiresAt: verified.expiresAt,
      purpose: 'identity',
      refreshSecret: typeof body.refresh_token === 'string' && body.refresh_token ? body.refresh_token : refreshSecret,
    };
  }

  // Fixed endpoint, fixed method names: nothing in a request or a token can choose the URL.
  async function sendOobCode(body: Record<string, string>): Promise<void> {
    if (!options.webApiKey) throw new AuthProviderError('unavailable');
    let response: Response;
    try {
      response = await fetcher(`${FIREBASE_IDENTITY_TOOLKIT_URL}:sendOobCode?key=${options.webApiKey}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeout),
      });
    } catch {
      throw new AuthProviderError('unavailable');
    }
    if (response.ok) return;
    const reason = await response.json().then((value: unknown) => { const parsed = value as { error?: { message?: unknown } } | null; return typeof parsed?.error?.message === 'string' ? parsed.error.message.split(' ')[0] : undefined; }).catch(() => undefined);
    // A bad token is final; a quota, a rate limit or an outage is "try later".
    throw new AuthProviderError(response.status === 400 && (reason === 'INVALID_ID_TOKEN' || reason === 'USER_NOT_FOUND' || reason === 'TOKEN_EXPIRED') ? 'rejected' : 'unavailable');
  }

  return {
    issuer,
    // Firebase can revoke all refresh tokens of a user, not one device's.
    revocationScope: 'user',
    verifyIdToken,
    async verifySignIn(credential: SignInCredential): Promise<ProviderSession> {
      const { expiresAt, ...identity } = await verifyIdToken(credential.token);
      return {
        identity,
        tokens: {
          upstreamToken: credential.token,
          upstreamExpiresAt: expiresAt,
          purpose: 'identity',
          ...(credential.refreshSecret ? { refreshSecret: credential.refreshSecret } : {}),
        },
      };
    },
    refresh: refreshTokens,
    async revokeSession(): Promise<void> {
      // Never called: the scope is 'user', and a user-wide revocation would sign out other devices.
      throw new AuthProviderError('rejected');
    },
    async accountState(subject: string): Promise<ExternalAccountState> {
      // Without administrator credentials Firebase cannot be asked. The HEISEI database stays the
      // authority on the account, and a disabled Firebase user can neither sign in nor refresh.
      if (!options.admin) return 'active';
      try {
        const user = await options.admin.lookup(subject);
        if (!user) return 'deleted';
        return user.disabled ? 'disabled' : 'active';
      } catch {
        throw new AuthProviderError('unavailable');
      }
    },
    async sendVerificationEmail(idToken: string): Promise<void> {
      // The token must be one this adapter would accept, so a stray string is never forwarded.
      await verifyIdToken(idToken);
      await sendOobCode({ requestType: 'VERIFY_EMAIL', idToken });
    },
    async sendPasswordReset(email: string): Promise<void> {
      if (typeof email !== 'string' || email.length > 254 || !/^[^@\s]+@[^@\s]+$/u.test(email)) return;
      try {
        await sendOobCode({ requestType: 'PASSWORD_RESET', email });
      } catch (error) {
        // An unknown address looks like success; only an outage or a quota is reported.
        if (error instanceof AuthProviderError && error.failure === 'rejected') return;
        throw error;
      }
    },
    async revokeUser(subject: string): Promise<void> {
      if (!options.admin) throw new AuthProviderError('unavailable');
      try {
        await options.admin.revokeRefreshTokens(subject);
      } catch {
        throw new AuthProviderError('unavailable');
      }
    },
  };
}
