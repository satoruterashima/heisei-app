import type { NextRequest } from 'next/server';

import { errorReply, handleRead, readSessionId, reply } from '@/lib/auth/http';

// Which kinds of evidence the signed-in account holds. States only, no identifiers.
export async function GET(request: NextRequest) {
  return handleRead(async (service) => {
    const status = await service.verificationStatus(readSessionId(request));
    if (!status) return errorReply('provider_unavailable', 503);
    return reply({ data: status });
  });
}
