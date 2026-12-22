import { afterEach, describe, expect, it, vi } from 'vitest';

import { firebaseSessionService } from '../lib/auth/firebase-runtime';
import { getSessionService } from '../lib/auth/runtime';
import { memoryStores } from '../lib/auth/testing/memory-stores';

const env = { HEISEI_AUTH_PROVIDER: 'firebase', FIREBASE_PROJECT_ID: 'heisei-test-project', FIREBASE_WEB_API_KEY: 'AIzaFakeKeyForTestsOnly000000000', HEISEI_API_BASE_URL: 'https://api.heisei.test' };
const namespaces = () => memoryStores(Date.now).namespaces;

afterEach(() => {
  vi.unstubAllEnvs();
  delete (globalThis as { __HEISEI_SESSION_NAMESPACES__?: unknown }).__HEISEI_SESSION_NAMESPACES__;
});

describe('Firebase runtime wiring', () => {
  it('is available only when every required variable is present and valid', () => {
    expect(firebaseSessionService(namespaces(), env)?.available).toBe(true);
    for (const name of ['HEISEI_AUTH_PROVIDER', 'FIREBASE_PROJECT_ID', 'FIREBASE_WEB_API_KEY', 'HEISEI_API_BASE_URL']) {
      expect(firebaseSessionService(namespaces(), { ...env, [name]: undefined })).toBeNull();
    }
    expect(firebaseSessionService(namespaces(), { ...env, HEISEI_AUTH_PROVIDER: 'test' })).toBeNull();
  });

  it('refuses a malformed project, key, or a non-TLS / credentialed API address', () => {
    expect(firebaseSessionService(namespaces(), { ...env, FIREBASE_PROJECT_ID: 'https://evil.test' })).toBeNull();
    expect(firebaseSessionService(namespaces(), { ...env, FIREBASE_WEB_API_KEY: 'short' })).toBeNull();
    expect(firebaseSessionService(namespaces(), { ...env, HEISEI_API_BASE_URL: 'http://api.heisei.test' })).toBeNull();
    expect(firebaseSessionService(namespaces(), { ...env, HEISEI_API_BASE_URL: 'https://user:pw@api.heisei.test' })).toBeNull();
    expect(firebaseSessionService(namespaces(), { ...env, HEISEI_API_BASE_URL: 'not a url' })).toBeNull();
  });
});

describe('production never uses test authentication', () => {
  it('ignores HEISEI_TEST_AUTH and a planted test service in a production runtime, leaving sign-in unavailable', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('HEISEI_TEST_AUTH', '1');
    (globalThis as { __HEISEI_TEST_SERVICE__?: unknown }).__HEISEI_TEST_SERVICE__ = { planted: true };
    (globalThis as { __HEISEI_SESSION_NAMESPACES__?: unknown }).__HEISEI_SESSION_NAMESPACES__ = namespaces();
    try {
      const service = await getSessionService();
      expect(service).not.toBeNull();
      expect((service as { planted?: boolean }).planted).toBeUndefined();
      expect(service!.available).toBe(false);
    } finally {
      delete (globalThis as { __HEISEI_TEST_SERVICE__?: unknown }).__HEISEI_TEST_SERVICE__;
    }
  });
});
