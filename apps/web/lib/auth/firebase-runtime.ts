// Builds the session service for the Firebase provider from the Worker's variables.
//
// Returns null (sign-in unavailable) unless every required value is present and valid. It
// never falls back to test authentication and never invents a value. Creating the Firebase
// project and these variables is a separate CEO approval; until then this is not configured.
//
// What is deliberately missing: administrator credentials. Without them the provider cannot
// look up account state or revoke refresh tokens, so "log out everywhere" and suspension
// report the provider side as 'pending' (HEISEI's own revocation is complete either way).

import { createFirebaseAuthProvider } from '@heisei/auth/firebase';

import { apiAccountDirectory } from './api-accounts';
import { sessionConfig } from './config';
import type { SessionNamespaces } from './session-core';
import { SessionService } from './session-service';

export type FirebaseEnv = Record<string, string | undefined>;

export function firebaseSessionService(namespaces: SessionNamespaces, env: FirebaseEnv, fetcher?: typeof fetch): SessionService | null {
  if (env.HEISEI_AUTH_PROVIDER !== 'firebase') return null;
  const { FIREBASE_PROJECT_ID: projectId, FIREBASE_WEB_API_KEY: webApiKey, HEISEI_API_BASE_URL: apiBaseUrl } = env;
  if (!projectId || !webApiKey || !apiBaseUrl) return null;
  try {
    // The BFF forwards the user's ID token to the API, so the API must be reached over TLS.
    const api = new URL(apiBaseUrl);
    if (api.protocol !== 'https:' || api.username || api.password) return null;
    const provider = createFirebaseAuthProvider({ projectId, webApiKey, ...(fetcher ? { fetcher } : {}) });
    const accounts = apiAccountDirectory({ baseUrl: api.origin, ...(fetcher ? { fetcher: (request: Request) => fetcher(request) } : {}) });
    return new SessionService(namespaces, provider, accounts, sessionConfig(env));
  } catch {
    return null;
  }
}
