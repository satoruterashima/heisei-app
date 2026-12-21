// AccountDirectory backed by apps/api. The BFF holds no database credentials: it
// forwards the provider's identity token and the API verifies it again, so the
// issuer and subject that reach the database always come from a verified token.

import type { ExternalIdentity } from '@heisei/auth/provider';

import type { Account, AccountDirectory } from './session-service';

type Fetcher = (request: Request) => Promise<Response>;

const STATUSES = ['active', 'ai_suspended', 'suspended', 'banned'] as const;

function accountFrom(id: unknown, status: unknown): Account | null {
  if (typeof id !== 'string' || !STATUSES.includes(status as Account['status'])) return null;
  return { id, status: status as Account['status'] };
}

export function apiAccountDirectory(options: { baseUrl: string; fetcher?: Fetcher; timeoutMs?: number }): AccountDirectory {
  const base = options.baseUrl.replace(/\/+$/u, '');
  const send = async (path: string, init: { method: string; token: string }): Promise<Response> => {
    const request = new Request(`${base}${path}`, {
      method: init.method,
      headers: { authorization: `Bearer ${init.token}`, accept: 'application/json' },
      signal: AbortSignal.timeout(options.timeoutMs ?? 5000),
    });
    return options.fetcher ? options.fetcher(request) : fetch(request);
  };

  return {
    async register(_identity: ExternalIdentity, token: string) {
      const response = await send('/api/v1/account/register', { method: 'POST', token });
      if (response.status === 409) throw new Error('identity_conflict');
      if (!response.ok) throw new Error('registration_unavailable');
      const body = (await response.json()) as { data?: { account?: { userId?: unknown; status?: unknown } } };
      const account = accountFrom(body.data?.account?.userId, body.data?.account?.status);
      if (!account) throw new Error('registration_invalid');
      return account;
    },
    async find(_identity: ExternalIdentity, token: string) {
      const response = await send('/api/v1/session', { method: 'GET', token });
      // The API answers 401/403 for an identity it has no account for.
      if (response.status === 401 || response.status === 403) return null;
      if (!response.ok) throw new Error('lookup_unavailable');
      const body = (await response.json()) as { data?: { session?: { userId?: unknown; status?: unknown } } };
      return accountFrom(body.data?.session?.userId, body.data?.session?.status);
    },
  };
}
