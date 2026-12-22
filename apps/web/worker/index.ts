// Worker entry for the vinext build: publishes the session Durable Objects to the
// server code, then hands the request to vinext.

import handler from 'vinext/server/fetch-handler';

import { sessionNamespaces, type NamespaceLike } from './namespaces';

export { OneTimeDO, RateLimitDO, SessionDO, UserSessionsDO } from './session-objects';

type Context = { exports: Record<'SessionDO' | 'UserSessionsDO' | 'OneTimeDO' | 'RateLimitDO', NamespaceLike> };

const worker = {
  fetch(request: Request, env: unknown, ctx: Context) {
    (globalThis as { __HEISEI_SESSION_NAMESPACES__?: unknown }).__HEISEI_SESSION_NAMESPACES__ = sessionNamespaces(ctx.exports);
    return (handler as { fetch(request: Request, env: unknown, ctx: unknown): Promise<Response> }).fetch(request, env, ctx);
  },
};

export default worker;
