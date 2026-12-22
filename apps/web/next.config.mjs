// resolveAlias values are resolved relative to THIS config file's directory (apps/web),
// not relative to the file containing the matched import specifier
// (packages/validation/src) -- confirmed empirically. A path relative to apps/web
// (forward slashes) resolves correctly AND is treated as part of the normal
// (non-external) module graph, unlike an absolute path or file:// URL, both of which
// resolve the file correctly but then fail at the chunking stage ("the chunking
// context (unknown) does not support external modules") because Turbopack treats
// anything outside its detected project root addressed by a fully-resolved path as
// external. A plain relative-from-apps/web specifier avoids that classification.
const validationSrc = (file) => `../../packages/validation/src/${file}`;
const authSrc = (file) => `../../packages/auth/src/${file}`;

// The same list as STATIC_SECURITY_HEADERS in lib/security-headers.ts (kept in sync by
// tests/security-headers.test.ts), written out because this file cannot import TypeScript.
const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
  { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Browsers must not be able to fetch server-side sourcemaps or ship client ones.
  productionBrowserSourceMaps: false,
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
  // Workspace packages (@heisei/domain, @heisei/theme, @heisei/validation) ship raw
  // TypeScript source (main/types point at ./src/index.ts), so Next must transpile
  // them itself rather than expecting pre-built JS, same as apps/mobile does via Metro.
  transpilePackages: ['@heisei/auth', '@heisei/domain', '@heisei/theme', '@heisei/validation'],
  // Next.js 16 defaults to Turbopack, which does not read a webpack() function at all
  // (confirmed: Next.js 16 docs state "Turbopack replaces webpack, so webpack() configs
  // are not recognized"). The previous Next 14 / webpack-era fix lived here as a
  // `webpack(config) { config.resolve.extensionAlias = ... }` function; see git history
  // for that exact code. Turbopack has no equivalent to webpack's resolve.extensionAlias
  // (confirmed open gap, tracked at github.com/vercel/next.js/issues/82945): it cannot
  // resolve a NodeNext-style `./foo.js` specifier to a sibling `foo.ts` file on its own.
  // @heisei/validation/src/index.ts does exactly this
  // (`export * from './report-security.js'`, `'./secret-report-key-provider.js'`), which
  // apps/api/packages/validation's own consumers (tsc, Vitest, Wrangler/esbuild) all
  // resolve correctly already, so the fix belongs here in apps/web's bundler config, not
  // in that shared, already-tested source file. See docs/architecture/
  // 2026-12-web-runtime-validation.md for the full diagnosis.
  turbopack: {
    resolveAlias: {
      './report-security.js': validationSrc('report-security.ts'),
      './secret-report-key-provider.js': validationSrc('secret-report-key-provider.ts'),
      // packages/auth/src/firebase.ts (WEB-004-B) imports its two sibling modules the same way.
      './jwt.js': authSrc('jwt.ts'),
      './provider.js': authSrc('provider.ts'),
      './phone-identity.js': authSrc('phone-identity.ts'),
    },
  },
};

export default nextConfig;
