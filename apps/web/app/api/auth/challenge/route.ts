import type { NextRequest } from 'next/server';

import { errorReply, handleMutation, reply } from '@/lib/auth/http';
import { CHALLENGE_COOKIE_NAME, cookieAttributes } from '@/lib/session-cookie';

export async function POST(request: NextRequest) {
  return handleMutation(request, async (service) => {
    if (!service.available) return errorReply('provider_unavailable', 503);
    const challenge = await service.issueChallenge();
    const response = reply({ data: { challenge } });
    response.cookies.set(CHALLENGE_COOKIE_NAME, challenge, cookieAttributes(service.config.challengeMs / 1000));
    return response;
  }, 'challenge');
}
