// Gives every page request its own CSP nonce. The nonce goes into the request
// headers too, which is where Next.js and vinext read it to tag their own scripts.

import { NextResponse, type NextRequest } from 'next/server';

import { contentSecurityPolicy, createNonce } from './lib/security-headers';

export function proxy(request: NextRequest) {
  const nonce = createNonce();
  const policy = contentSecurityPolicy(nonce, process.env.NODE_ENV !== 'production', { firebase: process.env.HEISEI_AUTH_PROVIDER === 'firebase' });
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('content-security-policy', policy);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('content-security-policy', policy);
  return response;
}

export const config = {
  matcher: [
    {
      source: '/((?!_next/static|_next/image|icons/|sw\\.js|favicon\\.ico).*)',
      missing: [{ type: 'header', key: 'next-router-prefetch' }, { type: 'header', key: 'purpose', value: 'prefetch' }],
    },
  ],
};
