// Content Security Policy and the other fixed security headers.
//
// The policy is built per request because scripts are allowed by nonce: no
// 'unsafe-inline' and no 'unsafe-eval' for scripts in production. Styles come from
// files only. Nothing outside this origin is allowed; the provider's two API hosts
// are added to connect-src only when HEISEI_AUTH_PROVIDER=firebase. No script, frame or
// image source is opened for it: the browser client uses fetch, not the Firebase SDK.
//
// 'unsafe-eval' and inline styles are added in development only: the dev servers
// need them for hot reload.

/** The only hosts the browser may call for sign-in with Firebase (email and password, REST). */
export const FIREBASE_CONNECT_SOURCES = ['https://identitytoolkit.googleapis.com', 'https://securetoken.googleapis.com'] as const;

export function contentSecurityPolicy(nonce: string, development: boolean, options: { firebase?: boolean } = {}): string {
  const directives: Array<[string, string[]]> = [
    ['default-src', ["'self'"]],
    ['script-src', ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'", ...(development ? ["'unsafe-eval'"] : [])]],
    ['style-src', ["'self'", ...(development ? ["'unsafe-inline'"] : [])]],
    ['img-src', ["'self'", 'data:', 'blob:']],
    ['font-src', ["'self'"]],
    ['connect-src', ["'self'", ...(options.firebase ? FIREBASE_CONNECT_SOURCES : [])]],
    ['manifest-src', ["'self'"]],
    ['worker-src', ["'self'"]],
    ['object-src', ["'none'"]],
    ['base-uri', ["'self'"]],
    ['form-action', ["'self'"]],
    ['frame-ancestors', ["'none'"]],
  ];
  return directives.map(([name, sources]) => `${name} ${sources.join(' ')}`).join('; ');
}

/** Sent on every response, static assets included. */
export const STATIC_SECURITY_HEADERS: ReadonlyArray<{ key: string; value: string }> = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
  { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
];

/** A fresh, unguessable value for every request. */
export function createNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes));
}
