import { NextRequest, NextResponse } from 'next/server';

import { sessionStore } from '@/lib/session-store';
import { SESSION_COOKIE_NAME } from '@/lib/session-cookie';
import { checkSameOrigin } from '@/lib/origin-guard';

// Logout is a state-changing POST, so it goes through the same Origin check every
// BFF mutation route should use (design doc section 2). NEXT_PUBLIC_APP_ORIGIN must be
// set at deploy time to the app's own origin; falling back to the request's own Origin
// here would defeat the check, so an unset env var fails closed instead.
export async function POST(request: NextRequest) {
  const allowedOrigin = process.env.NEXT_PUBLIC_APP_ORIGIN;
  if (!allowedOrigin) {
    return NextResponse.json({ error: { code: 'misconfigured', message: 'NEXT_PUBLIC_APP_ORIGIN is not set' } }, { status: 500 });
  }
  const originCheck = checkSameOrigin(request, allowedOrigin);
  if (!originCheck.ok) {
    return NextResponse.json({ error: { code: 'forbidden', message: 'Origin check failed' } }, { status: 403 });
  }

  const sessionId = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  if (sessionId) {
    // Immediate, strongly-consistent revocation: see session-store.ts's note on why
    // this store class (and its real Durable-Object-backed replacement) must not be
    // swapped for an eventually-consistent store like Workers KV.
    await sessionStore.destroy(sessionId);
  }

  const response = NextResponse.json({ data: { authenticated: false } }, { status: 200 });
  response.cookies.delete(SESSION_COOKIE_NAME);
  return response;
}
