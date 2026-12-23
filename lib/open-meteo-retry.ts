/**
 * Retry for one Open-Meteo request, used by scripts/forecast-sync.ts.
 *
 * Why: the forecast run made one request per point and gave up on any
 * failure. On 2026-11-24 about 80 resorts had no 07Z forecast because the
 * failed points (a block at the start of the 01:05 Central run, the run that
 * starts 20 minutes after model-sync) were never asked again. A short wait
 * that honours Retry-After, and a second pass at the end of the run, recovers
 * a minutely limit or a passing 5xx or timeout. A daily limit is not retried:
 * waiting minutes cannot clear it.
 *
 * Pure apart from the injected sleep, so the tests run without a network.
 */
import { rateLimitWindow, type OpenMeteoFailure, type OpenMeteoFailureClass, type OpenMeteoFailureHandler } from "./open-meteo-failure";

/** Tries per request, the first included. */
export const MAX_ATTEMPTS = 3;
/** First backoff for 5xx, timeout and network failures; doubled per retry. */
export const RETRY_BASE_MS = 2_000;
/** Longest single wait; a Retry-After beyond this is not waited for in-run. */
export const RETRY_MAX_MS = 65_000;
/** A minutely limit with no Retry-After waits for the next minute. */
export const MINUTELY_WAIT_MS = 60_000;

const LOCAL_VALIDATION_REASON_RE = /^(?:malformed Open-Meteo response:|unexpected Open-Meteo unit for\b)/i;
const LONG_LIMIT_REASON_RE = /\b(?:monthly|per month|next month|yearly|annual)\b/i;
const RATE_LIMIT_REASON_RE =
  /\b(?:(?:minutely|hourly|daily)\s+(?:(?:api\s+)?request\s+)?limit|(?:api\s+)?(?:request|rate)[\s-]+limit)\s+(?:exceeded|reached)\b|\btoo\s+many\s+requests\b/i;
const TIMEOUT_REASON_RE =
  /^(?:request\s+)?time(?:d\s*out|out)\b|\b(?:upstream|gateway|server|model|read|connection)\s+time(?:d\s*out|out)\b|\btimed\s+out\b/i;
const TRANSIENT_SERVER_REASON_RE =
  /\b(?:temporar(?:y|ily)\s+(?:error|unavailable|failure|overloaded|busy)|service\s+(?:is\s+)?unavailable|internal\s+server\s+error|bad\s+gateway|(?:server|service|backend|upstream)\s+(?:is\s+)?(?:busy|overloaded|error|unavailable)|please\s+try\s+again\s+(?:later|shortly|in\s+a\s+(?:few\s+)?(?:second|minute)s?)|try\s+again\s+later)\b/i;

/**
 * Classify an HTTP 200 Open-Meteo `{ error: true, reason }` message into an
 * existing failure class for bounded retry. Invalid-input, local validation,
 * and monthly/annual quota messages stay `"other"` (non-retryable).
 */
export function classifyProviderErrorReason(reason: string | null | undefined): OpenMeteoFailureClass {
  const text = reason?.trim();
  if (!text || LOCAL_VALIDATION_REASON_RE.test(text) || LONG_LIMIT_REASON_RE.test(text)) return "other";
  if (RATE_LIMIT_REASON_RE.test(text)) return "429";
  if (TIMEOUT_REASON_RE.test(text)) return "timeout";
  if (TRANSIENT_SERVER_REASON_RE.test(text)) return "5xx";
  return "other";
}

/** Retry-After as milliseconds: delta-seconds or an HTTP date; null when absent or unreadable. */
export function parseRetryAfterMs(value: string | null | undefined, now: Date): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Math.round(Number(trimmed) * 1000);
  const at = Date.parse(trimmed);
  if (Number.isNaN(at)) return null;
  return Math.max(0, at - now.getTime());
}

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
}

function retryAfterWaitMs(
  retryAfter: string | null | undefined,
  now: Date,
  backoff: number,
  jitterRatio: number,
  r: number,
): number | null | undefined {
  const asked = parseRetryAfterMs(retryAfter, now);
  if (asked == null) return undefined;
  if (asked > RETRY_MAX_MS) return null;
  const jitter = Math.round(Math.min(1_000, asked * jitterRatio) * r);
  return Math.min(Math.max(asked + jitter, backoff), RETRY_MAX_MS);
}

/**
 * How long to wait before retry number `retry` (1 for the first retry), or
 * null when this failure should not be retried.
 */
export function retryDelayMs(
  failure: OpenMeteoFailure | null,
  retry: number,
  now: Date,
  options?: { jitterRatio?: number; random?: () => number },
): number | null {
  // A 200 with no usable run (null failure) or a 4xx other than 429 will not change on a retry.
  if (!failure) return null;
  const kind = failure.kind === "other" && failure.status === 200
    ? classifyProviderErrorReason(failure.reason)
    : failure.kind;
  if (kind === "other") return null;
  const jitterRatio = clamp01(options?.jitterRatio ?? 0);
  const r = jitterRatio > 0 ? clamp01((options?.random ?? Math.random)()) : 0;
  const exp = Math.min(RETRY_BASE_MS * 2 ** (retry - 1), RETRY_MAX_MS);
  const backoff = Math.min(exp + Math.round(exp * jitterRatio * r), RETRY_MAX_MS);
  if (kind === "429") {
    const window = rateLimitWindow(failure.reason);
    if (window === "daily") return null;
    const fromHeader = retryAfterWaitMs(failure.retryAfter, now, backoff, jitterRatio, r);
    if (fromHeader !== undefined) return fromHeader;
    if (window === "hourly") return null;
    return Math.min(MINUTELY_WAIT_MS + Math.round(MINUTELY_WAIT_MS * Math.min(jitterRatio, 0.05) * r), RETRY_MAX_MS);
  }
  if (kind === "5xx") {
    const fromHeader = retryAfterWaitMs(failure.retryAfter, now, backoff, jitterRatio, r);
    if (fromHeader !== undefined) return fromHeader;
  }
  return backoff;
}

export interface RetryResult<T> {
  value: T | null;
  /** Every failure seen, oldest first; the last one is why a null value failed. */
  failures: OpenMeteoFailure[];
  attempts: number;
  waitedMs: number;
}

export interface RetryOptions {
  maxAttempts?: number;
  jitterRatio?: number;
  random?: () => number;
  /** Optional wait cap for this call; stops without sleeping when the next wait would exceed it. */
  maxWaitBudgetMs?: number;
  sleep: (ms: number) => Promise<void>;
  now?: () => Date;
  /** Called before each wait, for the log. */
  onRetry?: (failure: OpenMeteoFailure, retry: number, waitMs: number) => void;
}

/**
 * Run `call` (a fetcher taking an onFailure handler and returning null on
 * failure) until it returns a value, the failure is not retryable, or
 * maxAttempts / maxWaitBudgetMs is reached.
 */
export async function withOpenMeteoRetry<T>(call: (onFailure: OpenMeteoFailureHandler) => Promise<T | null>, options: RetryOptions): Promise<RetryResult<T>> {
  const max = options.maxAttempts ?? MAX_ATTEMPTS;
  const now = options.now ?? (() => new Date());
  const failures: OpenMeteoFailure[] = [];
  let waitedMs = 0;
  for (let attempt = 1; ; attempt++) {
    let seen: OpenMeteoFailure | null = null;
    const value = await call((f) => {
      seen = f;
    });
    if (value != null) return { value, failures, attempts: attempt, waitedMs };
    const failure = seen as OpenMeteoFailure | null;
    if (failure) failures.push(failure);
    if (attempt >= max) return { value: null, failures, attempts: attempt, waitedMs };
    const wait = retryDelayMs(failure, attempt, now(), options);
    if (wait == null) return { value: null, failures, attempts: attempt, waitedMs };
    if (options.maxWaitBudgetMs != null && waitedMs + wait > options.maxWaitBudgetMs) {
      return { value: null, failures, attempts: attempt, waitedMs };
    }
    if (failure) options.onRetry?.(failure, attempt, wait);
    waitedMs += wait;
    await options.sleep(wait);
  }
}
