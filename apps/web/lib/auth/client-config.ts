// What the browser needs to talk to the sign-in provider. Public values only.

export type FirebaseConfig = { apiKey: string; baseUrl?: string };

export async function loadFirebaseConfig(fetcher: typeof fetch = fetch): Promise<FirebaseConfig | null> {
  try {
    const response = await fetcher('/api/auth/session', { cache: 'no-store' });
    if (!response.ok) return null;
    const firebase = ((await response.json()) as { data?: { firebase?: { apiKey?: unknown; baseUrl?: unknown } } }).data?.firebase;
    if (!firebase || typeof firebase.apiKey !== 'string') return null;
    return { apiKey: firebase.apiKey, ...(typeof firebase.baseUrl === 'string' ? { baseUrl: firebase.baseUrl } : {}) };
  } catch {
    return null;
  }
}

/** POSTs JSON to a HEISEI route and returns its answer. Never caches. */
export async function postJson(url: string, body?: unknown): Promise<{ ok: boolean; status: number; data?: Record<string, unknown>; error?: { code: string; scope?: string } }> {
  try {
    const response = await fetch(url, { method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
    const parsed = (await response.json().catch(() => ({}))) as { data?: Record<string, unknown>; error?: { code: string; scope?: string } };
    return { ok: response.ok, status: response.status, ...(parsed.data ? { data: parsed.data } : {}), ...(parsed.error ? { error: parsed.error } : {}) };
  } catch {
    return { ok: false, status: 0, error: { code: 'unavailable' } };
  }
}
