// A mock of the parts of Firebase Authentication's REST API that HEISEI uses, for local runs and
// browser tests only. It is NOT Firebase and proves nothing about Firebase's real responses; it
// only lets the HEISEI screens and the BFF be exercised without contacting any external service.
// It sends nothing: "emails" and "SMS" go to an in-memory outbox that a test can read.
// Never part of a production build (scripts/assert-no-test-auth-in-build.sh looks for createMockIdp).

type User = { uid: string; email: string; password: string; emailVerified: boolean; disabled: boolean; passwordChangedAt: number };
type Oob = { type: 'VERIFY_EMAIL' | 'PASSWORD_RESET'; email: string; used: boolean; expiresAt: number };
export type OutboxItem = { kind: 'verify_email' | 'password_reset' | 'sms'; to: string; code: string };

const OOB_TTL_MS = 60 * 60_000;

function failure(message: string, status = 400) {
  return { status, body: { error: { code: status, message } } };
}

export function createMockIdp(
  issueToken: (subject: string, claims: Record<string, unknown>) => Promise<string>,
  now: () => number = Date.now,
) {
  const users = new Map<string, User>();
  const oobs = new Map<string, Oob>();
  const outbox: OutboxItem[] = [];

  const sessionFor = async (user: User, authTime = Math.floor(now() / 1000)) => ({
    idToken: await issueToken(user.uid, {
      email: user.email, email_verified: user.emailVerified, auth_time: authTime, firebase: { sign_in_provider: 'password' },
    }),
    refreshToken: `refresh:${user.uid}:${crypto.randomUUID()}`,
    localId: user.uid,
  });
  const userOfToken = (idToken: unknown): User | undefined => {
    if (typeof idToken !== 'string') return undefined;
    try {
      const { sub } = JSON.parse(atob(idToken.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as { sub: string };
      return [...users.values()].find((user) => user.uid === sub);
    } catch {
      return undefined;
    }
  };
  const issueOob = (type: Oob['type'], user: User) => {
    const code = `oob-${crypto.randomUUID()}`;
    oobs.set(code, { type, email: user.email, used: false, expiresAt: now() + OOB_TTL_MS });
    outbox.push({ kind: type === 'VERIFY_EMAIL' ? 'verify_email' : 'password_reset', to: user.email, code });
  };
  const takeOob = (code: unknown, type: Oob['type']): { oob: Oob } | { error: ReturnType<typeof failure> } => {
    const oob = typeof code === 'string' ? oobs.get(code) : undefined;
    if (!oob || oob.type !== type || oob.used) return { error: failure('INVALID_OOB_CODE') };
    if (oob.expiresAt <= now()) return { error: failure('EXPIRED_OOB_CODE') };
    return { oob };
  };

  async function handle(method: string, body: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    switch (method) {
      case 'signUp': {
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/u.test(email)) return failure('INVALID_EMAIL');
        if (users.has(email)) return failure('EMAIL_EXISTS');
        if (typeof body.password !== 'string' || body.password.length < 6) return failure('WEAK_PASSWORD : Password should be at least 6 characters');
        const user: User = { uid: `mock-${crypto.randomUUID()}`, email, password: body.password, emailVerified: false, disabled: false, passwordChangedAt: 0 };
        users.set(email, user);
        return { status: 200, body: await sessionFor(user) };
      }
      case 'signInWithPassword': {
        const user = users.get(email);
        if (!user || user.password !== body.password) return failure('INVALID_LOGIN_CREDENTIALS');
        if (user.disabled) return failure('USER_DISABLED');
        return { status: 200, body: await sessionFor(user) };
      }
      case 'sendOobCode': {
        if (body.requestType === 'VERIFY_EMAIL') {
          const user = userOfToken(body.idToken);
          if (!user) return failure('INVALID_ID_TOKEN');
          issueOob('VERIFY_EMAIL', user);
          return { status: 200, body: { email: user.email } };
        }
        if (body.requestType === 'PASSWORD_RESET') {
          const user = users.get(email);
          // The real service answers the same way for an unknown address when enumeration protection is on.
          if (user) issueOob('PASSWORD_RESET', user);
          return { status: 200, body: { email } };
        }
        return failure('INVALID_REQ_TYPE');
      }
      case 'update': {
        const taken = takeOob(body.oobCode, 'VERIFY_EMAIL');
        if ('error' in taken) return taken.error;
        taken.oob.used = true;
        const user = users.get(taken.oob.email);
        if (user) user.emailVerified = true;
        return { status: 200, body: { email: taken.oob.email, emailVerified: true } };
      }
      case 'resetPassword': {
        const taken = takeOob(body.oobCode, 'PASSWORD_RESET');
        if ('error' in taken) return taken.error;
        if (typeof body.newPassword !== 'string' || body.newPassword.length < 6) return failure('WEAK_PASSWORD : Password should be at least 6 characters');
        taken.oob.used = true;
        const user = users.get(taken.oob.email);
        if (user) {
          user.password = body.newPassword;
          user.passwordChangedAt = Math.floor(now() / 1000);
        }
        return { status: 200, body: { email: taken.oob.email, requestType: 'PASSWORD_RESET' } };
      }
      default:
        return failure('OPERATION_NOT_ALLOWED', 404);
    }
  }

  return {
    handle,
    outbox,
    users,
    /** Test control: make the pending code of this kind expire. */
    expireAll: () => { for (const oob of oobs.values()) oob.expiresAt = 0; },
  };
}
