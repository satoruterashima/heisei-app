// Sign-in, session check, refresh and revocation on top of the session objects and
// an AuthProvider. Any storage error propagates: callers must treat it as "not
// authenticated", never as success.

import { AuthProviderError, type AuthProvider, type ExternalIdentity, type ProviderSession, type SignInCredential } from '@heisei/auth/provider';

import type { SessionNamespaces, SessionView } from './session-core';

export type Account = { id: string; status: 'active' | 'ai_suspended' | 'suspended' | 'banned' };

/** Maps an external identity to a HEISEI account. Never matches by email address. */
export interface AccountDirectory {
  /** Idempotent for the same issuer and subject. */
  register(identity: ExternalIdentity): Promise<Account>;
  find(identity: ExternalIdentity): Promise<Account | null>;
}

export type SessionConfig = {
  idleMs: number;
  absoluteMs: number;
  challengeMs: number;
  /** How recent the provider authentication must be to create a session. */
  signInMaxAgeSeconds: number;
};

export type AuthErrorCode =
  | 'challenge_invalid' | 'credential_rejected' | 'credential_replayed' | 'reauthentication_required'
  | 'not_registered' | 'account_not_active' | 'session_revoked' | 'unauthenticated' | 'provider_unavailable' | 'busy';

export class AuthError extends Error {
  constructor(readonly code: AuthErrorCode) {
    super(code);
    this.name = 'AuthError';
  }
}

export type Authenticated = SessionView & { sessionKey: string };

const SESSION_ID = /^[A-Za-z0-9_-]{43}$/u;

export function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/u, '');
}

/** Objects are addressed by a digest, so raw ids never become object names. */
export async function digest(value: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export class SessionService {
  constructor(
    private readonly stores: SessionNamespaces,
    private readonly provider: AuthProvider | null,
    private readonly accounts: AccountDirectory | null,
    readonly config: SessionConfig,
    private readonly now: () => number = Date.now,
  ) {}

  get available(): boolean {
    return this.provider !== null && this.accounts !== null;
  }

  async issueChallenge(): Promise<string> {
    const challenge = randomToken();
    await this.stores.oneTime(`challenge:${await digest(challenge)}`).issue(this.config.challengeMs);
    return challenge;
  }

  /** Exchanges a provider credential for a brand-new session id. */
  async signIn(mode: 'login' | 'register', credential: SignInCredential, challenge: string, previousSessionId?: string): Promise<string> {
    const { provider, accounts } = this;
    if (!provider || !accounts) throw new AuthError('provider_unavailable');
    if (!SESSION_ID.test(challenge) || !(await this.stores.oneTime(`challenge:${await digest(challenge)}`).consume())) {
      throw new AuthError('challenge_invalid');
    }

    const { identity, tokens }: ProviderSession = await fromProvider(() => provider.verifySignIn(credential));
    const ageSeconds = this.now() / 1000 - identity.authTime;
    if (!Number.isFinite(ageSeconds) || ageSeconds > this.config.signInMaxAgeSeconds || ageSeconds < -60) {
      throw new AuthError('reauthentication_required');
    }
    const replayKey = this.stores.oneTime(`credential:${await digest(credential.token)}`);
    if (!(await replayKey.claim(this.now() + this.config.signInMaxAgeSeconds * 1000 + 60_000))) {
      throw new AuthError('credential_replayed');
    }
    if ((await fromProvider(() => provider.accountState(identity.subject))) !== 'active') {
      throw new AuthError('account_not_active');
    }

    const account = mode === 'register' ? await accounts.register(identity) : await accounts.find(identity);
    if (!account) throw new AuthError('not_registered');
    if (account.status !== 'active') throw new AuthError('account_not_active');

    const user = this.stores.user(account.id);
    const state = await user.current();
    if (state.disabled) throw new AuthError('account_not_active');
    // A credential obtained before "log out everywhere" must not open a new session.
    if ((identity.authTime + 1) * 1000 <= state.revokedBefore) throw new AuthError('reauthentication_required');

    if (previousSessionId) await this.logout(previousSessionId);
    const sessionId = randomToken();
    const sessionKey = await digest(sessionId);
    const session = this.stores.session(sessionKey);
    const created = await session.create({
      accountId: account.id,
      generation: state.generation,
      idleMs: this.config.idleMs,
      absoluteMs: this.config.absoluteMs,
      authTime: identity.authTime,
      emailVerified: identity.emailVerified,
      phoneVerified: identity.phoneVerified,
      upstreamToken: tokens.upstreamToken,
      upstreamExpiresAt: tokens.upstreamExpiresAt,
      ...(tokens.refreshSecret ? { refreshSecret: tokens.refreshSecret } : {}),
    });
    if (!created) throw new AuthError('session_revoked');
    // Registration fails if a revocation happened since `state` was read.
    if (!(await user.register(sessionKey, state.generation, this.now() + this.config.absoluteMs))) {
      await session.destroy();
      throw new AuthError('session_revoked');
    }
    return sessionId;
  }

  /** Checks expiry and generation on every call. */
  async authenticate(sessionId: string | undefined): Promise<Authenticated | null> {
    if (!sessionId || !SESSION_ID.test(sessionId)) return null;
    const sessionKey = await digest(sessionId);
    const session = this.stores.session(sessionKey);
    const view = await session.read();
    if (!view) return null;
    const state = await this.stores.user(view.accountId).current();
    if (state.disabled || state.generation !== view.generation) {
      await session.destroy();
      return null;
    }
    await session.touch();
    return { ...view, sessionKey };
  }

  /** A valid upstream token for server-side calls, refreshing it when needed. */
  async upstreamToken(sessionId: string): Promise<string> {
    const auth = await this.authenticate(sessionId);
    if (!auth) throw new AuthError('unauthenticated');
    const session = this.stores.session(auth.sessionKey);
    const start = await session.beginRefresh();
    if (start.status === 'fresh') return start.upstreamToken;
    if (start.status === 'busy') throw new AuthError('busy');
    if (start.status !== 'refresh' || !this.provider) {
      await this.logout(sessionId);
      throw new AuthError('unauthenticated');
    }
    let tokens;
    try {
      tokens = await this.provider.refresh(start.refreshSecret);
    } catch (error) {
      if (error instanceof AuthProviderError && error.failure === 'rejected') {
        await this.logout(sessionId);
        throw new AuthError('unauthenticated');
      }
      await session.abortRefresh(start.ticket);
      throw new AuthError('provider_unavailable');
    }
    const applied = await session.completeRefresh(start.ticket, {
      upstreamToken: tokens.upstreamToken,
      upstreamExpiresAt: tokens.upstreamExpiresAt,
      ...(tokens.refreshSecret ? { refreshSecret: tokens.refreshSecret } : {}),
    });
    // Revocation may have happened while the provider was answering.
    if (!applied || !(await this.authenticate(sessionId))) throw new AuthError('unauthenticated');
    return tokens.upstreamToken;
  }

  /** Ends this HEISEI session only. Safe to repeat. */
  async logout(sessionId: string): Promise<void> {
    if (!SESSION_ID.test(sessionId)) return;
    const sessionKey = await digest(sessionId);
    const removed = await this.stores.session(sessionKey).destroy();
    if (!removed) return;
    await this.stores.user(removed.accountId).unregister(sessionKey);
    // A user-wide provider revocation would sign out other devices, so it is not used here.
    if (removed.refreshSecret && this.provider?.revocationScope === 'session') {
      await this.provider.revokeSession(removed.refreshSecret).catch(() => {
        // The HEISEI session is already gone; the provider token expires on its own.
      });
    }
  }

  async logoutEverywhere(sessionId: string | undefined): Promise<void> {
    const auth = await this.authenticate(sessionId);
    if (!auth) throw new AuthError('unauthenticated');
    await this.cleanUp(await this.stores.user(auth.accountId).revokeAll());
  }

  async suspend(accountId: string): Promise<void> {
    await this.cleanUp(await this.stores.user(accountId).setDisabled(true));
  }

  /**
   * For writes that matter. Requires a recent sign-in, and `write` must call
   * `assertStillValid` immediately before it commits. A revocation that lands
   * between that check and the commit cannot be seen here; the database has to
   * check the account status inside the same transaction for that.
   */
  async withCriticalSession<T>(
    sessionId: string | undefined,
    maxAuthAgeSeconds: number,
    write: (auth: Authenticated, assertStillValid: () => Promise<void>) => Promise<T>,
  ): Promise<T> {
    const auth = await this.authenticate(sessionId);
    if (!auth) throw new AuthError('unauthenticated');
    if (this.now() / 1000 - auth.authTime > maxAuthAgeSeconds) throw new AuthError('reauthentication_required');
    return write(auth, async () => {
      if (!(await this.authenticate(sessionId))) throw new AuthError('session_revoked');
    });
  }

  /** Deleting the objects is tidying up: the generation change already ended them. */
  private async cleanUp(sessionKeys: string[]): Promise<void> {
    await Promise.allSettled(sessionKeys.map((key) => this.stores.session(key).destroy()));
  }
}

async function fromProvider<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw new AuthError(error instanceof AuthProviderError && error.failure === 'rejected' ? 'credential_rejected' : 'provider_unavailable');
  }
}
