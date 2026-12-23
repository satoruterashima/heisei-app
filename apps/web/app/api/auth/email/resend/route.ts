import type { NextRequest } from 'next/server';

import { handleMutation, readSessionId, reply } from '@/lib/auth/http';

// Resends the verification email for the signed-in account. The request goes through HEISEI so that
// HEISEI's own limit (per session and overall) applies; nothing in the body is read.
export async function POST(request: NextRequest) {
  return handleMutation(request, async (service) => {
    await service.resendVerificationEmail(readSessionId(request));
    return reply({ data: { requested: true } }, 202);
  });
}
