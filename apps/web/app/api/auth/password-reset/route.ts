import type { NextRequest } from 'next/server';

import { errorReply, handleMutation, reply } from '@/lib/auth/http';

// Requests a password-reset email. The answer is the same whether or not the address has an
// account, so this cannot be used to find out who is registered. Limited per caller and overall.
export async function POST(request: NextRequest) {
  return handleMutation(request, async (service) => {
    const body = (await request.json().catch(() => null)) as { email?: unknown } | null;
    if (!body || typeof body.email !== 'string' || body.email.length > 254) return errorReply('invalid_request', 400);
    await service.requestPasswordReset(body.email.trim());
    return reply({ data: { requested: true } }, 202);
  }, 'reset');
}
