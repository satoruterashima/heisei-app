import type { NextRequest } from 'next/server';

import { AuthError } from '@/lib/auth/session-service';
import { errorReply, handleMutation, readSessionId, reply } from '@/lib/auth/http';
import { phoneVerification } from '@/lib/auth/phone-runtime';

// Checks the code. The level is never set here: a verified number is recorded as evidence and
// the level is recomputed from the evidence.
export async function POST(request: NextRequest) {
  return handleMutation(request, async (service) => {
    const phone = await phoneVerification();
    if (!phone) return errorReply('provider_unavailable', 503);
    const session = await service.authenticate(readSessionId(request), { touch: false });
    if (!session) throw new AuthError('unauthenticated');
    const body = (await request.json().catch(() => null)) as { phone?: unknown; code?: unknown } | null;
    if (!body || typeof body.phone !== 'string' || body.phone.length > 32 || typeof body.code !== 'string' || body.code.length > 12) return errorReply('invalid_request', 400);
    const result = await phone.verify({ accountId: session.accountId, phone: body.phone, code: body.code });
    if (result.status === 'verified') return reply({ data: { status: 'verified' } });
    if (result.status === 'rejected') return reply({ error: { code: `sms_${result.reason}` } }, 422);
    return errorReply('sms_unavailable', 503);
  }, 'verification');
}
