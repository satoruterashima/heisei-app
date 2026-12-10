import { NextRequest, NextResponse } from 'next/server';

import { sessionStore } from '@/lib/session-store';
import { SESSION_COOKIE_NAME } from '@/lib/session-cookie';

// Read-only session-status check. Deliberately returns only a boolean (and, once a
// real profile/display-name source exists, perhaps a display name) -- never the
// bearerToken, userId internals, or any other session-record field. The browser must
// never be able to read anything from this response that it could replay as a
// credential elsewhere.
export async function GET(request: NextRequest) {
  const sessionId = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  const session = sessionId ? await sessionStore.get(sessionId) : null;

  return NextResponse.json(
    { data: { authenticated: session !== null } },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }, // never cache a session-status response (design doc section 5 / PWA section 6)
  );
}
