// Session lifetimes approved by the CEO on 2026-12-22 (docs/adr/0005-auth-provider-firebase.md):
// idle 7 days, absolute 30 days, critical operations within 10 minutes of authentication.
// The environment may only shorten them: a missing, malformed or out-of-range override
// falls back to the approved default, and no value can make a session unbounded.

import type { SessionConfig } from './session-service';

const DAY = 24 * 60 * 60;

function seconds(value: string | undefined, fallback: number, max: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 60 && parsed <= max ? parsed : fallback;
}

export function sessionConfig(env: Record<string, string | undefined> = process.env): SessionConfig {
  const absolute = seconds(env.HEISEI_SESSION_ABSOLUTE_SECONDS, 30 * DAY, 90 * DAY);
  return {
    idleMs: Math.min(seconds(env.HEISEI_SESSION_IDLE_SECONDS, 7 * DAY, 90 * DAY), absolute) * 1000,
    absoluteMs: absolute * 1000,
    challengeMs: 5 * 60 * 1000,
    signInMaxAgeSeconds: 5 * 60,
  };
}

/** Approved freshness for actions such as changing credentials or deleting an account. */
export const CRITICAL_ACTION_MAX_AUTH_AGE_SECONDS = 10 * 60;
