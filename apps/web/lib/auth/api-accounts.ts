// AccountDirectory backed by apps/api. The BFF holds no database credentials: it
// forwards the provider's identity token and the API verifies it again, so the
// issuer and subject that reach the database always come from a verified token.

import type { ExternalIdentity } from '@heisei/auth/provider';

import { AuthError, type Account, type AccountDirectory } from './session-service';

type Fetcher = (request: Request) => Promise<Response>;

const STATUSES = ['active', 'ai_suspended', 'suspended', 'banned'] as const;

function accountFrom(id: unknown, status: unknown): Account | null {
  if (typeof id !== 'string' || !STATUSES.includes(status as Account['status'])) return null;
  return { id, status: status as Account['status'] };
}

export function apiAccountDirectory(options: { baseUrl: string; fetcher?: Fetcher; timeoutMs?: number }): AccountDirectory {
  const base = options.baseUrl.replace(/\/+$/u, '');
  const send = async (path: string, init: { method: string; token: string; body?: string }): Promise<Response> => {
    const request = new Request(`${base}${path}`, {
      method: init.method,
      headers: { authorization: `Bearer ${init.token}`, accept: 'application/json', ...(init.body === undefined ? {} : { 'content-type': 'application/json' }) },
      signal: AbortSignal.timeout(options.timeoutMs ?? 5000),
      ...(init.body === undefined ? {} : { body: init.body }),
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
    async syncEvidence(_identity: ExternalIdentity, token: string) {
      const response = await send('/api/v1/account/evidence', { method: 'POST', token });
      if (response.ok) return;
      const code = ((await response.json().catch(() => null)) as { error?: { code?: unknown } } | null)?.error?.code;
      if (response.status === 401) throw new AuthError('credential_rejected');
      if (response.status === 404 || code === 'identity_not_found') throw new AuthError('not_registered');
      if (code === 'credential_revoked') throw new AuthError('reauthentication_required');
      if (code === 'account_not_active') throw new AuthError('account_not_active');
      throw new Error('evidence_unavailable');
    },
    async declareAge(token: string) {
      const response = await send('/api/v1/account/age-declaration', { method: 'POST', token, body: JSON.stringify({ over18: true }) });
      if (response.status === 401) throw new AuthError('unauthenticated');
      if (response.status === 403) {
        const code = ((await response.json().catch(() => null)) as { error?: { code?: unknown } } | null)?.error?.code;
        throw new AuthError(code === 'account_not_active' ? 'account_not_active' : 'email_not_verified');
      }
      if (!response.ok) throw new Error('declaration_unavailable');
      const body = (await response.json()) as { data?: { authLevel?: unknown } };
      if (typeof body.data?.authLevel !== 'number') throw new Error('declaration_invalid');
      return { authLevel: body.data.authLevel };
    },
    async status(token: string) {
      const response = await send('/api/v1/account/verification-status', { method: 'GET', token });
      if (response.status === 401 || response.status === 403) throw new AuthError('unauthenticated');
      if (!response.ok) throw new Error('status_unavailable');
      const body = (await response.json()) as { data?: { authLevel?: unknown; evidence?: unknown } };
      const evidence = body.data?.evidence;
      if (typeof body.data?.authLevel !== 'number' || !Array.isArray(evidence) || !evidence.every((kind) => typeof kind === 'string')) throw new Error('status_invalid');
      return { authLevel: body.data.authLevel, evidence: evidence as string[] };
    },
    async requestRevocation(token: string) {
      const response = await send('/api/v1/account/provider-revocation', { method: 'POST', token });
      if (!response.ok) throw new Error('revocation_unavailable');
      // 202 with nothing recorded means the account had no identity row to revoke: not a recorded request.
      const body = (await response.json().catch(() => null)) as { data?: { recorded?: unknown } } | null;
      if (typeof body?.data?.recorded !== 'number' || body.data.recorded < 1) throw new Error('revocation_not_recorded');
    },
  };
}
