// Browser-side sign-in with Firebase Authentication, over its REST API.
//
// Why REST and not the Firebase SDK: the SDK stores the signed-in user in IndexedDB or
// localStorage by default and loads more script and connections than HEISEI needs. This
// client keeps the credential in a closure (memory only), talks to two fixed hosts, and
// forgets the credential as soon as the BFF has exchanged it for a HEISEI session. It never
// touches localStorage, sessionStorage, IndexedDB or cookies; a test enforces that.

const IDENTITY_TOOLKIT = 'https://identitytoolkit.googleapis.com/v1/accounts';

export type FirebaseClientErrorCode =
  | 'email_in_use' | 'invalid_credentials' | 'weak_password' | 'rate_limited' | 'invalid_code' | 'expired_code' | 'account_disabled' | 'unavailable';

export class FirebaseClientError extends Error {
  constructor(readonly code: FirebaseClientErrorCode) {
    super(code);
    this.name = 'FirebaseClientError';
  }
}

/**
 * Holds an ID token and refresh token until they are handed over once. After `take()` or
 * `clear()` nothing is left in this object.
 */
export class HeldCredential {
  #idToken: string | null;
  #refreshToken: string | null;

  constructor(idToken: string, refreshToken: string) {
    this.#idToken = idToken;
    this.#refreshToken = refreshToken;
  }

  get held(): boolean {
    return this.#idToken !== null;
  }

  /** The tokens, exactly once. Throws when already handed over or cleared. */
  take(): { idToken: string; refreshToken: string } {
    if (this.#idToken === null || this.#refreshToken === null) throw new Error('The credential is no longer held');
    const taken = { idToken: this.#idToken, refreshToken: this.#refreshToken };
    this.clear();
    return taken;
  }

  /** Reads the ID token for a follow-up Firebase call without giving it up. */
  peekIdToken(): string {
    if (this.#idToken === null) throw new Error('The credential is no longer held');
    return this.#idToken;
  }

  clear(): void {
    this.#idToken = null;
    this.#refreshToken = null;
  }
}

function mapError(status: number, message: unknown): FirebaseClientError {
  const code = typeof message === 'string' ? message.split(' ')[0] : '';
  if (code === 'EMAIL_EXISTS') return new FirebaseClientError('email_in_use');
  if (code === 'WEAK_PASSWORD') return new FirebaseClientError('weak_password');
  if (code === 'USER_DISABLED') return new FirebaseClientError('account_disabled');
  if (code === 'TOO_MANY_ATTEMPTS_TRY_LATER' || code === 'QUOTA_EXCEEDED' || status === 429) return new FirebaseClientError('rate_limited');
  // Wrong password, unknown email and a disabled enumeration answer look the same to the user.
  if (['INVALID_LOGIN_CREDENTIALS', 'INVALID_PASSWORD', 'EMAIL_NOT_FOUND', 'INVALID_EMAIL', 'MISSING_PASSWORD'].includes(code)) return new FirebaseClientError('invalid_credentials');
  if (code === 'INVALID_OOB_CODE') return new FirebaseClientError('invalid_code');
  if (code === 'EXPIRED_OOB_CODE') return new FirebaseClientError('expired_code');
  return new FirebaseClientError('unavailable');
}

export type FirebaseRestClient = ReturnType<typeof createFirebaseRestClient>;

export function createFirebaseRestClient(options: { apiKey: string; fetcher?: typeof fetch; timeoutMs?: number; baseUrl?: string }) {
  const { apiKey } = options;
  // Only a same-origin path is accepted as an override (the local mock); anything else keeps the fixed host.
  const base = options.baseUrl !== undefined && /^\/api\/test-idp\/v1\/accounts$/u.test(options.baseUrl) ? options.baseUrl : IDENTITY_TOOLKIT;
  const call = async (method: string, body: Record<string, unknown>): Promise<Record<string, unknown>> => {
    let response: Response;
    try {
      response = await (options.fetcher ?? fetch)(`${base}:${method}?key=${encodeURIComponent(apiKey)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        // The browser must not keep provider responses, and must not send HEISEI cookies to Google.
        cache: 'no-store',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
      });
    } catch {
      throw new FirebaseClientError('unavailable');
    }
    const parsed = (await response.json().catch(() => null)) as (Record<string, unknown> & { error?: { message?: unknown } }) | null;
    if (!response.ok) throw mapError(response.status, parsed?.error?.message);
    if (!parsed) throw new FirebaseClientError('unavailable');
    return parsed;
  };
  const credentialFrom = (reply: Record<string, unknown>) => {
    if (typeof reply.idToken !== 'string' || typeof reply.refreshToken !== 'string') throw new FirebaseClientError('unavailable');
    return new HeldCredential(reply.idToken, reply.refreshToken);
  };

  return {
    /** Registers with email and password. The mailbox is still unverified afterwards. */
    async signUp(email: string, password: string): Promise<HeldCredential> {
      return credentialFrom(await call('signUp', { email, password, returnSecureToken: true }));
    },
    /** Also the way to re-authenticate before a critical operation: a fresh sign-in has a fresh auth_time. */
    async signIn(email: string, password: string): Promise<HeldCredential> {
      return credentialFrom(await call('signInWithPassword', { email, password, returnSecureToken: true }));
    },
    /** Asks Firebase to send the verification email. */
    async sendVerificationEmail(credential: HeldCredential): Promise<void> {
      await call('sendOobCode', { requestType: 'VERIFY_EMAIL', idToken: credential.peekIdToken() });
    },
    /** Applies the code from the verification email link. */
    async confirmEmail(oobCode: string): Promise<void> {
      await call('update', { oobCode });
    },
    /** Always resolves the same way for an unknown address, so it cannot be used to find accounts. */
    async sendPasswordReset(email: string): Promise<void> {
      try {
        await call('sendOobCode', { requestType: 'PASSWORD_RESET', email });
      } catch (error) {
        if (error instanceof FirebaseClientError && (error.code === 'invalid_credentials')) return;
        throw error;
      }
    },
    async confirmPasswordReset(oobCode: string, newPassword: string): Promise<void> {
      await call('resetPassword', { oobCode, newPassword });
    },
    /**
     * Re-reads the account after the mailbox was verified: a new sign-in is what gives the
     * BFF an ID token whose `email_verified` is true.
     */
    async refreshVerificationState(email: string, password: string): Promise<HeldCredential> {
      return this.signIn(email, password);
    },
  };
}

type Json = { data?: Record<string, unknown>; error?: { code: string } };

/**
 * Hands the held credential to the HEISEI BFF and forgets it, whatever the answer was.
 * Resolves with the BFF's answer; a network failure resolves as `unavailable`.
 */
export async function exchangeForSession(
  credential: HeldCredential,
  mode: 'login' | 'register',
  fetcher: typeof fetch = fetch,
): Promise<Json> {
  try {
    const challengeReply = (await (await fetcher('/api/auth/challenge', { method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: '{}' })).json()) as Json;
    const challenge = challengeReply.data?.challenge;
    if (typeof challenge !== 'string') return { error: { code: 'unavailable' } };
    const { idToken, refreshToken } = credential.take();
    const response = await fetcher(`/api/auth/${mode}`, {
      method: 'POST',
      cache: 'no-store',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ challenge, credential: idToken, refreshSecret: refreshToken }),
    });
    return (await response.json()) as Json;
  } catch {
    return { error: { code: 'unavailable' } };
  } finally {
    credential.clear();
  }
}
