// Boundary between HEISEI and an external authentication provider.
//
// The provider proves who signed in. It never decides what that person may do:
// authorization levels, roles, blocks, quotas and age checks stay inside HEISEI.
//
// Providers differ. Nothing here assumes a JWKS endpoint, a particular token
// format, or that revocation can be scoped to one session.

/** `identity` describes the user (an ID token); `access` is meant for calling an API. */
export type TokenPurpose = 'identity' | 'access';

/** Which part of the sign-in a provider can revoke. */
export type RevocationScope = 'session' | 'user' | 'none';

export type ExternalAccountState = 'active' | 'disabled' | 'deleted' | 'unknown';

export type ExternalIdentity = {
  /** Server configuration value, never taken from the request. */
  issuer: string;
  subject: string;
  /** Seconds. When the user actually authenticated, not when a token was refreshed. */
  authTime: number;
  /** Seconds. When this token was issued (iat). Orders evidence: a refresh moves it, authTime stays. */
  issuedAt?: number;
  emailVerified: boolean;
  phoneVerified: boolean;
};

export type ProviderTokens = {
  /** Token HEISEI sends to its own API. */
  upstreamToken: string;
  /** Seconds. */
  upstreamExpiresAt: number;
  purpose: TokenPurpose;
  /** Kept server-side only, and never logged. */
  refreshSecret?: string;
};

export type ProviderSession = { identity: ExternalIdentity; tokens: ProviderTokens };

export type SignInCredential = { token: string; refreshSecret?: string };

export type AuthProviderFailure = 'rejected' | 'unavailable';

/** `rejected`: the credential is not acceptable. `unavailable`: try again later. */
export class AuthProviderError extends Error {
  constructor(readonly failure: AuthProviderFailure) {
    super(failure === 'rejected' ? 'The credential was rejected' : 'The authentication provider is unavailable');
    this.name = 'AuthProviderError';
  }
}

export interface AuthProvider {
  readonly revocationScope: RevocationScope;
  /** Verifies signature, algorithm, issuer, audience, expiry, subject and token purpose. */
  verifySignIn(credential: SignInCredential): Promise<ProviderSession>;
  refresh(refreshSecret: string): Promise<ProviderTokens>;
  /** Called only when the provider can revoke just this session. */
  revokeSession(refreshSecret: string): Promise<void>;
  accountState(subject: string): Promise<ExternalAccountState>;
  /**
   * Ends every provider-side credential of one user (all devices). Optional: a provider that
   * can only revoke a session does not offer it. Must be safe to repeat.
   */
  revokeUser?(subject: string): Promise<void>;
  /**
   * Asks the provider to send its verification email for the user the token belongs to. Optional.
   * HEISEI calls it from the server so that its own rate limits apply to resends.
   */
  sendVerificationEmail?(idToken: string): Promise<void>;
  /** Asks the provider to send a password-reset email. Must answer the same for an unknown address. */
  sendPasswordReset?(email: string): Promise<void>;
}
