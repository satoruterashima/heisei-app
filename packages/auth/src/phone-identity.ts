// Duplicate-phone detection without storing phone numbers. Only a keyed HMAC of
// the normalized number is persisted.

/** Japanese mobile numbers only, as E.164. Returns null for anything else. */
export function normalizeJapaneseMobile(input: string): string | null {
  const digits = input.normalize('NFKC').replace(/[\s\-()‐−ー]/gu, '');
  const national = digits.startsWith('+81') ? `0${digits.slice(3)}` : digits;
  if (!/^0[789]0\d{8}$/u.test(national)) return null;
  return `+81${national.slice(1)}`;
}

export type PhoneHmacKey = { version: string; secret: Uint8Array };

/**
 * One digest per active key. During a key rotation both keys stay active, so the
 * same number cannot be registered twice under a new key.
 */
export async function phoneDigests(e164: string, keys: readonly PhoneHmacKey[]): Promise<Array<{ version: string; digest: string }>> {
  if (keys.length === 0) throw new Error('At least one phone HMAC key is required');
  if (new Set(keys.map((key) => key.version)).size !== keys.length) throw new Error('Phone HMAC key versions must be unique');
  return Promise.all(keys.map(async ({ version, secret }) => {
    if (!/^[a-z0-9-]{1,16}$/u.test(version) || secret.byteLength < 32) throw new Error('Invalid phone HMAC key');
    const key = await crypto.subtle.importKey('raw', secret as unknown as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(e164) as unknown as BufferSource);
    return { version, digest: [...new Uint8Array(mac)].map((byte) => byte.toString(16).padStart(2, '0')).join('') };
  }));
}
