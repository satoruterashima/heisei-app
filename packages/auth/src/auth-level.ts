// The evidence each authentication level needs, and which evidence an authentication
// provider is allowed to supply. One table, used by the database identity loader and by
// anything that wants to know "what could this person reach".
//
// Five facts are kept apart and never stand in for each other:
//   email_verified      the provider checked the mailbox
//   phone_verified      the provider checked the phone (SMS)
//   age_self_declared   the person said they are 18 or older (not checked by anyone)
//   age_verified        an approved age-verification vendor produced evidence
//   identity_verified   an approved identity-verification (eKYC) vendor produced evidence

import type { ExternalIdentity } from './provider.js';
import type { AuthLevel } from './types.js';

export type EvidenceKind = 'email_verified' | 'phone_verified' | 'age_self_declared' | 'age_verified' | 'identity_verified';

export const REQUIRED_EVIDENCE_BY_LEVEL: Record<AuthLevel, readonly EvidenceKind[]> = {
  0: [],
  1: ['email_verified'],
  2: ['email_verified', 'phone_verified', 'age_self_declared'],
  3: ['email_verified', 'phone_verified', 'age_self_declared', 'age_verified'],
  4: ['email_verified', 'phone_verified', 'age_self_declared', 'age_verified', 'identity_verified'],
};

/**
 * What a sign-in provider's token can attest. Age and identity evidence never come from
 * the authentication provider: they need a separately approved vendor, which does not exist yet.
 */
export function evidenceFromProvider(identity: Pick<ExternalIdentity, 'emailVerified' | 'phoneVerified'>): EvidenceKind[] {
  return [
    ...(identity.emailVerified ? (['email_verified'] as const) : []),
    ...(identity.phoneVerified ? (['phone_verified'] as const) : []),
  ];
}

/** The highest level the evidence supports. Missing evidence never rounds up. */
export function highestLevelSupportedBy(evidence: Iterable<string>): AuthLevel {
  const held = new Set(evidence);
  let level: AuthLevel = 0;
  for (const candidate of [1, 2, 3, 4] as const) {
    if (REQUIRED_EVIDENCE_BY_LEVEL[candidate].every((kind) => held.has(kind))) level = candidate;
    else break;
  }
  return level;
}

/** True when the evidence is enough for a level to be shown as held. */
export function levelIsSupported(level: AuthLevel, evidence: Iterable<string>): boolean {
  const held = new Set(evidence);
  return REQUIRED_EVIDENCE_BY_LEVEL[level].every((kind) => held.has(kind));
}
