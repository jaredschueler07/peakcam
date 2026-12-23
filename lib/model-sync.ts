/**
 * Pure pacing and run orchestration for scripts/model-sync.ts.
 *
 * Reuses lib/open-meteo-retry.ts so retry backoff, Retry-After handling,
 * bounded wait caps, and rate-limit rules stay in one place. Kept separate
 * from scripts/model-sync.ts (which loads .env files at import time) for
 * deterministic tests with injected clock/sleep/random/fetch/writer.
 */

import { computeConditions, type ConditionsInput } from "./conditions-engine";
import { getOpenMeteoSnapshot, type OpenMeteoSnapshot } from "./open-meteo";
import {
  countFailure, emptyTally, formatFailureLine, formatRunWindow, formatTally, rateLimitWindow,
  type OpenMeteoFailure, type OpenMeteoFailureTally,
} from "./open-meteo-failure";
import { MAX_ATTEMPTS, parseRetryAfterMs, retryDelayMs, withOpenMeteoRetry } from "./open-meteo-retry";
import type { SnowReportWriter } from "./snow-report-writer";

export const STATION_ID = "open-meteo"; // synthetic station_id for snowpack_daily.station_id (not null)
export const DEPTH_TREND_THRESHOLD_IN = 2.0; // vs. the 0.5in default tuned for SWE
export const DEFAULT_CALL_GAP_MS = 1_000;
export const DEFAULT_CALL_GAP_JITTER_MS = 250;
export const DEFAULT_OPEN_METEO_TIMEOUT_MS = 10_000; // sync-only; page renders stay at 5 s
export const DEFAULT_RETRY_JITTER_RATIO = 0.2;
export const DEFAULT_MAX_TOTAL_RETRY_WAIT_MS = 8 * 60_000; // cap outage waits before forecast-sync

export interface ModelResort {
  id: string;
  name: string;
  lat: number;
  lng: number;
  resort_metadata: { elevation_base_ft: number | null; elevation_summit_ft: number | null } | null;
}

export type ModelSyncWriter = Pick<
  SnowReportWriter,
  "fetchUserReports" | "upsertSnowpackDaily" | "insertSnowReport" | "updateResortRating"
>;

export interface RunModelSyncOptions {
  resorts: readonly ModelResort[];
  fetchDepthHistory: (resortId: string) => Promise<(number | null)[]>;
  writer: ModelSyncWriter;
  dryRun: boolean;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  callGapMs?: number;
  callGapJitterMs?: number;
  maxAttempts?: number;
  retryJitterRatio?: number;
  maxTotalRetryWaitMs?: number;
  sleep: (ms: number) => Promise<void>;
  now?: () => Date;
  random?: () => number;
  log?: (message: string) => void;
  error?: (message: string) => void;
}

export interface ModelSyncSummary {
  total: number;
  synced: number;
  noData: number;
  missingDepth: number;
  providerFailed: number;
  writeFailed: number;
  failed: number;
  providerAttempts: number;
  providerRetries: number;
  providerRecovered: number;
  totalRetryWaitMs: number;
  failures: OpenMeteoFailureTally;
  startedAt: Date;
  endedAt: Date;
  exitCode: 0 | 1;
}

const clamp01 = (v: number): number => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);

export function resortElevationFt(resort: ModelResort): number | null {
  const meta = resort.resort_metadata;
  if (!meta) return null;
  if (meta.elevation_base_ft != null && meta.elevation_summit_ft != null) {
    return Math.round((meta.elevation_base_ft + meta.elevation_summit_ft) / 2);
  }
  return meta.elevation_base_ft ?? null;
}

function retryStopLabel(last: OpenMeteoFailure | null, attempts: number, maxAttempts: number, now: Date): string {
  if (!last || last.kind === "other") return "non_retryable";
  if (attempts >= maxAttempts) return "max_attempts";
  if (retryDelayMs(last, attempts, now) != null) return "retry_budget";
  if (last.kind === "429" && rateLimitWindow(last.reason) === "daily") return "daily_limit";
  if (parseRetryAfterMs(last.retryAfter, now) != null) return "retry_after_exceeds_cap";
  return "hourly_limit";
}

function missingSnapshotReason(snapshot: OpenMeteoSnapshot): string | null {
  if (snapshot.currentHour == null) return "current local hour missing from hourly response";
  if (snapshot.snowDepthIn == null) return "current hourly snow depth missing";
  if (snapshot.newSnow24hIn == null || snapshot.newSnow48hIn == null) return "missing snowfall window for current local hour";
  return null;
}

export function formatModelSyncSummary(summary: ModelSyncSummary): string {
  return (
    `[model-sync] Done. ${summary.synced} synced, ${summary.noData} no data (${summary.missingDepth} missing depth), ` +
    `${summary.failed} failed (${summary.providerFailed} provider, ${summary.writeFailed} processing) of ${summary.total} total. ` +
    `Attempts: ${summary.providerAttempts} (${summary.providerRetries} retries, ${summary.providerRecovered} recovered, ` +
    `retry wait ${Math.round(summary.totalRetryWaitMs / 1000)}s). ` +
    `Open-Meteo final failures by class: ${formatTally(summary.failures)}. ` +
    `Run ${formatRunWindow(summary.startedAt, summary.endedAt)}.`
  );
}

export async function runModelSync(options: RunModelSyncOptions): Promise<ModelSyncSummary> {
  const {
    resorts, fetchDepthHistory, writer, dryRun, fetchImpl, sleep,
    now = () => new Date(), random = Math.random, log = console.log, error = console.error,
    callGapMs = DEFAULT_CALL_GAP_MS, callGapJitterMs = DEFAULT_CALL_GAP_JITTER_MS,
    timeoutMs = DEFAULT_OPEN_METEO_TIMEOUT_MS, maxAttempts = MAX_ATTEMPTS,
    retryJitterRatio = DEFAULT_RETRY_JITTER_RATIO, maxTotalRetryWaitMs = DEFAULT_MAX_TOTAL_RETRY_WAIT_MS,
  } = options;

  const startedAt = now();
  log(`[model-sync] ${startedAt.toISOString()} Starting model-based sync${dryRun ? " (DRY RUN)" : ""}...\n`);
  log(`[model-sync] Found ${resorts.length} resorts without a SNOTEL station\n`);

  let synced = 0, noData = 0, missingDepth = 0, providerFailed = 0, writeFailed = 0;
  let providerAttempts = 0, providerRetries = 0, providerRecovered = 0, totalRetryWaitMs = 0;
  const failures = emptyTally();

  for (let i = 0; i < resorts.length; i++) {
    const resort = resorts[i];
    try {
      const elevationFt = resortElevationFt(resort);
      const result = await withOpenMeteoRetry<OpenMeteoSnapshot>(
        (onFailure) => getOpenMeteoSnapshot(resort.lat, resort.lng, elevationFt, onFailure, { fetchImpl, timeoutMs, now }),
        {
          maxAttempts, jitterRatio: retryJitterRatio, random, sleep, now,
          maxWaitBudgetMs: Math.max(0, maxTotalRetryWaitMs - totalRetryWaitMs),
          onRetry: (f, attempt, waitMs) =>
            error(`  ${formatFailureLine(f, resort.name)} attempt=${attempt}/${maxAttempts} action=retry wait_ms=${waitMs}`),
        },
      );
      providerAttempts += result.attempts;
      providerRetries += result.attempts - 1;
      totalRetryWaitMs += result.waitedMs;

      const snapshot = result.value;
      const missingReason = snapshot ? missingSnapshotReason(snapshot) : null;
      if (!snapshot) {
        const last = result.failures.at(-1) ?? null;
        countFailure(failures, last);
        providerFailed++;
        const stop = retryStopLabel(last, result.attempts, maxAttempts, now());
        const detail = last ? formatFailureLine(last, resort.name) : `${now().toISOString()} Open-Meteo FAIL ${resort.name} class=other status=200 reason="empty response"`;
        error(`  ${detail} attempts=${result.attempts} stop=${stop}`);
        error(`  FAIL ${resort.name} — provider request failed (${last ? `${last.kind}${last.status != null ? ` ${last.status}` : ""}` : "empty response"}) after ${result.attempts} attempt(s)`);
      } else if (missingReason) {
        if (result.attempts > 1) providerRecovered++;
        // Null/absent current hourly depth skips all writes so existing valid readings stay intact.
        if (snapshot.currentHour != null && snapshot.snowDepthIn == null) missingDepth++;
        log(`  NO_DATA ${resort.name} — ${missingReason}`);
        noData++;
      } else {
        if (result.attempts > 1) providerRecovered++;
        const runNow = now();
        const snowDepthIn = snapshot.snowDepthIn as number;
        const newSnow24hIn = snapshot.newSnow24hIn as number;
        const newSnow48hIn = snapshot.newSnow48hIn as number;
        if (!dryRun) {
          await writer.upsertSnowpackDaily({
            resort_id: resort.id, station_id: STATION_ID, date: runNow.toISOString().slice(0, 10),
            snow_depth_in: Math.round(snowDepthIn), swe_in: null,
          });
        }
        const [depthHistory, userReports] = await Promise.all([fetchDepthHistory(resort.id), writer.fetchUserReports(resort.id, runNow)]);
        const conditions = computeConditions({
          current: { snowDepthIn, sweIn: null, newSnow24h: newSnow24hIn, newSnow48h: newSnow48hIn },
          normals: { medianSweIn: null, pctile10SweIn: null, pctile90SweIn: null },
          // Fetched after today's upsert, so depthHistory already includes today's depth.
          history7d: { sweValues: depthHistory, thresholdIn: DEPTH_TREND_THRESHOLD_IN },
          forecast: { snowInchesNext48h: snapshot.forecastSnow48hIn ?? 0, maxHighTemp48h: snapshot.maxHighTemp48hF ?? 0 },
          nwsGrid: snapshot.skyCoverAvg != null && snapshot.windGustMaxMph != null ? {
            skyCoverAvg: snapshot.skyCoverAvg, windGustMax: snapshot.windGustMaxMph,
            windChillAvg: snapshot.tempF ?? 32, snowLevelAvg: snapshot.freezingLevelFt ?? 0,
            resortElevBase: elevationFt ?? 99999, // unknown elevation suppresses Rain at Base
            iceAccumulationMax: 0, probOfPrecipMax: 0,
          } : null,
          userReports: userReports.length > 0 ? userReports : undefined,
        } satisfies ConditionsInput);
        if (!dryRun) {
          await writer.insertSnowReport({
            resortId: resort.id, source: "open_meteo", baseDepthIn: snowDepthIn,
            newSnow24hIn: Math.round(newSnow24hIn), newSnow48hIn: Math.round(newSnow48hIn),
            sweIn: null, pctOfNormal: null, conditions, snowingNow: snapshot.snowingNow,
            modelValidAt: snapshot.currentHour,
          }, runNow);
          await writer.updateResortRating(resort.id, conditions.condRating);
        }
        log(`  OK   ${resort.name} — depth: ${snowDepthIn}in, 24h: ${newSnow24hIn}in, rating: ${conditions.condRating}, trend: ${conditions.trend7d}, outlook: ${conditions.outlook}, hour: ${snapshot.currentHour}`);
        synced++;
      }
    } catch (err) {
      error(`  FAIL ${resort.name} — ${err instanceof Error ? err.message : String(err)}`);
      writeFailed++;
    }
    if (i < resorts.length - 1) {
      const gap = callGapMs + Math.round(callGapJitterMs * clamp01(random()));
      if (gap > 0) await sleep(gap);
    }
  }

  const endedAt = now();
  const failed = providerFailed + writeFailed;
  const summary: ModelSyncSummary = {
    total: resorts.length, synced, noData, missingDepth, providerFailed, writeFailed, failed,
    providerAttempts, providerRetries, providerRecovered, totalRetryWaitMs, failures,
    startedAt, endedAt, exitCode: failed > 0 ? 1 : 0,
  };
  log(`\n${formatModelSyncSummary(summary)}`);
  return summary;
}
