// Mock phone verification for local runs and tests. No message is sent: the "SMS" goes to an
// in-memory outbox. It uses the real SmsVerificationService (limits, normalization, HMAC digests),
// so the screens exercise the same control flow a real sender would sit behind.
// This is HEISEI's own code check, NOT Firebase phone verification, and it must never be taken
// as such: a production build contains neither (createMockPhoneService is what the build check
// looks for), and the level is raised only by the database from recorded evidence.

import { PROPOSED_SMS_POLICY, SmsVerificationService, type CodeStore, type CounterStore, type PendingCode, type PhoneClaimPort, type SmsPolicy } from '@heisei/auth/sms-verification';

import type { OutboxItem } from './mock-idp';

export type MockPhoneOptions = {
  policy?: SmsPolicy;
  now?: () => number;
  /** Called with the account and the digests when a number is verified (records phone evidence). */
  onVerified: (accountId: string) => void;
  /** Digests held by account, to refuse a number another account holds. */
  holders?: Map<string, string>;
  outbox: OutboxItem[];
  failSend?: () => boolean;
};

export function createMockPhoneService(options: MockPhoneOptions) {
  const now = options.now ?? Date.now;
  const windows = new Map<string, { count: number; resetAt: number }>();
  const counters: CounterStore = {
    async hit(key, limit, windowMs) {
      const current = windows.get(key);
      if (!current || current.resetAt <= now()) {
        windows.set(key, { count: 1, resetAt: now() + windowMs });
        return { allowed: true, retryAfterMs: 0 };
      }
      if (current.count >= limit) return { allowed: false, retryAfterMs: current.resetAt - now() };
      current.count += 1;
      return { allowed: true, retryAfterMs: 0 };
    },
  };
  const pending = new Map<string, PendingCode>();
  const codes: CodeStore = {
    async put(key, code) { pending.set(key, code); },
    async get(key) { return pending.get(key) ?? null; },
    async bump(key) {
      const code = pending.get(key);
      if (!code) return null;
      code.attempts += 1;
      return code.attempts;
    },
    async delete(key) { pending.delete(key); },
  };
  const holders = options.holders ?? new Map<string, string>();
  const claims: PhoneClaimPort = {
    async heldByOther(accountId, digests) {
      return digests.some((entry) => { const holder = holders.get(`${entry.version}:${entry.digest}`); return holder !== undefined && holder !== accountId; });
    },
    async claim(accountId, digests) {
      for (const entry of digests) holders.set(`${entry.version}:${entry.digest}`, accountId);
      options.onVerified(accountId);
    },
  };
  // A fixed test key: these digests exist only in this process.
  const keys = [{ version: 'mock-1', secret: new TextEncoder().encode('mock-phone-hmac-key-not-a-secret-0001') }];
  const service = new SmsVerificationService({
    policy: options.policy ?? PROPOSED_SMS_POLICY,
    sender: {
      async send(to, code) {
        if (options.failSend?.()) throw new Error('mock sender failure');
        options.outbox.push({ kind: 'sms', to, code });
      },
    },
    // The mock bot check accepts the literal token "human" only: it models "a check exists".
    botCheck: { async verify(token) { return token === 'human'; } },
    counters,
    codes,
    claims,
    keys,
    now,
  });
  return { service, pending, holders };
}
