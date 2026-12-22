import type { NextRequest } from 'next/server';

import { clearCookie, handleMutation, readSessionId, reply } from '@/lib/auth/http';
import { sessionCookieName } from '@/lib/session-cookie';

export async function POST(request: NextRequest) {
  return handleMutation(request, async (service) => {
    const providerRevocation = await service.logoutEverywhere(readSessionId(request));
    const response = reply({ data: { authenticated: false, providerRevocation } });
    clearCookie(response, sessionCookieName());
    return response;
  });
}
