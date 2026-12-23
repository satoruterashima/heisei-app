import type { NextRequest } from 'next/server';

import { AuthError } from '@/lib/auth/session-service';
import { errorReply, handleMutation, readSessionId, reply } from '@/lib/auth/http';
import { callerKey } from '@/lib/auth/rate-limit';
import { phoneVerification } from '@/lib/auth/phone-runtime';

// Asks for a verification code by SMS. Until an SMS provider, its budget and its limits are
// approved there is no sender: outside local test runs this answers 503 and nothing is sent.
export async function POST(request: NextRequest) {
  return handleMutation(request, async (service) => {
    const phone = await phoneVerification();
    if (!phone) return errorReply('provider_unavailable', 503);
    const session = await service.authenticate(readSessionId(request), { touch: false });
    if (!session) throw new AuthError('unauthenticated');
    const body = (await request.json().catch(() => null)) as { phone?: unknown; botToken?: unknown } | null;
    if (!body || typeof body.phone !== 'string' || body.phone.length > 32 || (body.botToken !== undefined && (typeof body.botToken !== 'string' || body.botToken.length > 2048))) {
      return errorReply('invalid_request', 400);
    }
    const result = await phone.request({ accountId: session.accountId, phone: body.phone, ip: callerKey(request), ...(body.botToken ? { botToken: body.botToken } : {}) });
    if (result.status === 'sent') return reply({ data: { status: 'sent' } });
    if (result.status === 'rate_limited') {
      const response = reply({ error: { code: 'sms_rate_limited', scope: result.scope } }, 429);
      response.headers.set('Retry-After', String(result.retryAfterSeconds));
      return response;
    }
    if (result.status === 'rejected') return reply({ error: { code: `sms_${result.reason}` } }, 422);
    return errorReply('sms_unavailable', 503);
  }, 'verification');
}
