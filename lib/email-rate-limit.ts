// ─────────────────────────────────────────────────────────────
// Keeps PeakCam's sends under Resend's per-team request rate.
//
// Resend allows 10 requests a second per team and answers the 11th with
// HTTP 429 `rate_limit_exceeded`. The powder-alert cron sends its emails
// back to back (~20 ms apart), so on 2026-12-13 a 17-email run had its
// last 7 refused and those subscribers got nothing. Two parts fix that:
//
//   1. A send gate spaces every send at least `minIntervalMs` apart, so a
//      run stays under the limit no matter how many alerts it has.
//   2. A refused send is retried after a short wait. The limit is shared
//      with everything else on the team (signup emails, scripts), so the
//      gate alone cannot promise a free slot.
//
// Pure and dependency-free so it can be tested without a Resend client.
// ─────────────────────────────────────────────────────────────

/** 8 a second: under Resend's 10, with room for a signup email landing mid-run. */
export const DEFAULT_MIN_INTERVAL_MS = 125;
/** Retries after the first refused attempt. Four attempts in all. */
export const MAX_RATE_LIMIT_RETRIES = 3;
const MIN_RETRY_DELAY_MS = 500;
const MAX_RETRY_DELAY_MS = 5_000;

export interface SendGateOptions {
  minIntervalMs: number;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

export interface SendGate {
  /** Resolves when this caller may send. Slots are handed out in call order. */
  acquire(maxWaitMs?: number): Promise<boolean>;
  /** Holds every later send back for `ms`, e.g. after the provider says "slow down". */
  pause(ms: number): void;
}

export const realSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export function createSendGate(options: SendGateOptions): SendGate {
  // The earliest time the next send may start. Reserved synchronously, so
  // concurrent callers get successive slots instead of all seeing a free one.
  let nextSlot = 0;
  return {
    async acquire(maxWaitMs = Infinity) {
      const now = options.now();
      const slot = Math.max(now, nextSlot);
      if (slot - now >= maxWaitMs) return false;
      nextSlot = slot + options.minIntervalMs;
      const wait = slot - now;
      if (wait > 0) await options.sleep(wait);
      return true;
    },
    pause(ms: number) {
      nextSlot = Math.max(nextSlot, options.now() + ms);
    },
  };
}

/**
 * True for a refusal that clears by waiting: the per-second rate limit.
 * The daily and monthly quota errors are also HTTP 429 but will not clear
 * within a run, so they are not retried.
 */
export function isRetryableRateLimit(error: { name?: string; statusCode?: number | null }): boolean {
  if (error.name === "daily_quota_exceeded" || error.name === "monthly_quota_exceeded") return false;
  return error.name === "rate_limit_exceeded" || (error.statusCode === 429 && !error.name);
}

/**
 * How long to wait before retry number `attempt` (0-based). Uses the
 * provider's `retry-after` (seconds) when it sends one, otherwise backs off
 * 1 s, 2 s, 4 s. Clamped so one send can never stall a cron run for long.
 */
export function rateLimitRetryDelayMs(
  attempt: number,
  headers?: Record<string, string> | null,
): number {
  const retryAfter = headers ? Number(headers["retry-after"] ?? headers["Retry-After"]) : NaN;
  const base = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 1000 * 2 ** attempt;
  return Math.min(MAX_RETRY_DELAY_MS, Math.max(MIN_RETRY_DELAY_MS, base));
}

/** All mail branches of a single cron invocation share this backoff budget. */
export function createMailBudget(startMs: number, now: () => number = Date.now) {
  let remainingBackoff = 4_000;
  const remaining = () => Math.max(0, startMs + 35_000 - now());
  return {
    remaining,
    reserveRetry(delay: number) {
      if (delay > remainingBackoff || delay >= remaining()) return false;
      remainingBackoff -= delay;
      return true;
    },
  };
}

export type MailBudget = ReturnType<typeof createMailBudget>;
