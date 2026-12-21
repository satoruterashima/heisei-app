// Durable Object shells around the session state machines. All logic lives in
// lib/auth/session-core.ts so that it is the same code the unit tests run.

import { DurableObject } from 'cloudflare:workers';

import { OneTimeActor, RateLimitActor, SessionActor, UserSessionsActor, type ActorStorage, type RefreshedTokens, type SessionInput } from '../lib/auth/session-core';

function actorStorage(state: DurableObjectState): ActorStorage {
  const { storage } = state;
  return {
    get: <T>(key: string) => storage.get<T>(key),
    put: <T>(key: string, value: T) => storage.put(key, value),
    deleteAll: () => storage.deleteAll(),
    setAlarm: (at: number) => storage.setAlarm(at),
  };
}

export class SessionDO extends DurableObject {
  private readonly actor = new SessionActor(actorStorage(this.ctx), Date.now);

  create(input: SessionInput) { return this.actor.create(input); }
  read() { return this.actor.read(); }
  touch() { return this.actor.touch(); }
  destroy() { return this.actor.destroy(); }
  beginRefresh() { return this.actor.beginRefresh(); }
  completeRefresh(ticket: string, tokens: RefreshedTokens) { return this.actor.completeRefresh(ticket, tokens); }
  abortRefresh(ticket: string) { return this.actor.abortRefresh(ticket); }
  alarm() { return this.actor.alarm(); }
}

export class UserSessionsDO extends DurableObject {
  private readonly actor = new UserSessionsActor(actorStorage(this.ctx), Date.now);

  current() { return this.actor.current(); }
  register(sessionKey: string, generation: number, expiresAt: number) { return this.actor.register(sessionKey, generation, expiresAt); }
  unregister(sessionKey: string) { return this.actor.unregister(sessionKey); }
  revokeAll() { return this.actor.revokeAll(); }
  setDisabled(disabled: boolean) { return this.actor.setDisabled(disabled); }
}

export class OneTimeDO extends DurableObject {
  private readonly actor = new OneTimeActor(actorStorage(this.ctx), Date.now);

  issue(ttlMs: number) { return this.actor.issue(ttlMs); }
  consume() { return this.actor.consume(); }
  claim(until: number) { return this.actor.claim(until); }
  alarm() { return this.actor.alarm(); }
}

export class RateLimitDO extends DurableObject {
  private readonly actor = new RateLimitActor(actorStorage(this.ctx), Date.now);

  hit(limit: number, windowMs: number) { return this.actor.hit(limit, windowMs); }
  alarm() { return this.actor.alarm(); }
}
