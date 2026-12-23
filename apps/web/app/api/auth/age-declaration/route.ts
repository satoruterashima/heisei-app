import type { NextRequest } from 'next/server';

import { handleMutation, readSessionId, reply } from '@/lib/auth/http';

// "I am 18 or older": a declaration, nothing more. The body is not read; the level the database
// derives from it is returned. Age verification and identity verification are separate procedures.
export async function POST(request: NextRequest) {
  return handleMutation(request, async (service) => {
    const { authLevel } = await service.declareAge(readSessionId(request));
    return reply({ data: { authLevel } });
  }, 'verification');
}
