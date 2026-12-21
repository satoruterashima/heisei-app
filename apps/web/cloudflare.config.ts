import { bindings, defineConfig, defineWorker } from 'cf/config';

// Cloudflare Workers configuration for the vinext build (ADR-0004). Nothing here
// deploys or creates resources; `vite build` and `vinext preview` use it locally.
//
// APP_ORIGIN is the app's own origin, used by the CSRF Origin check. It is taken
// from the environment of the build/deploy command and becomes a Worker variable.
// When it is unset the binding is omitted and state-changing routes answer 500.
const appOrigin = process.env.APP_ORIGIN;

export default defineConfig({
  worker: defineWorker({
    name: 'heisei-web',
    entrypoint: 'vinext/server/fetch-handler',
    compatibilityDate: '2026-12-20',
    compatibilityFlags: ['nodejs_compat'],
    assets: {
      htmlHandling: 'none',
      notFoundHandling: 'none',
      runWorkerFirst: ['/*', '!/_next/static/*', '!/*/_next/static/*'],
    },
    env: {
      ASSETS: bindings.assets(),
      ...(appOrigin ? { APP_ORIGIN: bindings.text(appOrigin) } : {}),
    },
  }),
});
