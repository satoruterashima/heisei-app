import type { NextRequest } from 'next/server';

import { clearCookie, handleMutation, readSessionId, reply } from '@/lib/auth/http';
import { sessionCookieName } from '@/lib/session-cookie';

// Ends this HEISEI session only. The server-side session is destroyed before the
// cookie is cleared.
export async function POST(request: NextRequest) {
  return handleMutation(request, async (service) => {
    const sessionId = readSessionId(request);
    if (sessionId) await service.logout(sessionId);
    const response = reply({ data: { authenticated: false } });
    clearCookie(response, sessionCookieName());
    return response;
  });
}
