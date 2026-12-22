// Test-only: Firebase-shaped ID tokens signed with a key generated at runtime, and a fake
// network that serves the key set and the refresh endpoint. Contacts nothing.

import { FIREBASE_IDENTITY_TOOLKIT_URL, FIREBASE_JWKS_URL, FIREBASE_TOKEN_URL, createFirebaseAuthProvider, firebaseIssuer, type FirebaseAdminPort } from '@heisei/auth/firebase';

export const FIREBASE_TEST_PROJECT = 'heisei-test-project';
export const FIREBASE_TEST_API_KEY = 'AIzaFakeKeyForTestsOnly000000000';

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/u, '');
const json = (value: unknown) => b64(new TextEncoder().encode(JSON.stringify(value)));

export async function createFirebaseFixture(options: { now: () => number; admin?: FirebaseAdminPort }) {
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwk = { ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid: 'fixture-key', alg: 'RS256', use: 'sig' };
  const network = { jwksDown: false, refreshStatus: 'ok' as 'ok' | 'finished' | 'outage', refreshCalls: 0, requests: [] as string[], oobStatus: 'ok' as 'ok' | 'invalid_token' | 'quota', oobBodies: [] as Array<Record<string, unknown>> };

  const issueToken = async (subject: string, claims: Record<string, unknown> = {}) => {
    const seconds = Math.floor(options.now() / 1000);
    const input = `${json({ alg: 'RS256', kid: 'fixture-key', typ: 'JWT' })}.${json({
      iss: firebaseIssuer(FIREBASE_TEST_PROJECT), aud: FIREBASE_TEST_PROJECT, sub: subject,
      iat: seconds, auth_time: seconds, exp: seconds + 3600, email_verified: false,
      firebase: { sign_in_provider: 'password' }, ...claims,
    })}`;
    const signature = await crypto.subtle.sign({ name: 'RSASSA-PKCS1-v1_5' }, pair.privateKey, new TextEncoder().encode(input));
    return `${input}.${b64(new Uint8Array(signature))}`;
  };

  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    network.requests.push(url.split('?')[0]!);
    if (url === FIREBASE_JWKS_URL) {
      if (network.jwksDown) throw new Error('offline');
      return new Response(JSON.stringify({ keys: [jwk] }));
    }
    if (url.startsWith(`${FIREBASE_TOKEN_URL}?key=`)) {
      network.refreshCalls += 1;
      if (network.refreshStatus === 'outage') return new Response('{}', { status: 503 });
      if (network.refreshStatus === 'finished') return new Response(JSON.stringify({ error: { message: 'TOKEN_EXPIRED' } }), { status: 400 });
      const subject = new URLSearchParams(String(init?.body)).get('refresh_token')!.split(':')[1]!;
      return new Response(JSON.stringify({ id_token: await issueToken(subject), refresh_token: `rt:${subject}:next`, user_id: subject }));
    }
    if (url.startsWith(`${FIREBASE_IDENTITY_TOOLKIT_URL}:sendOobCode?key=`)) {
      network.oobBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      if (network.oobStatus === 'invalid_token') return new Response(JSON.stringify({ error: { message: 'INVALID_ID_TOKEN' } }), { status: 400 });
      if (network.oobStatus === 'quota') return new Response(JSON.stringify({ error: { message: 'QUOTA_EXCEEDED' } }), { status: 400 });
      return new Response(JSON.stringify({ email: 'x@example.test' }));
    }
    throw new Error(`unexpected request to ${url}`);
  }) as typeof fetch;

  const provider = createFirebaseAuthProvider({
    projectId: FIREBASE_TEST_PROJECT, webApiKey: FIREBASE_TEST_API_KEY, fetcher, now: options.now,
    ...(options.admin ? { admin: options.admin } : {}),
  });
  return { provider, issueToken, network, fetcher };
}
