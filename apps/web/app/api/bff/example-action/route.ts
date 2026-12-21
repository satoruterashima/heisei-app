import type { NextRequest } from 'next/server';

import { handleMutation, readSessionId, reply } from '@/lib/auth/http';
import { CRITICAL_ACTION_MAX_AUTH_AGE_SECONDS } from '@/lib/auth/config';

// Reference shape for every authenticated, state-changing BFF route that matters:
// Origin check, live session, recent authentication, and a second check right
// before the write. It performs no write. A real route would call apps/api with
// `service.upstreamToken(sessionId)` and leave authorization to the API.
export async function POST(request: NextRequest) {
  return handleMutation(request, (service) =>
    service.withCriticalSession(readSessionId(request), CRITICAL_ACTION_MAX_AUTH_AGE_SECONDS, async (_auth, assertStillValid) => {
      await assertStillValid();
      return reply({ data: { accepted: true, note: 'prototype only, no upstream call made' } });
    }),
  );
}
