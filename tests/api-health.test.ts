import { afterEach, describe, expect, it, vi } from 'vitest';
import app, { createApiApp } from '../apps/api/src/index';

afterEach(() => {
  vi.useRealTimers();
});

describe('GET /health', () => {
  it('returns the service identity and current timestamp as JSON', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-22T00:00:00Z'));
    const response = await app.request('/health');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(await response.json()).toEqual({
      status: 'ok',
      service: 'HEISEI API',
      timestamp: '2026-10-22T00:00:00.000Z',
    });
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('responds to CORS preflight without requiring external services', async () => {
    const response = await app.request('/health', {
      method: 'OPTIONS',
      headers: { Origin: 'https://example.test', 'Access-Control-Request-Method': 'GET' },
    });
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    expect(response.headers.get('access-control-allow-methods')).toContain('GET');
  });
});

describe('CORS', () => {
  const allowed = 'https://app.example.test';
  const preflight = (target: ReturnType<typeof createApiApp>, origin: string) => target.request('/api/v1/profile', {
    method: 'OPTIONS',
    headers: { Origin: origin, 'Access-Control-Request-Method': 'PATCH', 'Access-Control-Request-Headers': 'authorization,content-type' },
  });

  it('allows only a listed origin, without credentials', async () => {
    const target = createApiApp({ allowedOrigins: [allowed, 'http://localhost:3000'] });
    for (const origin of [allowed, 'http://localhost:3000']) {
      const response = await preflight(target, origin);
      expect(response.status).toBe(204);
      expect(response.headers.get('access-control-allow-origin')).toBe(origin);
      expect(response.headers.get('access-control-allow-headers')).toContain('Authorization');
      expect(response.headers.get('access-control-allow-credentials')).toBeNull();
    }
    for (const origin of ['https://evil.example.test', `${allowed}.evil.test`, 'null']) {
      expect((await preflight(target, origin)).headers.get('access-control-allow-origin')).toBeNull();
    }
  });

  it.each(['*', 'null', 'app.example.test', 'https://app.example.test/', 'https://app.example.test/path', 'http://app.example.test'])('ignores the unusable setting %s', async (setting) => {
    const target = createApiApp({ allowedOrigins: [setting] });
    for (const origin of [setting, allowed]) {
      expect((await preflight(target, origin)).headers.get('access-control-allow-origin')).toBeNull();
    }
  });

  it('serves server-to-server requests that carry no Origin, and still requires a token', async () => {
    const target = createApiApp({ allowedOrigins: [allowed] });
    expect((await target.request('/health')).status).toBe(200);
    expect((await target.request('/api/v1/profile', { headers: { Origin: allowed } })).status).toBe(401);
  });
});
