import type { PostgresQueryExecutor, TrustedPostgresExecutor } from './postgres-stores.js';

export type RegisteredAccount = { userId: string; status: string; created: boolean };

/** Raised when the identity cannot be registered without guessing, e.g. its subject is already in use. */
export class AccountConflictError extends Error {
  constructor() {
    super('The external identity conflicts with an existing account');
    this.name = 'AccountConflictError';
  }
}

export type EvidenceSyncResult = { userId: string; authLevel: number; applied: boolean };

/** Why evidence could not be recorded. 'credential_revoked': the credential predates a recorded revocation. */
export class EvidenceRejectedError extends Error {
  constructor(readonly reason: 'identity_not_found' | 'account_not_active' | 'credential_revoked' | 'email_not_verified') {
    super(reason);
    this.name = 'EvidenceRejectedError';
  }
}

export interface AccountRegistry {
  /** Idempotent for one (issuer, subject). Never links accounts by email. */
  register(issuer: string, subject: string, emailVerified: boolean): Promise<RegisteredAccount>;
  /**
   * Records the email evidence of a verified token and recomputes the level from the evidence.
   * `evidenceAt` is the token's iat and `authTime` its auth_time, both in seconds. The level is
   * never an input. An older or repeated token changes nothing (applied = false).
   */
  syncEvidence?(issuer: string, subject: string, emailVerified: boolean, evidenceAt: number, authTime: number): Promise<EvidenceSyncResult>;
  /** Records the "18 or older" self-declaration. Not an age verification. */
  declareAge?(accountId: string): Promise<number>;
  /** The kinds of evidence the account holds (status verified). For display only. */
  evidenceKinds?(accountId: string): Promise<string[]>;
}

export type AccountStatus = 'active' | 'ai_suspended' | 'suspended' | 'banned';
const STATUSES: readonly string[] = ['active', 'ai_suspended', 'suspended', 'banned'];
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu;

/** The database is the source of truth for the account status. */
export class PostgresAccountStatusStore {
  constructor(private readonly executor: TrustedPostgresExecutor) {}

  /** False when the account does not exist. The change is audited in the same transaction. */
  async setStatus(accountId: string, status: AccountStatus, requestId: string): Promise<boolean> {
    if (!UUID.test(accountId) || !STATUSES.includes(status) || !requestId || requestId.length > 128 || !this.executor.withAccountAdmin) {
      throw new Error('account status change is unavailable');
    }
    return this.executor.withAccountAdmin(async (query) => {
      const result = await query.query<{ changed: boolean }>('SELECT heisei_set_account_status($1::uuid, $2, $3) AS changed', [accountId, status, requestId]);
      return result.rows[0]?.changed === true;
    });
  }
}

function validIdentityPart(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 255 && value.trim() === value;
}

/**
 * Registers through the SECURITY DEFINER function of migration 0009. The issuer
 * and subject must come from a verified credential, never from a request body.
 */
export class PostgresAccountRegistry implements AccountRegistry {
  constructor(private readonly executor: TrustedPostgresExecutor) {}

  async register(issuer: string, subject: string, emailVerified: boolean): Promise<RegisteredAccount> {
    if (!validIdentityPart(issuer) || !validIdentityPart(subject) || typeof emailVerified !== 'boolean' || !this.executor.withRegistrar) {
      throw new Error('account registration is unavailable');
    }
    try {
      return await this.executor.withRegistrar(async (query: PostgresQueryExecutor) => {
        const result = await query.query<{ account_id: string; status: string; created: boolean }>(
          'SELECT account_id::text AS account_id, status, created FROM heisei_register_account($1, $2, $3)',
          [issuer, subject, emailVerified],
        );
        const row = result.rows[0];
        if (!row || typeof row.account_id !== 'string') throw new Error('invalid registration row');
        return { userId: row.account_id, status: row.status, created: row.created === true };
      });
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === '23505') throw new AccountConflictError();
      throw error;
    }
  }

  async syncEvidence(issuer: string, subject: string, emailVerified: boolean, evidenceAt: number, authTime: number): Promise<EvidenceSyncResult> {
    if (!validIdentityPart(issuer) || !validIdentityPart(subject) || typeof emailVerified !== 'boolean'
      || !Number.isFinite(evidenceAt) || !Number.isFinite(authTime) || evidenceAt <= 0 || authTime <= 0 || !this.executor.withRegistrar) {
      throw new Error('evidence sync is unavailable');
    }
    try {
      return await this.executor.withRegistrar(async (query: PostgresQueryExecutor) => {
        const result = await query.query<{ account_id: string; auth_level: number; applied: boolean }>(
          'SELECT account_id::text AS account_id, auth_level, applied FROM heisei_sync_identity_evidence($1, $2, $3, to_timestamp($4), to_timestamp($5))',
          [issuer, subject, emailVerified, evidenceAt, authTime],
        );
        const row = result.rows[0];
        if (!row || typeof row.account_id !== 'string') throw new Error('invalid evidence row');
        return { userId: row.account_id, authLevel: Number(row.auth_level), applied: row.applied === true };
      });
    } catch (error) {
      throw evidenceError(error) ?? error;
    }
  }

  async declareAge(accountId: string): Promise<number> {
    if (!UUID.test(accountId) || !this.executor.withRegistrar) throw new Error('age declaration is unavailable');
    try {
      return await this.executor.withRegistrar(async (query: PostgresQueryExecutor) => {
        const result = await query.query<{ level: number }>('SELECT heisei_declare_age($1::uuid) AS level', [accountId]);
        return Number(result.rows[0]?.level);
      });
    } catch (error) {
      throw evidenceError(error) ?? error;
    }
  }

  async evidenceKinds(accountId: string): Promise<string[]> {
    if (!UUID.test(accountId) || !this.executor.withRegistrar) throw new Error('evidence status is unavailable');
    return this.executor.withRegistrar(async (query: PostgresQueryExecutor) => {
      const result = await query.query<{ kinds: string[] }>('SELECT heisei_verification_kinds($1::uuid) AS kinds', [accountId]);
      return result.rows[0]?.kinds ?? [];
    });
  }
}

function evidenceError(error: unknown): EvidenceRejectedError | null {
  const message = String((error as { message?: unknown } | null)?.message ?? '');
  for (const reason of ['identity_not_found', 'account_not_active', 'credential_revoked', 'email_not_verified'] as const) {
    if (message.includes(reason)) return new EvidenceRejectedError(reason);
  }
  return null;
}

export type ProviderRevocationWork = { issuer: string; subject: string; boundary: Date };

/**
 * Durable ledger of provider-side revocations (table provider_revocations). It holds no token and
 * no refresh secret. The identities come from auth_identities, never from the caller.
 */
export class PostgresProviderRevocationStore {
  constructor(private readonly executor: TrustedPostgresExecutor) {}

  private run<T>(operation: (query: PostgresQueryExecutor) => Promise<T>): Promise<T> {
    if (!this.executor.withAccountAdmin) throw new Error('provider revocation ledger is unavailable');
    return this.executor.withAccountAdmin(operation);
  }

  /** Records the request for every identity of the account. A newer boundary replaces an older one. */
  async request(accountId: string, boundary: Date): Promise<ProviderRevocationWork[]> {
    if (!UUID.test(accountId) || !Number.isFinite(boundary.getTime())) throw new Error('invalid revocation request');
    return this.run(async (query) => {
      const result = await query.query<{ issuer: string; subject: string; requested_boundary: Date | string }>(
        'SELECT issuer, subject, requested_boundary FROM heisei_request_provider_revocation($1::uuid, $2::timestamptz)',
        [accountId, boundary.toISOString()],
      );
      return result.rows.map(toWork);
    });
  }

  /** Takes up to `limit` pending rows (with a lease), for a retry worker. */
  async claimPending(limit: number): Promise<ProviderRevocationWork[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Error('invalid limit');
    return this.run(async (query) => {
      const result = await query.query<{ issuer: string; subject: string; requested_boundary: Date | string }>(
        'SELECT issuer, subject, requested_boundary FROM heisei_claim_provider_revocations($1)', [limit]);
      return result.rows.map(toWork);
    });
  }

  /** True when nothing is pending for the identity any more. Completing an older boundary leaves a newer one pending. */
  async complete(work: ProviderRevocationWork): Promise<boolean> {
    return this.run(async (query) => {
      const result = await query.query<{ settled: boolean }>(
        'SELECT heisei_complete_provider_revocation($1, $2, $3::timestamptz) AS settled', [work.issuer, work.subject, work.boundary.toISOString()]);
      return result.rows[0]?.settled === true;
    });
  }

  async fail(work: Pick<ProviderRevocationWork, 'issuer' | 'subject'>): Promise<void> {
    await this.run(async (query) => {
      await query.query('SELECT heisei_fail_provider_revocation($1, $2)', [work.issuer, work.subject]);
    });
  }
}

function toWork(row: { issuer: string; subject: string; requested_boundary: Date | string }): ProviderRevocationWork {
  return { issuer: row.issuer, subject: row.subject, boundary: new Date(row.requested_boundary) };
}
