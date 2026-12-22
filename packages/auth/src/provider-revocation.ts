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

export type RevocationWork = { issuer: string; subject: string; boundary: Date };

export interface RevocationWorkSource {
  claimPending(limit: number): Promise<RevocationWork[]>;
  /** True when nothing is pending for the identity any more. */
  complete(work: RevocationWork): Promise<boolean>;
  fail(work: Pick<RevocationWork, 'issuer' | 'subject'>): Promise<void>;
}

export type RevocationBatchResult = { attempted: number; completed: number; failed: number; stillPending: number };

export async function runProviderRevocationBatch(
  source: RevocationWorkSource,
  provider: Pick<AuthProvider, 'revokeUser'>,
  options: { limit?: number; issuer?: string } = {},
): Promise<RevocationBatchResult> {
  const result: RevocationBatchResult = { attempted: 0, completed: 0, failed: 0, stillPending: 0 };
  const works = await source.claimPending(options.limit ?? 20);
  for (const work of works) {
    // A worker only acts for the issuer it is configured for; the lease of other rows simply runs out.
    if (options.issuer !== undefined && work.issuer !== options.issuer) continue;
    result.attempted += 1;
    try {
      if (!provider.revokeUser) throw new Error('provider cannot revoke a user');
      await provider.revokeUser(work.subject);
      if (await source.complete(work)) result.completed += 1;
      else result.stillPending += 1; // a newer request arrived meanwhile: it will be offered again
    } catch {
      result.failed += 1;
      await source.fail(work).catch(() => undefined);
    }
  }
  return result;
}
