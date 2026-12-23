// Retry worker for provider-side revocation (WEB-004-B-R1).
//
// HEISEI's own revocation is decided and complete the moment it is recorded. Ending the
// provider's refresh tokens is a second step that can fail or be interrupted, so it is kept in a
// durable ledger (provider_revocations, migration 0010) and carried out by this batch. The batch
// holds no secret and names no identity itself: the ledger hands it (issuer, subject) pairs that
// came from the identity table.
//
// Safe to run concurrently and to repeat: rows are leased, a failed row waits before it is offered
// again, and completing an older boundary never closes a newer request.

import type { AuthProvider } from './provider.js';

/** `attemptId` is the fencing token of the lease this worker holds; complete/fail must present it. */
export type RevocationWork = { issuer: string; subject: string; boundary: Date; attemptId: string | null };

/** Thrown by a source when the lease is no longer the caller's (expired, taken over, replaced). */
export class RevocationLeaseLostError extends Error {
  constructor() {
    super('lease_lost');
    this.name = 'RevocationLeaseLostError';
  }
}

export interface RevocationWorkSource {
  claimPending(limit: number): Promise<RevocationWork[]>;
  /** True when nothing is pending for the identity any more. Rejects a stale lease (lease lost). */
  complete(work: RevocationWork): Promise<boolean>;
  /** Rejects a stale lease (lease lost): a late failure must not touch a newer lease. */
  fail(work: RevocationWork): Promise<void>;
}

const isLeaseLost = (error: unknown): boolean => error instanceof Error && (error.name === 'RevocationLeaseLostError' || error.name === 'LeaseLostError' || error.message === 'lease_lost');

/** `leaseLost`: the lease was taken over or ran out; nothing was changed and the row will be offered again. */
export type RevocationBatchResult = { attempted: number; completed: number; failed: number; stillPending: number; leaseLost: number };

export async function runProviderRevocationBatch(
  source: RevocationWorkSource,
  provider: Pick<AuthProvider, 'revokeUser'>,
  options: { limit?: number; issuer?: string } = {},
): Promise<RevocationBatchResult> {
  const result: RevocationBatchResult = { attempted: 0, completed: 0, failed: 0, stillPending: 0, leaseLost: 0 };
  const works = await source.claimPending(options.limit ?? 20);
  for (const work of works) {
    // A worker only acts for the issuer it is configured for; the lease of other rows simply runs out.
    if (options.issuer !== undefined && work.issuer !== options.issuer) continue;
    result.attempted += 1;
    // The provider call succeeded only if it returned. Without the capability nothing was revoked.
    let revoked = false;
    try {
      if (!provider.revokeUser) throw new Error('provider cannot revoke a user');
      await provider.revokeUser(work.subject);
      revoked = true;
    } catch {
      // revoked stays false
    }
    try {
      if (revoked) {
        if (await source.complete(work)) result.completed += 1;
        else result.stillPending += 1; // a newer request arrived meanwhile: it will be offered again
      } else {
        result.failed += 1;
        await source.fail(work);
      }
    } catch (error) {
      // A lost lease is not a failure of this work: another holder (or a newer request) owns it now.
      if (isLeaseLost(error)) result.leaseLost += 1;
      else if (revoked) result.failed += 1; // done at the provider but not recorded: it is offered again
    }
  }
  return result;
}
