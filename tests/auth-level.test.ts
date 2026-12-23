import { describe, expect, it } from 'vitest';

import { REQUIRED_EVIDENCE_BY_LEVEL, evidenceFromProvider, highestLevelSupportedBy, levelIsSupported } from '../packages/auth/src/index.js';

describe('authentication levels and evidence', () => {
  it('lets a provider attest only email and phone, never age or identity', () => {
    expect(evidenceFromProvider({ emailVerified: true, phoneVerified: true })).toEqual(['email_verified', 'phone_verified']);
    expect(evidenceFromProvider({ emailVerified: false, phoneVerified: false })).toEqual([]);
    for (const kind of evidenceFromProvider({ emailVerified: true, phoneVerified: true })) {
      expect(['age_self_declared', 'age_verified', 'identity_verified']).not.toContain(kind);
    }
  });

  it('keeps email, phone, self-declared age, verified age and identity as five separate facts', () => {
    expect(highestLevelSupportedBy([])).toBe(0);
    expect(highestLevelSupportedBy(['email_verified'])).toBe(1);
    expect(highestLevelSupportedBy(['email_verified', 'phone_verified'])).toBe(1);
    expect(highestLevelSupportedBy(['email_verified', 'age_self_declared'])).toBe(1);
    expect(highestLevelSupportedBy(['email_verified', 'phone_verified', 'age_self_declared'])).toBe(2);
  });

  it('does not treat a self-declaration as verified age or identity', () => {
    const selfDeclared = ['email_verified', 'phone_verified', 'age_self_declared'];
    expect(highestLevelSupportedBy(selfDeclared)).toBe(2);
    expect(levelIsSupported(3, selfDeclared)).toBe(false);
    expect(levelIsSupported(4, selfDeclared)).toBe(false);
    expect(highestLevelSupportedBy([...selfDeclared, 'age_verified'])).toBe(3);
    expect(highestLevelSupportedBy([...selfDeclared, 'identity_verified'])).toBe(2);
  });

  it('never rounds up for evidence that skips a step, or for unknown evidence', () => {
    expect(highestLevelSupportedBy(['phone_verified', 'age_self_declared'])).toBe(0);
    expect(highestLevelSupportedBy(['age_verified', 'identity_verified'])).toBe(0);
    expect(highestLevelSupportedBy(['email_verified', 'admin', 'level_4'])).toBe(1);
  });

  it('requires strictly more evidence at every step', () => {
    for (const level of [1, 2, 3, 4] as const) {
      const lower = REQUIRED_EVIDENCE_BY_LEVEL[(level - 1) as 0 | 1 | 2 | 3];
      expect(REQUIRED_EVIDENCE_BY_LEVEL[level].length).toBeGreaterThan(lower.length);
      expect(lower.every((kind) => REQUIRED_EVIDENCE_BY_LEVEL[level].includes(kind))).toBe(true);
    }
  });
});
