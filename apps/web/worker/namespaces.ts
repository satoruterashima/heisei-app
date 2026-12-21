// Adapts Durable Object namespaces to the interface the session service uses.

import type { SessionNamespaces } from '../lib/auth/session-core';

export type NamespaceLike = { idFromName(name: string): unknown; get(id: never): unknown };

export function sessionNamespaces(bindings: { SessionDO: NamespaceLike; UserSessionsDO: NamespaceLike; OneTimeDO: NamespaceLike; RateLimitDO: NamespaceLike }): SessionNamespaces {
  const stub = <T>(namespace: NamespaceLike, name: string) => namespace.get(namespace.idFromName(name) as never) as T;
  return {
    session: (key) => stub(bindings.SessionDO, key),
    user: (accountId) => stub(bindings.UserSessionsDO, accountId),
    oneTime: (key) => stub(bindings.OneTimeDO, key),
    rate: (key) => stub(bindings.RateLimitDO, key),
  };
}
