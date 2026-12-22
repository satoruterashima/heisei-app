import type { NextRequest } from 'next/server';

import { handleRead, readSessionId, reply } from '@/lib/auth/http';
import { getSessionService } from '@/lib/auth/runtime';

// Returns states only, never ids, tokens or provider data.
export async function GET(request: NextRequest) {
  // A runtime without a session store (e.g. `next start`) has no sign-in at all.
  if (!(await getSessionService())) {
    return reply({ data: { available: false, testMode: false, authenticated: false, expired: false } });
  }
  return handleRead(async (service) => {
    const sessionId = readSessionId(request);
    const session = await service.authenticate(sessionId, { touch: false });
    return reply({
      data: {
        available: service.available,
        // The Firebase web API key is a public identifier the browser needs for sign-in; nothing secret is sent.
        ...(service.available && process.env.HEISEI_AUTH_PROVIDER === 'firebase' && process.env.FIREBASE_WEB_API_KEY ? { firebase: { apiKey: process.env.FIREBASE_WEB_API_KEY } } : {}),
        // Local test runs only: the mock of Firebase's REST API (the branch is removed from production builds).
        ...(process.env.NODE_ENV !== 'production' && process.env.HEISEI_TEST_AUTH === '1' && service.available ? { firebase: { apiKey: 'test-key', baseUrl: '/api/test-idp/v1/accounts' } } : {}),
        testMode: process.env.NODE_ENV !== 'production' && process.env.HEISEI_TEST_AUTH === '1',
        authenticated: session !== null,
        expired: session === null && sessionId !== undefined,
        ...(session ? { emailVerified: session.emailVerified, phoneVerified: session.phoneVerified } : {}),
      },
    });
  });
}
