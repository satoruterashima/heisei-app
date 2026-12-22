import { describe, expect, it } from 'vitest';

import { JwksJwtVerifier, type JwksJwtVerifierOptions } from '../packages/auth/src/jwt.js';
import { normalizeJapaneseMobile, phoneDigests } from '../packages/auth/src/phone-identity.js';

const ISSUER = 'https://issuer.test';
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

async function setup(options: Partial<JwksJwtVerifierOptions> = {}) {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true, ['sign', 'verify'],
  );
  const jwk = { ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid: 'k1' };
  const verifier = new JwksJwtVerifier({
    issuer: ISSUER, audience: 'client-1', jwksUri: `${ISSUER}/jwks`,
    fetcher: async () => new Response(JSON.stringify({ keys: [jwk] })), ...options,
  });
  const token = async (claims: Record<string, unknown>) => {
    const input = `${encode({ alg: 'RS256', kid: 'k1' })}.${encode({ iss: ISSUER, sub: 'user-1', exp: Math.floor(Date.now() / 1000) + 60, ...claims })}`;
    const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, new TextEncoder().encode(input));
    return `${input}.${Buffer.from(signature).toString('base64url')}`;
  };
  return { verifier, token };
}

describe('token purpose checks', () => {
  it('supports access tokens that name the client in client_id instead of aud', async () => {
    const { verifier, token } = await setup({ audienceClaim: 'client_id', requiredClaims: { token_use: 'access' } });
    await expect(verifier.verify(await token({ client_id: 'client-1', token_use: 'access' }))).resolves.toMatchObject({ aud: 'client-1' });
    await expect(verifier.verify(await token({ client_id: 'client-1', token_use: 'id' }))).rejects.toMatchObject({ reason: 'claims_invalid' });
    await expect(verifier.verify(await token({ aud: 'client-1', token_use: 'access' }))).rejects.toMatchObject({ reason: 'claims_invalid' });
    await expect(verifier.verify(await token({ client_id: 'client-2', token_use: 'access' }))).rejects.toMatchObject({ reason: 'claims_invalid' });
  });

  it('reads verification claims only when they are literally true', async () => {
    const { verifier, token } = await setup();
    await expect(verifier.verify(await token({ aud: 'client-1', email_verified: true, auth_time: 100 }))).resolves.toMatchObject({ emailVerified: true, authTime: 100 });
    const claims = await verifier.verify(await token({ aud: 'client-1', email_verified: 'true', phone_number_verified: 1 }));
    expect(claims.emailVerified).toBeUndefined();
    expect(claims.phoneVerified).toBeUndefined();
  });

  it('never takes the issuer or key location from the token', async () => {
    const { verifier, token } = await setup();
    await expect(verifier.verify(await token({ aud: 'client-1', iss: 'https://evil.test', jku: 'https://evil.test/jwks' }))).rejects.toMatchObject({ reason: 'claims_invalid' });
  });
});

describe('phone identity', () => {
  // Fictitious numbers.
  it.each(['090-0000-0000', '+81 90 0000 0000', '０９０（0000）0000'])('normalises %s to one form', (input) => {
    expect(normalizeJapaneseMobile(input)).toBe('+819000000000');
  });

  it.each(['', '03-0000-0000', '090-000-000', '+1 202 555 0100', '090-0000-0000x'])('rejects %j', (input) => {
    expect(normalizeJapaneseMobile(input)).toBeNull();
  });

  it('produces a keyed digest per active key version', async () => {
    const keys = [{ version: 'v1', secret: new Uint8Array(32).fill(1) }, { version: 'v2', secret: new Uint8Array(32).fill(2) }];
    const digests = await phoneDigests('+819000000000', keys);
    expect(digests.map((entry) => entry.version)).toEqual(['v1', 'v2']);
    expect(new Set(digests.map((entry) => entry.digest)).size).toBe(2);
    expect(JSON.stringify(digests)).not.toContain('9000000000');
    await expect(phoneDigests('+819000000000', [{ version: 'v1', secret: new Uint8Array(8) }])).rejects.toThrow();
    await expect(phoneDigests('+819000000000', [keys[0], keys[0]])).rejects.toThrow();
  });
});
