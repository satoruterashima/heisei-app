import { bindings, defineConfig, defineWorker, exports } from 'cf/config';

// Cloudflare Workers configuration for the vinext build (ADR-0004). Nothing here
// deploys or creates resources; `vite build` and `vinext preview` use it locally.
//
// APP_ORIGIN is the app's own origin, used by the CSRF Origin check. It is taken
// from the environment of the build/deploy command and becomes a Worker variable.
// When it is unset the binding is omitted and state-changing routes answer 500.
// The other variables are optional. HEISEI_TEST_AUTH has no effect on a
// production build, which does not contain the test authentication code.
const optional = ['APP_ORIGIN', 'HEISEI_SESSION_IDLE_SECONDS', 'HEISEI_SESSION_ABSOLUTE_SECONDS', 'HEISEI_TEST_AUTH', 'HEISEI_AUTH_PROVIDER', 'FIREBASE_PROJECT_ID', 'FIREBASE_WEB_API_KEY', 'HEISEI_API_BASE_URL'];
const variables = Object.fromEntries(
  optional.flatMap((name) => {
    const value = process.env[name];
    return value ? [[name, bindings.text(value)]] : [];
  }),
);

export default defineConfig({
  worker: defineWorker({
    name: 'heisei-web',
    entrypoint: './worker/index.ts',
    compatibilityDate: '2026-12-20',
    compatibilityFlags: ['nodejs_compat'],
    assets: {
      htmlHandling: 'none',
      notFoundHandling: 'none',
      runWorkerFirst: ['/*', '!/_next/static/*', '!/*/_next/static/*'],
    },
    exports: {
      SessionDO: exports.durableObject({ storage: 'sqlite' }),
      UserSessionsDO: exports.durableObject({ storage: 'sqlite' }),
      OneTimeDO: exports.durableObject({ storage: 'sqlite' }),
      RateLimitDO: exports.durableObject({ storage: 'sqlite' }),
    },
    env: {
      ASSETS: bindings.assets(),
      ...variables,
    },
  }),
});
