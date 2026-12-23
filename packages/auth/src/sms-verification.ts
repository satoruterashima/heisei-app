// SMS verification boundary (WEB-004-B). Nothing here sends a message: the sender is a port,
// and no real implementation exists until the CEO approves a provider and a budget.
//
// The purpose of this module is to make the *cost* of an SMS impossible to trigger from the
// outside without limits. Every send passes, in order: a bot check, a number check, the
// per-IP / per-account / per-phone limits, the resend interval, and a daily global cap. If any
// of those cannot be evaluated (the checker, a counter, the claim lookup), nothing is sent.
//
// The limit values are NOT decided. `SmsPolicy` has no default; `PROPOSED_SMS_POLICY` is a
// proposal for the CEO's decision paper and is used by the tests only.

import { normalizeJapaneseMobile, phoneDigests, type PhoneHmacKey } from './phone-identity.js';

export type RateWindow = { limit: number; windowMs: number };

export type SmsPolicy = {
  perIp: RateWindow;
  perAccount: RateWindow;
  perPhone: RateWindow;
  /** Minimum time between two sends to the same number. */
  resendIntervalMs: number;
  /** Hard ceiling of messages for the whole service per window: the budget guard. */
  dailyGlobal: RateWindow;
  codeTtlMs: number;
  maxVerifyAttempts: number;
};

/** A proposal only. See docs/architecture/2026-12-web-004-b-ceo-decisions.md. */
export const PROPOSED_SMS_POLICY: SmsPolicy = {
  perIp: { limit: 5, windowMs: 3_600_000 },
  perAccount: { limit: 5, windowMs: 86_400_000 },
  perPhone: { limit: 3, windowMs: 86_400_000 },
  resendIntervalMs: 60_000,
  dailyGlobal: { limit: 200, windowMs: 86_400_000 },
  codeTtlMs: 5 * 60_000,
  maxVerifyAttempts: 5,
};

export interface SmsSender {
  /** Must reject on any failure. HEISEI never retries on its own: a retry is a second charge. */
  send(e164: string, code: string): Promise<void>;
}

/** The CAPTCHA / bot-detection boundary (e.g. Turnstile). Absent or failing means "not human". */
export interface BotCheck {
  verify(token: string | undefined, ip: string): Promise<boolean>;
}

/** Same contract as the RateLimitDO's `hit`. */
export interface CounterStore {
  hit(key: string, limit: number, windowMs: number): Promise<{ allowed: boolean; retryAfterMs: number }>;
}

export type PendingCode = { codeDigest: string; expiresAt: number; attempts: number };

export interface CodeStore {
  put(key: string, code: PendingCode): Promise<void>;
  get(key: string): Promise<PendingCode | null>;
  /** Counts one attempt and returns the new count; null when there is nothing pending. */
  bump(key: string): Promise<number | null>;
  delete(key: string): Promise<void>;
}

export interface PhoneClaimPort {
  /** True when a different account already holds the number (under any active key). */
  heldByOther(accountId: string, digests: Array<{ version: string; digest: string }>): Promise<boolean>;
  /** Records the verified number (heisei_claim_phone). Rejects with a unique violation if taken. */
  claim(accountId: string, digests: Array<{ version: string; digest: string }>): Promise<void>;
}

export type SmsRequestResult =
  | { status: 'sent' }
  | { status: 'rate_limited'; scope: 'ip' | 'account' | 'phone' | 'resend' | 'global'; retryAfterSeconds: number }
  | { status: 'rejected'; reason: 'invalid_phone' | 'bot_check_failed' | 'phone_unavailable' }
  | { status: 'unavailable' };

export type SmsVerifyResult =
  | { status: 'verified' }
  | { status: 'rejected'; reason: 'no_pending_code' | 'expired' | 'wrong_code' | 'too_many_attempts' | 'phone_unavailable' }
  | { status: 'unavailable' };

export type SmsDependencies = {
  policy: SmsPolicy;
  sender: SmsSender;
  botCheck: BotCheck;
  counters: CounterStore;
  codes: CodeStore;
  claims: PhoneClaimPort;
  keys: readonly PhoneHmacKey[];
  now?: () => number;
};

const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('');

async function sha256(value: string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
}

/** Six digits, uniformly distributed (rejection sampling, no modulo bias). */
export function generateCode(): string {
  const limit = 4_294_000_000; // largest multiple of 1e6 below 2^32
  const buffer = new Uint32Array(1);
  do crypto.getRandomValues(buffer); while (buffer[0]! >= limit);
  return String(buffer[0]! % 1_000_000).padStart(6, '0');
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return diff === 0;
}

export class SmsVerificationService {
  private readonly now: () => number;

  constructor(private readonly deps: SmsDependencies) {
    const { policy } = deps;
    const windows = [policy.perIp, policy.perAccount, policy.perPhone, policy.dailyGlobal];
    if (windows.some((window) => !(window.limit >= 1) || !(window.windowMs >= 1000)) || !(policy.resendIntervalMs >= 1000)
      || !(policy.codeTtlMs >= 30_000) || !(policy.maxVerifyAttempts >= 1) || deps.keys.length === 0) {
      throw new Error('SMS policy is incomplete or out of range');
    }
    this.now = deps.now ?? (() => Date.now());
  }

  /** Requests a code. Never sends unless every check passed and could be evaluated. */
  async request(input: { accountId: string; phone: string; ip: string; botToken?: string }): Promise<SmsRequestResult> {
    const { policy, counters } = this.deps;
    const e164 = normalizeJapaneseMobile(input.phone);
    if (!e164) return { status: 'rejected', reason: 'invalid_phone' };
    if (!input.ip) return { status: 'unavailable' };
    try {
      if (!(await this.deps.botCheck.verify(input.botToken, input.ip))) return { status: 'rejected', reason: 'bot_check_failed' };
      const digests = await phoneDigests(e164, this.deps.keys);
      const phoneKey = digests[0]!.digest; // limits are keyed by digest: the number itself is never stored
      if (await this.deps.claims.heldByOther(input.accountId, digests)) return { status: 'rejected', reason: 'phone_unavailable' };

      const checks = [
        ['ip', `sms:ip:${await sha256(input.ip)}`, policy.perIp.limit, policy.perIp.windowMs],
        ['account', `sms:account:${input.accountId}`, policy.perAccount.limit, policy.perAccount.windowMs],
        ['phone', `sms:phone:${phoneKey}`, policy.perPhone.limit, policy.perPhone.windowMs],
        ['resend', `sms:resend:${phoneKey}`, 1, policy.resendIntervalMs],
        ['global', 'sms:global', policy.dailyGlobal.limit, policy.dailyGlobal.windowMs],
      ] as const;
      for (const [scope, key, limit, windowMs] of checks) {
        const decision = await counters.hit(key, limit, windowMs);
        if (!decision.allowed) return { status: 'rate_limited', scope, retryAfterSeconds: Math.max(1, Math.ceil(decision.retryAfterMs / 1000)) };
      }

      const code = generateCode();
      const codeKey = `sms-code:${input.accountId}:${phoneKey}`;
      await this.deps.codes.put(codeKey, { codeDigest: await sha256(`${codeKey}:${code}`), expiresAt: this.now() + policy.codeTtlMs, attempts: 0 });
      try {
        await this.deps.sender.send(e164, code);
      } catch {
        await this.deps.codes.delete(codeKey);
        return { status: 'unavailable' };
      }
      return { status: 'sent' };
    } catch {
      // A counter, the bot check or the claim lookup could not be evaluated: nothing was sent.
      return { status: 'unavailable' };
    }
  }

  /** Checks a code and, only if it is right, records the number against the account. */
  async verify(input: { accountId: string; phone: string; code: string }): Promise<SmsVerifyResult> {
    const e164 = normalizeJapaneseMobile(input.phone);
    if (!e164 || !/^\d{6}$/u.test(input.code)) return { status: 'rejected', reason: 'wrong_code' };
    try {
      const digests = await phoneDigests(e164, this.deps.keys);
      const codeKey = `sms-code:${input.accountId}:${digests[0]!.digest}`;
      const pending = await this.deps.codes.get(codeKey);
      if (!pending) return { status: 'rejected', reason: 'no_pending_code' };
      if (pending.expiresAt <= this.now()) {
        await this.deps.codes.delete(codeKey);
        return { status: 'rejected', reason: 'expired' };
      }
      const attempts = await this.deps.codes.bump(codeKey);
      if (attempts === null) return { status: 'rejected', reason: 'no_pending_code' };
      if (attempts > this.deps.policy.maxVerifyAttempts) {
        await this.deps.codes.delete(codeKey);
        return { status: 'rejected', reason: 'too_many_attempts' };
      }
      if (!constantTimeEqual(pending.codeDigest, await sha256(`${codeKey}:${input.code}`))) return { status: 'rejected', reason: 'wrong_code' };
      await this.deps.codes.delete(codeKey); // a code works once
      try {
        await this.deps.claims.claim(input.accountId, digests);
      } catch (error) {
        // Another account took the number between the request and now (unique violation).
        if ((error as { code?: unknown } | null)?.code === '23505') return { status: 'rejected', reason: 'phone_unavailable' };
        throw error;
      }
      return { status: 'verified' };
    } catch {
      return { status: 'unavailable' };
    }
  }
}
