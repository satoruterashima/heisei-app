import { NextRequest, NextResponse } from 'next/server';

import { sessionStore } from '@/lib/session-store';
import { SESSION_COOKIE_NAME } from '@/lib/session-cookie';
import { checkSameOrigin } from '@/lib/origin-guard';

// Reference shape for every future authenticated, state-changing BFF route (the
// pattern Issue #44's eventual write-side equivalents, and any other Next.js ->
// apps/api proxy route, should follow). This route itself does nothing real: it does
// NOT call apps/api. It exists to contract-test the three checks every such route
// must perform, in order, before doing any real work:
//   1. Origin check (CSRF defense-in-depth, independent of SameSite=Strict)
//   2. Session-cookie presence and validity (authentication)
//   3. (not shown here) authorization -- the real route would then call apps/api with
//      the session's stored bearerToken and let packages/auth's existing
//      AccessPolicyService make the authorization decision server-side, exactly as it
//      already does for apps/mobile. No new authorization logic belongs in apps/web.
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
  const session = sessionId ? await sessionStore.get(sessionId) : null;
  if (!session) {
    return NextResponse.json({ error: { code: 'unauthorized', message: 'No active session' } }, { status: 401 });
  }

  // A real route would do something like:
  //   const upstream = await fetch(`${process.env.HEISEI_API_BASE_URL}/api/v1/...`, {
  //     method: 'POST',
  //     headers: { authorization: `Bearer ${session.bearerToken}`, 'content-type': 'application/json' },
  //     body: JSON.stringify(await request.json()),
  //   });
  // deliberately not implemented here -- see the design doc for why this stays a
  // placeholder until Issue #44 (or another concrete API) is the thing being wired up.
  return NextResponse.json({ data: { accepted: true, note: 'prototype only, no upstream call made' } }, { status: 200 });
}
