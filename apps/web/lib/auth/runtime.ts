// Wires the session service for the current server runtime.
//
// - Cloudflare Workers: worker/index.ts publishes the Durable Object namespaces.
// - A production build has no authentication provider yet, so sign-in is
//   unavailable. Nothing here pretends otherwise.
// - Test authentication exists only outside production builds and only when
//   HEISEI_TEST_AUTH=1. The bundler removes that branch from production output.

import { sessionConfig } from './config';
import type { SessionNamespaces } from './session-core';
import { SessionService } from './session-service';

type Globals = typeof globalThis & {
  __HEISEI_SESSION_NAMESPACES__?: SessionNamespaces;
  __HEISEI_TEST_SERVICE__?: SessionService;
};

export async function getSessionService(): Promise<SessionService | null> {
  const globals = globalThis as Globals;
  if (process.env.NODE_ENV !== 'production') {
    if (globals.__HEISEI_TEST_SERVICE__) return globals.__HEISEI_TEST_SERVICE__;
    if (process.env.HEISEI_TEST_AUTH === '1') {
      const { devSessionService } = await import('./testing/dev-runtime');
      return devSessionService(globals.__HEISEI_SESSION_NAMESPACES__);
    }
  }
  const namespaces = globals.__HEISEI_SESSION_NAMESPACES__;
  // No provider adapter or account directory is configured until one is approved.
  return namespaces ? new SessionService(namespaces, null, null, sessionConfig()) : null;
}
