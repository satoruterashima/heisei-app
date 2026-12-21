// Session store contract for the Web BFF (see
// docs/architecture/2026-12-web-auth-implementation-plan.md section 3).
//
// IMPORTANT: InMemorySessionStore below is a MOCK for local development and the
// contract tests in apps/web/tests/. It is a plain module-level Map, so it is lost on
// every server restart and is NOT shared across multiple Worker/Node instances in a
// real deployment. It must be replaced by a Durable-Object-backed implementation
// (recommended in the design doc) before any real login is wired up. No code in this
// file connects to packages/auth, a real identity provider, or apps/api.

export interface SessionRecord {
  userId: string;
  // The Hono API Bearer token this session represents. Never sent to the browser --
  // only ever read server-side by a future BFF route handler before calling apps/api.
  bearerToken: string;
  createdAt: number;
  expiresAt: number;
}

export interface SessionStore {
  create(record: Omit<SessionRecord, 'createdAt'>): Promise<{ sessionId: string }>;
  get(sessionId: string): Promise<SessionRecord | null>;
  destroy(sessionId: string): Promise<void>;
}

/**
 * Allow-list, so the mock fails closed: production builds, and any runtime that does
 * not define NODE_ENV, get no mock authentication at all.
 */
export function isMockAuthAllowed(): boolean {
  const env: string | undefined = process.env.NODE_ENV;
  return env === 'development' || env === 'test';
}

export class InMemorySessionStore implements SessionStore {
  private readonly sessions = new Map<string, SessionRecord>();

  async create(record: Omit<SessionRecord, 'createdAt'>): Promise<{ sessionId: string }> {
    if (!isMockAuthAllowed()) throw new Error('InMemorySessionStore is disabled outside development/test');
    const sessionId = crypto.randomUUID();
    this.sessions.set(sessionId, { ...record, createdAt: Date.now() });
    return { sessionId };
  }

  async get(sessionId: string): Promise<SessionRecord | null> {
    if (!isMockAuthAllowed()) return null;
    const record = this.sessions.get(sessionId);
    if (!record) return null;
    if (record.expiresAt <= Date.now()) {
      // Lazy expiry keeps this mock simple; a Durable Object implementation should
      // use alarm()-based eager eviction instead so expired sessions never linger.
      this.sessions.delete(sessionId);
      return null;
    }
    return record;
  }

  async destroy(sessionId: string): Promise<void> {
    // Deletion is synchronous and immediately consistent in this mock, which is
    // exactly the property a real session store must preserve: logout must take
    // effect on the very next request, not after an eventual-consistency delay.
    // This is why the design doc recommends a Durable Object (strongly consistent
    // per session ID) over Workers KV (eventually consistent) for this store.
    this.sessions.delete(sessionId);
  }

  /** Test-only: not part of the SessionStore contract. */
  __clearAllForTests(): void {
    this.sessions.clear();
  }
}

// Module-level singleton so route handlers within the same dev-server process share
// state across requests. A real deployment replaces this entire module with a client
// for a SessionDurableObject (one DO instance per sessionId or per userId).
export const sessionStore = new InMemorySessionStore();

export const SESSION_TTL_MS = 1000 * 60 * 60 * 24; // 24h, matching no stated spec yet -- CEO/CTO should confirm this against the eventual session-lifetime requirement.
