// Minimal, deliberately no-op service worker.
//
// HEISEI-WEB-001 section 6 explicitly scopes PWA support to manifest + installability
// only, and explicitly says: do not cache authenticated screens, report content,
// personal info, or tokens; offline post storage, background sync, and push
// notifications are out of scope.
//
// This worker registers (satisfying "installability") but intentionally does NOT
// implement a cache or intercept fetches with any caching strategy -- every request
// simply falls through to the network. Once real authenticated pages and the Web
// auth/API boundary (docs/architecture/2026-11-09-web-auth-api-boundary.md) exist,
// a caching strategy can be added deliberately and scoped to safe, non-personal,
// non-authenticated static assets only.

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', () => {
  // No-op: let the browser handle every request normally (no caching).
});
