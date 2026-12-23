// ─────────────────────────────────────────────────────────────
// Forecast cache envelope and stale-entry refresh guard.
//
// Next's `unstable_cache` uses stale-while-revalidate on dynamic routes, so
// the first request for a low-traffic resort after a long idle period can
// return an old forecast cycle. Storing `{ stored, fetchedAtMs }` lets the
// loader await a single-flight refresh once an entry is older than twice the
// public API revalidate window, while leaving fresh and normal-TTL reads alone.
// ─────────────────────────────────────────────────────────────

import { keyedSingleFlight } from "@/lib/keyed-single-flight";
import type { StoredForecast } from "@/lib/forecast/store";

export interface ForecastRunsEnvelope {
  stored: StoredForecast;
  fetchedAtMs: number;
}

export interface ForecastRunsCacheOptions {
  /** Age past which a cached envelope triggers a blocking foreground refresh. */
  refreshAfterMs: number;
  /** Maximum age allowed when keeping prior runs after a failed refresh. */
  maxRunAgeMs: number;
  nowMs?: () => number;
}

export function isForecastRunsEnvelope(value: unknown): value is ForecastRunsEnvelope {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<ForecastRunsEnvelope>;
  return (
    typeof candidate.fetchedAtMs === "number" &&
    Number.isFinite(candidate.fetchedAtMs) &&
    typeof candidate.stored === "object" &&
    candidate.stored !== null &&
    Array.isArray(candidate.stored.runs)
  );
}

const MAX_FUTURE_SKEW_MS = 15 * 60_000;

function isWithinTimestampWindow(timestampMs: number, nowMs: number, maxAgeMs: number): boolean {
  const ageMs = nowMs - timestampMs;
  return Number.isFinite(timestampMs) && ageMs >= -MAX_FUTURE_SKEW_MS && ageMs <= maxAgeMs;
}

export function shouldRefreshForecastEnvelope(
  envelope: unknown,
  nowMs: number,
  refreshAfterMs: number,
): boolean {
  if (!isForecastRunsEnvelope(envelope)) return true;
  return !isWithinTimestampWindow(envelope.fetchedAtMs, nowMs, refreshAfterMs);
}

function filterUsableRuns(stored: StoredForecast, nowMs: number, maxRunAgeMs: number): StoredForecast {
  if (stored.runs.length === 0) return stored;
  const usable = stored.runs.filter((run) => {
    if (typeof run !== "object" || run === null || Array.isArray(run)) return false;
    if (typeof run.issuedAt !== "string") return false;
    return isWithinTimestampWindow(Date.parse(run.issuedAt), nowMs, maxRunAgeMs);
  });
  return usable.length === stored.runs.length ? stored : { runs: usable };
}

export function usableFallbackForecast(
  envelope: unknown,
  nowMs: number,
  maxRunAgeMs: number,
): StoredForecast | null {
  if (!isForecastRunsEnvelope(envelope)) return null;
  if (!isWithinTimestampWindow(envelope.fetchedAtMs, nowMs, maxRunAgeMs)) return null;
  const filtered = filterUsableRuns(envelope.stored, nowMs, maxRunAgeMs);
  return filtered.runs.length > 0 ? filtered : null;
}

export function createForecastRunsLoader(
  fetchRuns: (resortId: string) => Promise<StoredForecast>,
  wrapCache: (
    loadEnvelope: (resortId: string) => Promise<ForecastRunsEnvelope>,
  ) => (resortId: string) => Promise<ForecastRunsEnvelope>,
  options: ForecastRunsCacheOptions,
) {
  const nowMs = () => (options.nowMs ? options.nowMs() : Date.now());
  const loadEnvelopeSingleFlight = keyedSingleFlight(
    async (resortId: string): Promise<ForecastRunsEnvelope> => ({
      stored: await fetchRuns(resortId),
      fetchedAtMs: nowMs(),
    }),
    (resortId) => resortId,
  );
  const getCachedEnvelope = wrapCache(loadEnvelopeSingleFlight);

  async function load(resortId: string): Promise<StoredForecast> {
    const cached = await getCachedEnvelope(resortId);
    const cachedCheckNowMs = nowMs();
    if (!shouldRefreshForecastEnvelope(cached, cachedCheckNowMs, options.refreshAfterMs)) {
      return filterUsableRuns(cached.stored, cachedCheckNowMs, options.maxRunAgeMs);
    }
    try {
      const fresh = await loadEnvelopeSingleFlight(resortId);
      return filterUsableRuns(fresh.stored, nowMs(), options.maxRunAgeMs);
    } catch (error) {
      const fallback = usableFallbackForecast(cached, nowMs(), options.maxRunAgeMs);
      if (fallback) return fallback;
      throw error;
    }
  }

  return { load };
}
