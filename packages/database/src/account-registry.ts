import type { PostgresQueryExecutor, TrustedPostgresExecutor } from './postgres-stores.js';

export type RegisteredAccount = { userId: string; status: string; created: boolean };

/** Raised when the identity cannot be registered without guessing, e.g. its subject is already in use. */
export class AccountConflictError extends Error {
  constructor() {
    super('The external identity conflicts with an existing account');
    this.name = 'AccountConflictError';
  }
}

export interface AccountRegistry {
  /** Idempotent for one (issuer, subject). Never links accounts by email. */
  register(issuer: string, subject: string, emailVerified: boolean): Promise<RegisteredAccount>;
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
}
