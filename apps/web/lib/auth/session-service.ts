// Sign-in, session check, refresh and revocation on top of the session objects and
// an AuthProvider. Any storage error propagates: callers must treat it as "not
// authenticated", never as success.

import { AuthProviderError, type AuthProvider, type ExternalIdentity, type ProviderSession, type SignInCredential } from '@heisei/auth/provider';

import { RATE_POLICY, type RateScope } from './rate-limit';
import type { SessionNamespaces, SessionView } from './session-core';

export type Account = { id: string; status: 'active' | 'ai_suspended' | 'suspended' | 'banned' };

/** Maps an external identity to a HEISEI account. Never matches by email address. */
export interface AccountDirectory {
  /**
   * Idempotent for the same issuer and subject. `token` is the provider token the
   * identity was verified from; a remote directory must verify it again.
   */
  register(identity: ExternalIdentity, token: string): Promise<Account>;
  find(identity: ExternalIdentity, token: string): Promise<Account | null>;
  /**
   * The provider identities linked to an account, for provider-side revocation. Optional: a
   * directory that cannot list them makes a provider-side revocation report 'pending'.
   */
  identitiesOf?(accountId: string): Promise<Array<{ issuer: string; subject: string }>>;
  /**
   * Records what the verified token proves (the email state) and lets the database recompute the
   * level. Throws an AuthError when the credential must not open a session (revoked, not active,
   * unknown identity) and any other error when the database cannot be reached: sign-in fails closed.
   */
  syncEvidence?(identity: ExternalIdentity, token: string): Promise<void>;
  /** Records the 18+ self-declaration for the signed-in account. */
  declareAge?(token: string): Promise<{ authLevel: number }>;
  /** The level and the kinds of evidence the account holds. */
  status?(token: string): Promise<{ authLevel: number; evidence: string[] }>;
  /**
   * Durably records a request to revoke the provider side of every identity of the signed-in account.
   * `atMs` is this service's clock; a remote directory takes its own time from the database side.
   */
  requestRevocation?(token: string, atMs: number): Promise<void>;
}

/**
 * The durable ledger of provider-side revocations. It holds no token. A runtime that has direct
 * database access (the operator side) supplies it; the BFF goes through AccountDirectory instead.
 */
export type RevocationWorkItem = { issuer: string; subject: string; boundary: Date; attemptId: string | null };
export interface RevocationLedger {
  /**
   * Records the request for every identity of the account and takes the lease for the rows nobody
   * else holds (attemptId set); a row held by another worker comes back with attemptId null. An empty
   * list means the account has no identity to revoke (not a success: see revokeAtProvider).
   */
  request(accountId: string, boundary: Date): Promise<RevocationWorkItem[]>;
  /** True when nothing is pending any more. Throws a lease-lost error for a stale lease (nothing changed). */
  complete(work: RevocationWorkItem): Promise<boolean>;
  fail(work: RevocationWorkItem): Promise<void>;
}

/**
 * The database is the source of truth for an account's status. The session
 * objects only carry that decision to this side; they never decide it.
 */
export interface AccountStatusPort {
  /** Writes the status in the database. False when the account does not exist. */
  setStatus(accountId: string, status: Account['status'], requestId: string): Promise<boolean>;
}

export type PropagationResult = 'complete' | 'pending';

export type SessionConfig = {
  idleMs: number;
  absoluteMs: number;
  challengeMs: number;
  /** How recent the provider authentication must be to create a session. */
  signInMaxAgeSeconds: number;
};

export type AuthErrorCode =
  | 'challenge_invalid' | 'credential_rejected' | 'credential_replayed' | 'reauthentication_required'
  | 'not_registered' | 'email_not_verified' | 'account_not_active' | 'session_revoked' | 'unauthenticated' | 'provider_unavailable' | 'busy' | 'rate_limited';

export class AuthError extends Error {
  constructor(readonly code: AuthErrorCode, readonly retryAfterSeconds?: number) {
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
    private readonly accountStatus: AccountStatusPort | null = null,
    private readonly retries = 3,
    private readonly ledger: RevocationLedger | null = null,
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

    // Evidence comes from the verified token only. For an existing account it is recorded before the
    // account is looked up, so a mailbox verified since the last sign-in counts straight away.
    if (mode === 'login') await accounts.syncEvidence?.(identity, tokens.upstreamToken);
    const account = mode === 'register' ? await accounts.register(identity, tokens.upstreamToken) : await accounts.find(identity, tokens.upstreamToken);
    if (!account) throw new AuthError('not_registered');
    if (mode === 'register') await accounts.syncEvidence?.(identity, tokens.upstreamToken);
    if (account.status !== 'active') throw new AuthError('account_not_active');

    const user = this.stores.user(account.id);
    const state = await user.current();
    if (state.disabled) throw new AuthError('account_not_active');
    // A credential obtained before "log out everywhere" must not open a new session.
    // auth_time has one-second resolution: a credential from the second of the revocation cannot be
    // told from one obtained before it, so it is refused as well.
    if (identity.authTime <= Math.floor(state.revokedBefore / 1000)) throw new AuthError('reauthentication_required');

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

  /**
   * Checks expiry and generation on every call. The idle deadline moves only when
   * `touch` is true (the default), which is for a user's authenticated operation.
   * Status polling and token refresh pass `touch: false`; neither ever moves the
   * absolute deadline or the authentication time.
   */
  async authenticate(sessionId: string | undefined, options: { touch?: boolean } = {}): Promise<Authenticated | null> {
    if (!sessionId || !SESSION_ID.test(sessionId)) return null;
    const sessionKey = await digest(sessionId);
    const session = this.stores.session(sessionKey);
    const first = await session.read();
    if (!first) return null;
    if (!(await this.accountAllows(first))) {
      await session.destroy();
      return null;
    }
    // The session object decides again, in one step, whether it is still alive
    // (and moves the idle deadline for an operation). A session that ended while
    // the account was being checked is never reported as authenticated.
    const live = options.touch !== false ? await session.touch() : await session.read();
    if (!live) return null;
    // A suspension or revoke-all that landed during the touch is seen here. The
    // session and the account live in different objects, so a request already
    // past this point can still finish: that bounded window is documented in
    // the session store design (§ in-flight requests).
    if (live.generation !== first.generation || !(await this.accountAllows(live))) {
      await session.destroy();
      return null;
    }
    return { ...live, sessionKey };
  }

  private async accountAllows(view: { accountId: string; generation: number }): Promise<boolean> {
    const state = await this.stores.user(view.accountId).current();
    return !state.disabled && state.generation === view.generation;
  }

  /** A valid upstream token for server-side calls, refreshing it when needed. */
  async upstreamToken(sessionId: string): Promise<string> {
    const auth = await this.authenticate(sessionId, { touch: false });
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
      // A per-session budget for provider calls, so a stuck client cannot hammer the provider.
      await this.rateLimit('refresh', auth.sessionKey);
      tokens = await this.provider.refresh(start.refreshSecret);
    } catch (error) {
      if (error instanceof AuthProviderError && error.failure === 'rejected') {
        await this.logout(sessionId);
        throw new AuthError('unauthenticated');
      }
      await session.abortRefresh(start.ticket);
      if (error instanceof AuthError) throw error;
      throw new AuthError('provider_unavailable');
    }
    const applied = await session.completeRefresh(start.ticket, {
      upstreamToken: tokens.upstreamToken,
      upstreamExpiresAt: tokens.upstreamExpiresAt,
      ...(tokens.refreshSecret ? { refreshSecret: tokens.refreshSecret } : {}),
    });
    // Revocation may have happened while the provider was answering.
    if (!applied || !(await this.authenticate(sessionId, { touch: false }))) throw new AuthError('unauthenticated');
    return tokens.upstreamToken;
  }

  /**
   * Counts one attempt against the per-caller and the global budget of a scope.
   * If the limiter itself fails the error propagates and the request is refused:
   * nothing here lets a request through because the counter was unreachable.
   */
  async rateLimit(scope: RateScope, caller: string): Promise<void> {
    const policy = RATE_POLICY[scope];
    const keys = [[`${scope}:caller:${await digest(caller)}`, policy.perCaller] as const, ...(policy.global ? [[`${scope}:global`, policy.global] as const] : [])];
    for (const [key, limit] of keys) {
      const decision = await this.stores.rate(key).hit(limit, policy.windowMs);
      if (!decision.allowed) throw new AuthError('rate_limited', Math.ceil(decision.retryAfterMs / 1000));
    }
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

  /**
   * HEISEI's own revocation (generation change) is the decision and is complete when this returns.
   * The provider's refresh tokens are revoked as well; if that fails the result is 'pending' and
   * repeating the call finishes it. Until then the old credentials cannot open a session, because
   * sign-in refuses a credential older than the revocation.
   */
  async logoutEverywhere(sessionId: string | undefined): Promise<PropagationResult> {
    const auth = await this.authenticate(sessionId);
    if (!auth) throw new AuthError('unauthenticated');
    // Three steps, none of which is atomic with the others (they live in different systems):
    //  1. the durable request (database), written while the session can still speak for the account;
    //  2. the generation bump in the session objects (HEISEI's own revocation: the decision);
    //  3. the provider call, with a lease, so a failure or a crash leaves work for a retry.
    // A failure of 1 does not stop 2: HEISEI's revocation (and the refusal of older credentials, which
    // rests on 2) must not depend on the ledger. But then nothing durable tells a worker to finish step 3,
    // so the result is 'pending' however step 3 went. Recovery: repeating "log out everywhere" after a
    // new sign-in records it again (it is idempotent); an operator can request it for the account with
    // heisei_request_provider_revocation. A failure of 2 is an error: nothing is reported as done.
    const recorded = await this.recordRevocation(sessionId);
    const sessionsRevoked = await this.cleanUp(await this.stores.user(auth.accountId).revokeAll());
    const provider = await this.revokeAtProvider(auth.accountId);
    return recorded !== 'failed' && sessionsRevoked && provider === 'complete' ? 'complete' : 'pending';
  }

  /** 'unsupported': this directory has no ledger to write to. 'failed': it has one and the write did not succeed. */
  private async recordRevocation(sessionId: string | undefined): Promise<'recorded' | 'failed' | 'unsupported'> {
    const request = this.accounts?.requestRevocation;
    if (!request) return 'unsupported';
    if (!sessionId) return 'failed';
    for (let attempt = 0; attempt < this.retries; attempt += 1) {
      try {
        await request.call(this.accounts, await this.upstreamToken(sessionId), this.now());
        return 'recorded';
      } catch {
        // try again, then give up: the caller reports 'pending'
      }
    }
    return 'failed';
  }

  /**
   * Records the "18 or older" self-declaration. It is a declaration, not a verification: the
   * database writes age_self_declared only, and the level it gives rise to is computed there.
   */
  async declareAge(sessionId: string | undefined): Promise<{ authLevel: number }> {
    const declare = this.accounts?.declareAge;
    if (!declare) throw new AuthError('provider_unavailable');
    const auth = await this.authenticate(sessionId);
    if (!auth || !sessionId) throw new AuthError('unauthenticated');
    return declare.call(this.accounts, await this.upstreamToken(sessionId));
  }

  /** Has the provider send its verification email again. Rate limited by HEISEI, per session. */
  async resendVerificationEmail(sessionId: string | undefined): Promise<void> {
    const send = this.provider?.sendVerificationEmail;
    if (!send) throw new AuthError('provider_unavailable');
    const auth = await this.authenticate(sessionId, { touch: false });
    if (!auth || !sessionId) throw new AuthError('unauthenticated');
    await this.rateLimit('mail', auth.sessionKey);
    const token = await this.upstreamToken(sessionId);
    await fromProvider(() => send.call(this.provider, token));
  }

  /** Has the provider send a password-reset email. The answer never depends on whether the address exists. */
  async requestPasswordReset(email: string): Promise<void> {
    const send = this.provider?.sendPasswordReset;
    if (!send) throw new AuthError('provider_unavailable');
    await fromProvider(async () => send.call(this.provider, email));
  }

  async verificationStatus(sessionId: string | undefined): Promise<{ authLevel: number; evidence: string[] } | null> {
    const status = this.accounts?.status;
    if (!status) return null;
    const auth = await this.authenticate(sessionId, { touch: false });
    if (!auth || !sessionId) throw new AuthError('unauthenticated');
    return status.call(this.accounts, await this.upstreamToken(sessionId));
  }

  /**
   * Revokes the provider side of every identity linked to the account. Never throws.
   * 'complete' means the provider confirmed it for every identity (or, for a provider that only
   * revokes per session, that is done by cleanUp and this has nothing to add). Anything else is
   * 'pending': a missing capability (no administrator port), a failed call, a row another worker
   * holds, and also an empty list of identities. An account always has at least one identity, so
   * an empty list means the lookup is inconsistent, not that there is nothing to do.
   */
  private async revokeAtProvider(accountId: string): Promise<PropagationResult> {
    const { provider, accounts } = this;
    if (!provider) return 'complete'; // no provider is configured: there is no provider side
    if (provider.revocationScope === 'session') return 'complete';
    const revokeUser = provider.revokeUser?.bind(provider);
    if (this.ledger) {
      // Durable path: the request is stored first, then carried out under a lease, and a failure leaves it for a retry.
      try {
        const works = await this.ledger.request(accountId, new Date(this.now()));
        if (works.length === 0) return 'pending';
        let allDone = true;
        for (const work of works) {
          // Held by another worker, or no way to revoke here: the entry stays pending for a worker that can.
          if (!work.attemptId || !revokeUser) {
            allDone = false;
            if (work.attemptId) await this.ledger.fail(work).catch(() => undefined);
            continue;
          }
          let revoked = false;
          try {
            await revokeUser(work.subject);
            revoked = true;
          } catch {
            // the provider did not confirm
          }
          try {
            if (revoked) {
              if (!(await this.ledger.complete(work))) allDone = false;
            } else {
              allDone = false;
              await this.ledger.fail(work);
            }
          } catch {
            allDone = false; // a lost lease or a failed write: the row is offered again
          }
        }
        return allDone ? 'complete' : 'pending';
      } catch {
        return 'pending';
      }
    }
    if (!revokeUser) return 'pending';
    // Without a ledger the identities must be named here. Recorded through the API otherwise: a worker
    // with the provider's administrator access finishes it, and the result stays 'pending'.
    if (!accounts?.identitiesOf) return 'pending';
    try {
      const identities = await accounts.identitiesOf(accountId);
      if (identities.length === 0) return 'pending';
      const results = await Promise.allSettled(identities.map((identity) => revokeUser(identity.subject)));
      return results.every((result) => result.status === 'fulfilled') ? 'complete' : 'pending';
    } catch {
      return 'pending';
    }
  }

  /**
   * Suspends in two steps: the database first (the decision), then the session
   * objects (carrying it out). A failure of the second step does not undo the
   * first. It returns 'pending', and repeating the call finishes it; until then
   * the API still refuses the account, because it reads the status from the database.
   */
  async suspend(accountId: string, requestId: string): Promise<PropagationResult> {
    return this.changeStatus(accountId, 'suspended', requestId);
  }

  /**
   * Lifting a suspension also ends every older session: the generation moves on,
   * so a session from before the suspension cannot come back.
   */
  async reinstate(accountId: string, requestId: string): Promise<PropagationResult> {
    return this.changeStatus(accountId, 'active', requestId);
  }

  private async changeStatus(accountId: string, status: Account['status'], requestId: string): Promise<PropagationResult> {
    if (!this.accountStatus) throw new AuthError('provider_unavailable');
    if (!(await this.accountStatus.setStatus(accountId, status, requestId))) throw new AuthError('not_registered');
    for (let attempt = 0; attempt < this.retries; attempt += 1) {
      try {
        await this.cleanUp(await this.stores.user(accountId).setDisabled(status !== 'active'));
        // A suspension also ends the provider's refresh tokens; lifting one has nothing to undo there.
        return status === 'active' ? 'complete' : await this.revokeAtProvider(accountId);
      } catch {
        // The database already holds the decision. Try again, then report it as pending.
      }
    }
    return 'pending';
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
  /** Destroys the sessions. For a provider that revokes per session it also revokes each refresh token; false if any failed. */
  private async cleanUp(sessionKeys: string[]): Promise<boolean> {
    const perSession = this.provider?.revocationScope === 'session';
    const results = await Promise.allSettled(
      sessionKeys.map(async (key) => {
        const removed = await this.stores.session(key).destroy();
        if (perSession && removed?.refreshSecret) await this.provider!.revokeSession(removed.refreshSecret);
      }),
    );
    return results.every((result) => result.status === 'fulfilled');
  }
}

async function fromProvider<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw new AuthError(error instanceof AuthProviderError && error.failure === 'rejected' ? 'credential_rejected' : 'provider_unavailable');
  }
}
