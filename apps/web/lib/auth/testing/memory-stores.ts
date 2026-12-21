// In-memory stand-in for the session objects. Tests and local `next dev` only.

import { OneTimeActor, RateLimitActor, SessionActor, UserSessionsActor, type ActorStorage, type SessionNamespaces } from '../session-core';

export class MemoryStorage implements ActorStorage {
  readonly data = new Map<string, unknown>();
  async get<T>(key: string) { return structuredClone(this.data.get(key)) as T | undefined; }
  async put<T>(key: string, value: T) { this.data.set(key, structuredClone(value)); }
  async deleteAll() { this.data.clear(); }
  async setAlarm() {}
}

/** Runs one call at a time per object, as a Durable Object does for storage work. */
function serialised<T extends object>(actor: T): T {
  let queue: Promise<unknown> = Promise.resolve();
  return new Proxy(actor, {
    get(target, property) {
      const method = Reflect.get(target, property) as (...args: unknown[]) => Promise<unknown>;
      return (...args: unknown[]) => {
        const result = queue.then(() => method.apply(target, args));
        queue = result.catch(() => undefined);
        return result;
      };
    },
  });
}

export function memoryStores(now: () => number = Date.now) {
  const storages = new Map<string, MemoryStorage>();
  const actors = new Map<string, object>();
  const actor = <T extends object>(name: string, make: (storage: ActorStorage) => T): T => {
    let found = actors.get(name) as T | undefined;
    if (!found) {
      const storage = new MemoryStorage();
      storages.set(name, storage);
      found = serialised(make(storage));
      actors.set(name, found);
    }
    return found;
  };
  const namespaces: SessionNamespaces = {
    session: (key) => actor(`session:${key}`, (storage) => new SessionActor(storage, now)),
    user: (id) => actor(`user:${id}`, (storage) => new UserSessionsActor(storage, now)),
    oneTime: (key) => actor(`once:${key}`, (storage) => new OneTimeActor(storage, now)),
    rate: (key) => actor(`rate:${key}`, (storage) => new RateLimitActor(storage, now)),
  };
  return { namespaces, storages };
}
