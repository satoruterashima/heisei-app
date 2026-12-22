// State machines behind the session Durable Objects. They depend only on a small
// storage interface, so the same code runs in a Durable Object and in tests.
//
// Every method runs inside one object, which serialises its storage operations.
// Nothing here assumes a transaction across two objects.

export interface ActorStorage {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  deleteAll(): Promise<void>;
  setAlarm(at: number): Promise<void>;
}

export type Clock = () => number;

export type SessionInput = {
  accountId: string;
  generation: number;
  idleMs: number;
  absoluteMs: number;
  /** Seconds: when the user authenticated at the provider. */
  authTime: number;
  emailVerified: boolean;
  phoneVerified: boolean;
  upstreamToken: string;
  /** Seconds. */
  upstreamExpiresAt: number;
  refreshSecret?: string;
};

type LiveSession = SessionInput & {
  lastSeenAt: number;
  absoluteExpiresAt: number;
  refreshLock?: { ticket: string; until: number };
};
type Tombstone = { revokedUntil: number };
type Stored = LiveSession | Tombstone;

export type SessionView = Pick<LiveSession, 'accountId' | 'generation' | 'authTime' | 'emailVerified' | 'phoneVerified' | 'absoluteExpiresAt'>;

export type RefreshStart =
  | { status: 'fresh'; upstreamToken: string }
  | { status: 'refresh'; ticket: string; refreshSecret: string }
  | { status: 'busy' }
  | { status: 'expired' }
  | { status: 'gone' };

export type RefreshedTokens = { upstreamToken: string; upstreamExpiresAt: number; refreshSecret?: string };

const REFRESH_LOCK_MS = 30_000;
const REFRESH_SKEW_MS = 60_000;
/** A revoked id stays blocked at least this long, so a late write cannot revive it. */
const TOMBSTONE_MS = 24 * 60 * 60 * 1000;
const KEY = 'session';

function viewOf(session: LiveSession): SessionView {
  const { accountId, generation, authTime, emailVerified, phoneVerified, absoluteExpiresAt } = session;
  return { accountId, generation, authTime, emailVerified, phoneVerified, absoluteExpiresAt };
}

export class SessionActor {
  constructor(private readonly storage: ActorStorage, private readonly now: Clock) {}

  /** Refuses to overwrite anything, including a revoked session. */
  async create(input: SessionInput): Promise<boolean> {
    if (await this.storage.get<Stored>(KEY)) return false;
    const now = this.now();
    const session: LiveSession = { ...input, lastSeenAt: now, absoluteExpiresAt: now + input.absoluteMs };
    await this.storage.put(KEY, session);
    await this.storage.setAlarm(expiresAt(session));
    return true;
  }

  async read(): Promise<SessionView | null> {
    const session = await this.live();
    if (!session) return null;
    return viewOf(session);
  }

  /**
   * Extends the idle deadline of a live session and returns its view, or null
   * when the session is gone, expired or revoked. Expiry and the extension are
   * decided inside this one object, so a caller can never be told "ok" about a
   * session that had already ended.
   */
  async touch(): Promise<SessionView | null> {
    const session = await this.live();
    if (!session) return null;
    const next = { ...session, lastSeenAt: this.now() };
    await this.storage.put(KEY, next);
    await this.storage.setAlarm(expiresAt(next));
    return viewOf(next);
  }

  /** Idempotent. Returns what was removed so the caller can clean up. */
  async destroy(): Promise<{ accountId: string; refreshSecret?: string } | null> {
    const stored = await this.storage.get<Stored>(KEY);
    if (stored && 'revokedUntil' in stored) return null;
    await this.revoke();
    return stored ? { accountId: stored.accountId, ...(stored.refreshSecret ? { refreshSecret: stored.refreshSecret } : {}) } : null;
  }

  /** Only one caller at a time is handed the refresh secret. */
  async beginRefresh(): Promise<RefreshStart> {
    const session = await this.live();
    if (!session) return { status: 'gone' };
    const now = this.now();
    if (session.upstreamExpiresAt * 1000 - REFRESH_SKEW_MS > now) return { status: 'fresh', upstreamToken: session.upstreamToken };
    if (!session.refreshSecret) return { status: 'expired' };
    if (session.refreshLock && session.refreshLock.until > now) return { status: 'busy' };
    const ticket = crypto.randomUUID();
    await this.storage.put(KEY, { ...session, refreshLock: { ticket, until: now + REFRESH_LOCK_MS } });
    return { status: 'refresh', ticket, refreshSecret: session.refreshSecret };
  }

  /** Applies a refresh only to the session that asked for it and is still live. */
  async completeRefresh(ticket: string, tokens: RefreshedTokens): Promise<boolean> {
    const session = await this.live();
    if (!session || session.refreshLock?.ticket !== ticket) return false;
    await this.storage.put(KEY, { ...unlocked(session), ...tokens });
    return true;
  }

  async abortRefresh(ticket: string): Promise<void> {
    const session = await this.live();
    if (!session || session.refreshLock?.ticket !== ticket) return;
    await this.storage.put(KEY, unlocked(session));
  }

  async alarm(): Promise<void> {
    const stored = await this.storage.get<Stored>(KEY);
    if (!stored) return;
    if ('revokedUntil' in stored) {
      if (stored.revokedUntil <= this.now()) await this.storage.deleteAll();
      else await this.storage.setAlarm(stored.revokedUntil);
    } else if (expiresAt(stored) <= this.now()) {
      await this.revoke();
    } else {
      // An access moved the deadline after this alarm was set.
      await this.storage.setAlarm(expiresAt(stored));
    }
  }

  /** Expiry is checked on every access; the alarm only reclaims storage. */
  private async live(): Promise<LiveSession | null> {
    const stored = await this.storage.get<Stored>(KEY);
    if (!stored || 'revokedUntil' in stored) return null;
    if (expiresAt(stored) <= this.now()) {
      await this.revoke();
      return null;
    }
    return stored;
  }

  private async revoke(): Promise<void> {
    const revokedUntil = this.now() + TOMBSTONE_MS;
    // Overwrites the tokens in the same write that revokes.
    await this.storage.put<Tombstone>(KEY, { revokedUntil });
    await this.storage.setAlarm(revokedUntil);
  }
}

function unlocked(session: LiveSession): LiveSession {
  const rest = { ...session };
  delete rest.refreshLock;
  return rest;
}

function expiresAt(session: LiveSession): number {
  return Math.min(session.absoluteExpiresAt, session.lastSeenAt + session.idleMs);
}

export type UserSessionsState = { generation: number; disabled: boolean; revokedBefore: number };
type StoredUser = UserSessionsState & { sessions: Record<string, number> };

/** The single place that decides whether an account's sessions are still valid. */
export class UserSessionsActor {
  constructor(private readonly storage: ActorStorage, private readonly now: Clock) {}

  async current(): Promise<UserSessionsState> {
    const { generation, disabled, revokedBefore } = await this.load();
    return { generation, disabled, revokedBefore };
  }

  /** False when a revocation happened after the caller read `generation`. */
  async register(sessionKey: string, generation: number, sessionExpiresAt: number): Promise<boolean> {
    const state = await this.load();
    if (state.disabled || state.generation !== generation) return false;
    const sessions = Object.fromEntries(Object.entries(state.sessions).filter(([, expiry]) => expiry > this.now()));
    sessions[sessionKey] = sessionExpiresAt;
    await this.storage.put('user', { ...state, sessions });
    return true;
  }

  async unregister(sessionKey: string): Promise<void> {
    const state = await this.load();
    if (!(sessionKey in state.sessions)) return;
    const sessions = { ...state.sessions };
    delete sessions[sessionKey];
    await this.storage.put('user', { ...state, sessions });
  }

  /** One write ends every session. Returns the keys so they can be cleaned up. */
  async revokeAll(): Promise<string[]> {
    const state = await this.load();
    await this.storage.put('user', { ...state, generation: state.generation + 1, revokedBefore: this.now(), sessions: {} });
    return Object.keys(state.sessions);
  }

  async setDisabled(disabled: boolean): Promise<string[]> {
    const state = await this.load();
    await this.storage.put('user', { generation: state.generation + 1, revokedBefore: this.now(), disabled, sessions: {} });
    return Object.keys(state.sessions);
  }

  private async load(): Promise<StoredUser> {
    return (await this.storage.get<StoredUser>('user')) ?? { generation: 1, disabled: false, revokedBefore: 0, sessions: {} };
  }
}

export type RateDecision = { allowed: boolean; retryAfterMs: number };

/**
 * Fixed-window counter. It lives in a Durable Object, so the count is shared by
 * every isolate and survives restarts; an in-process Map would not.
 */
export class RateLimitActor {
  constructor(private readonly storage: ActorStorage, private readonly now: Clock) {}

  async hit(limit: number, windowMs: number): Promise<RateDecision> {
    const now = this.now();
    const stored = await this.storage.get<{ start: number; count: number }>('window');
    const current = stored && stored.start + windowMs > now ? stored : { start: now, count: 0 };
    const next = { start: current.start, count: current.count + 1 };
    await this.storage.put('window', next);
    await this.storage.setAlarm(next.start + windowMs);
    return next.count <= limit ? { allowed: true, retryAfterMs: 0 } : { allowed: false, retryAfterMs: Math.max(1, next.start + windowMs - now) };
  }

  /** Counters are removed when their window has ended; an empty object costs nothing. */
  async alarm(): Promise<void> {
    await this.storage.deleteAll();
  }
}

/** Single-use values: sign-in challenges and already exchanged credentials. */
export class OneTimeActor {
  constructor(private readonly storage: ActorStorage, private readonly now: Clock) {}

  async issue(ttlMs: number): Promise<void> {
    const expiry = this.now() + ttlMs;
    await this.storage.put('issued', expiry);
    await this.storage.setAlarm(expiry);
  }

  /** True once, for a value that was issued and has not expired. */
  async consume(): Promise<boolean> {
    const expiry = await this.storage.get<number>('issued');
    if (expiry === undefined) return false;
    await this.storage.put('issued', 0);
    return expiry > this.now();
  }

  /** True for the first caller until `until`. */
  async claim(until: number): Promise<boolean> {
    const claimed = await this.storage.get<number>('claimed');
    if (claimed !== undefined && claimed > this.now()) return false;
    await this.storage.put('claimed', until);
    await this.storage.setAlarm(until);
    return true;
  }

  async alarm(): Promise<void> {
    await this.storage.deleteAll();
  }
}

export type Api<T> = { [K in keyof T as T[K] extends (...args: never[]) => Promise<unknown> ? K : never]: T[K] };

export interface SessionNamespaces {
  session(key: string): Api<SessionActor>;
  user(accountId: string): Api<UserSessionsActor>;
  oneTime(key: string): Api<OneTimeActor>;
  rate(key: string): Api<RateLimitActor>;
}
