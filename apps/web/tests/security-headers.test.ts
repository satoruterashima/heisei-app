import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { STATIC_SECURITY_HEADERS, contentSecurityPolicy, createNonce } from '../lib/security-headers';

describe('content security policy', () => {
  const production = contentSecurityPolicy('abc123', false);
  const directive = (policy: string, name: string) => policy.split('; ').find((item) => item.startsWith(`${name} `)) ?? '';

  it('allows scripts by nonce only, without unsafe-inline or unsafe-eval, in production', () => {
    const script = directive(production, 'script-src');
    expect(script).toContain("'nonce-abc123'");
    expect(production).not.toContain("'unsafe-inline'");
    expect(production).not.toContain("'unsafe-eval'");
    expect(script).not.toMatch(/https?:|\*/u);
  });

  it('allows nothing outside this origin', () => {
    expect(production).not.toMatch(/https?:\/\/|\*/u);
    expect(directive(production, 'connect-src')).toBe("connect-src 'self'");
  });

  it('opens only the two Firebase API hosts, and only in connect-src, when Firebase is the provider', () => {
    const policy = contentSecurityPolicy('abc123', false, { firebase: true });
    expect(directive(policy, 'connect-src')).toBe("connect-src 'self' https://identitytoolkit.googleapis.com https://securetoken.googleapis.com");
    const others = policy.split('; ').filter((item) => !item.startsWith('connect-src ')).join('; ');
    expect(others).not.toMatch(/https?:\/\/|\*/u);
    expect(policy).not.toContain("'unsafe-inline'");
    expect(policy).not.toContain("'unsafe-eval'");
  });

  it('closes plugins, base tag, form targets and framing', () => {
    expect(production).toContain("object-src 'none'");
    expect(production).toContain("base-uri 'self'");
    expect(production).toContain("form-action 'self'");
    expect(production).toContain("frame-ancestors 'none'");
  });

  it('adds eval and inline styles in development only', () => {
    const development = contentSecurityPolicy('abc123', true);
    expect(development).toContain("'unsafe-eval'");
    expect(production).not.toContain("'unsafe-eval'");
  });

  it('issues a different nonce every time', () => {
    expect(new Set(Array.from({ length: 50 }, createNonce)).size).toBe(50);
  });

  it('keeps next.config.mjs in step with the fixed headers', () => {
    const source = readFileSync(fileURLToPath(new URL('../next.config.mjs', import.meta.url)), 'utf8');
    for (const { key, value } of STATIC_SECURITY_HEADERS) expect(source).toContain(`{ key: '${key}', value: '${value}' }`);
    expect(source).toContain('productionBrowserSourceMaps: false');
  });
});
