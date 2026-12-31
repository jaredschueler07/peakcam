#!/usr/bin/env tsx

/**
 * forecast-sync.ts
 * ────────────────
 * Multi-model forecast sync (parity plan block P4). For every active resort,
 * one Open-Meteo call per point (summit and base when both elevations are
 * known) asking for every model at once, then one `forecast_runs` row per
 * model per point with its `forecast_daily` rows. Idempotent per
 * (resort, point, model, issue hour): re-running inside the same UTC hour
 * writes nothing new.
 *
 * Retention (runs only on the first run of each UTC day, or with --prune):
 *   - older than 7 days: keep the newest run per (resort, point, model, UTC day)
 *     — the scorer grades the day's newest run, so the others are dead weight;
 *   - older than 120 days: delete, except the newest run per (resort, point,
 *     model) so a model that stopped updating still has a row.
 *
 * Usage:
 *   npx tsx scripts/forecast-sync.ts                 # every active resort
 *   npx tsx scripts/forecast-sync.ts --resort alta   # one resort
 *   npx tsx scripts/forecast-sync.ts --dry-run       # fetch and blend, write nothing
 *   npx tsx scripts/forecast-sync.ts --prune         # force the retention pass
 *   npx tsx scripts/forecast-sync.ts --no-prune      # skip it
 *
 * Reads:  .env.local (NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY;
 *         --dry-run needs only NEXT_PUBLIC_SUPABASE_ANON_KEY to read resorts)
 * Writes: forecast_runs, forecast_daily (service role; migration 027)
 *
 * Volume: 318 active resorts × up to 2 points × 3 runs = at most 1,908 calls
 * per day before retries. Open-Meteo weights a multi-model 14-day daily
 * request as several "calls" — see the runbook.
 *
 * Attribution: Weather data by Open-Meteo.com (CC BY 4.0). Every surface
 * that serves these rows carries the credit (lib/public-api/forecast.ts).
 */

import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  fetchModelRuns,
  modelLabel,
  modelsForCountry,
  resortPoints,
  type ModelRun,
  type ResortPoint,
} from "../lib/forecast/open-meteo-models.js";
import { blendRuns } from "../lib/forecast/blend.js";
import { countFailure, emptyTally, formatFailureLine, formatRunWindow, formatTally, type OpenMeteoFailure } from "../lib/open-meteo-failure.js";
import { retryDelayMs, withOpenMeteoRetry } from "../lib/open-meteo-retry.js";
import { issueHour, type ForecastRunRow } from "../lib/forecast/store.js";
import { pageParams, readAllPages } from "../lib/paged-read.js";
import { DELETE_AFTER_DAYS, PRUNE_BEFORE_UTC_HOUR, THIN_AFTER_DAYS, isPruneRun, selectRunsToDelete } from "../lib/forecast/retention.js";
import { loadEnv, sleep, supabaseHeaders } from "./rest-helpers.mjs";

// ─── Load .env.local manually ────────────────────────────────────────────

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");


loadEnv(path.join(ROOT, ".env.local"));
loadEnv(path.join(ROOT, ".env"));

// ─── Parse args ────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const forcePrune = args.includes("--prune");
const noPrune = args.includes("--no-prune");
const resortArgIdx = args.indexOf("--resort");
const onlySlug = resortArgIdx >= 0 ? args[resortArgIdx + 1] : null;

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

// A dry run reads the catalogue with the anon key (public-read) and writes
// nothing, so a dev box without the service-role key can still exercise the
// Open-Meteo path end to end.
const READ_KEY = dryRun ? (ANON_KEY ?? SERVICE_KEY) : SERVICE_KEY;
if (!SUPABASE_URL || !READ_KEY || (!dryRun && !SERVICE_KEY)) {
  console.error(
    dryRun
      ? "Missing env vars. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY in .env.local"
      : "Missing env vars. Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.local",
  );
  process.exit(1);
}

const readHeaders = supabaseHeaders(READ_KEY);
const writeHeaders = supabaseHeaders(SERVICE_KEY ?? "", { json: true });

// ─── Constants ────────────────────────────────────────────────────────────

/** Pause between Open-Meteo calls (their limit is 600/min; this keeps a full run near 1/s). */
const CALL_GAP_MS = 150;
/**
 * Wait before the end-of-run pass over points that still failed after their
 * in-place retries: long enough for a minutely limit or a short outage to
 * clear (lib/open-meteo-retry.ts).
 */
const END_PASS_WAIT_MS = 90_000;
const DELETE_CHUNK = 100;


// ─── Types ────────────────────────────────────────────────────────────────

interface SyncResort {
  id: string;
  slug: string;
  name: string;
  country: string | null;
  lat: number;
  lng: number;
  elevation_summit_ft: number | null;
  elevation_base_ft: number | null;
}

// ─── Supabase I/O (PostgREST) ─────────────────────────────────────────────

async function fetchResorts(): Promise<SyncResort[]> {
  let url =
    `${SUPABASE_URL}/rest/v1/resorts?select=id,slug,name,country,lat,lng,elevation_summit_ft,elevation_base_ft` +
    `&is_active=eq.true&order=slug`;
  if (onlySlug) url += `&slug=eq.${encodeURIComponent(onlySlug)}`;
  const resp = await fetch(url, { headers: readHeaders });
  if (!resp.ok) throw new Error(`Supabase resorts fetch failed: ${resp.status} ${await resp.text()}`);
  return resp.json();
}

/** (point, model) pairs already written for this resort at this issue hour. */
async function existingRunKeys(resortId: string, issuedAt: string): Promise<Set<string>> {
  const url = `${SUPABASE_URL}/rest/v1/forecast_runs?resort_id=eq.${resortId}&issued_at=eq.${encodeURIComponent(issuedAt)}&select=point,model`;
  const resp = await fetch(url, { headers: writeHeaders });
  if (!resp.ok) throw new Error(`forecast_runs read failed: ${resp.status}`);
  const rows = (await resp.json()) as Array<{ point: string; model: string }>;
  return new Set(rows.map((r) => `${r.point}:${r.model}`));
}

async function insertRun(resortId: string, point: ResortPoint["point"], run: ModelRun, issuedAt: string): Promise<void> {
  const resp = await fetch(`${SUPABASE_URL}/rest/v1/forecast_runs`, {
    method: "POST",
    headers: { ...writeHeaders, Prefer: "return=representation" },
    signal: AbortSignal.timeout(30_000),
    body: JSON.stringify({ resort_id: resortId, point, model: run.model, issued_at: issuedAt, horizon_days: run.horizonDays }),
  });
  if (!resp.ok) throw new Error(`forecast_runs insert failed: ${resp.status} ${await resp.text()}`);
  const [row] = (await resp.json()) as Array<{ id: string }>;
  const daily = run.daily.map((d) => ({
    run_id: row.id,
    date: d.date,
    snowfall_cm: d.snowfallCm,
    snowfall_lo: null,
    snowfall_hi: null,
    temp_max: d.tempMaxC,
    temp_min: d.tempMinC,
    precip_prob: d.precipProb,
    wind_gust: d.windGustKmh,
    weather_code: d.weatherCode,
  }));
  const dailyResp = await fetch(`${SUPABASE_URL}/rest/v1/forecast_daily`, {
    method: "POST",
    headers: { ...writeHeaders, Prefer: "resolution=merge-duplicates" },
    signal: AbortSignal.timeout(30_000),
    body: JSON.stringify(daily),
  });
  if (!dailyResp.ok) {
    const errText = await dailyResp.text().catch(() => "");
    // Clean up orphan forecast_runs header so re-runs don't mistake an empty run for complete.
    await fetch(`${SUPABASE_URL}/rest/v1/forecast_runs?id=eq.${encodeURIComponent(row.id)}`, {
      method: "DELETE",
      headers: writeHeaders,
      signal: AbortSignal.timeout(15_000),
    }).catch(() => {});
    throw new Error(`forecast_daily insert failed: ${dailyResp.status} ${errText}`);
  }
}

// ─── Retention ────────────────────────────────────────────────────────────

// Which old runs to delete: lib/forecast/retention.ts (pure, tested).

async function pruneResort(resortId: string, now: Date): Promise<number> {
  const thinCutoff = new Date(now.getTime() - THIN_AFTER_DAYS * 86_400_000).toISOString();
  const deleteCutoff = new Date(now.getTime() - DELETE_AFTER_DAYS * 86_400_000).toISOString();
  // Both reads are paged: PostgREST answers with 1,000 rows at most whatever
  // `limit` asks for, and a resort passes that once it holds about two months
  // of thinned runs. `id` ends each ORDER BY so the pages are stable.
  const old = await readAllPages<ForecastRunRow>(async (from, to) => {
    const resp = await fetch(
      `${SUPABASE_URL}/rest/v1/forecast_runs?resort_id=eq.${resortId}&issued_at=lt.${encodeURIComponent(thinCutoff)}&select=id,resort_id,point,model,issued_at,horizon_days&order=issued_at.desc,id.asc&${pageParams(from, to)}`,
      { headers: writeHeaders },
    );
    if (!resp.ok) throw new Error(`prune read failed: ${resp.status}`);
    return (await resp.json()) as ForecastRunRow[];
  });
  if (!old.length) return 0;
  const recent = await readAllPages<{ point: string; model: string }>(async (from, to) => {
    const resp = await fetch(
      `${SUPABASE_URL}/rest/v1/forecast_runs?resort_id=eq.${resortId}&issued_at=gte.${encodeURIComponent(deleteCutoff)}&select=point,model&order=id.asc&${pageParams(from, to)}`,
      { headers: writeHeaders },
    );
    if (!resp.ok) throw new Error(`prune recent read failed: ${resp.status}`);
    return (await resp.json()) as Array<{ point: string; model: string }>;
  });
  const recentKeys = new Set(recent.map((r) => `${r.point}:${r.model}`));
  const ids = selectRunsToDelete(old, recentKeys, now);
  for (let i = 0; i < ids.length; i += DELETE_CHUNK) {
    const chunk = ids.slice(i, i + DELETE_CHUNK);
    const resp = await fetch(`${SUPABASE_URL}/rest/v1/forecast_runs?id=in.(${chunk.join(",")})`, { method: "DELETE", headers: writeHeaders });
    if (!resp.ok) throw new Error(`prune delete failed: ${resp.status} ${await resp.text()}`);
  }
  return ids.length;
}

// ─── Main ─────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const startedAt = new Date();
  const issuedAt = issueHour(startedAt);
  console.log(`[forecast-sync] ${startedAt.toISOString()} issue hour ${issuedAt}${dryRun ? " (DRY RUN)" : ""}${onlySlug ? ` resort=${onlySlug}` : ""}`);

  const resorts = await fetchResorts();
  if (!resorts.length) {
    console.log("[forecast-sync] no matching active resorts");
    return;
  }
  console.log(`[forecast-sync] ${resorts.length} resort(s)`);

  let calls = 0;
  let runsWritten = 0;
  let runsSkipped = 0;
  let pointsFailed = 0;
  let pointsRecovered = 0;
  const failedResorts = new Set<string>();
  const failures = emptyTally();
  const dailyLimitReached = () => failures.limitWindows.daily > 0;
  // Points that still failed after their in-place retries get one more pass at the end of the run.
  const retryLater: { resort: SyncResort; pt: ResortPoint; wanted: ModelRun["model"][] }[] = [];

  /** One point's request, retried in place on 429 / 5xx / timeout / network (lib/open-meteo-retry.ts). */
  const fetchPoint = async (resort: SyncResort, pt: ResortPoint, wanted: ModelRun["model"][]) => {
    const label = `${resort.name} ${pt.point}`;
    const result = await withOpenMeteoRetry<ModelRun[]>((onFailure) => fetchModelRuns({ lat: resort.lat, lng: resort.lng, elevationFt: pt.elevationFt, models: wanted }, {}, onFailure), {
      sleep,
      onRetry: (f, retry, waitMs) => console.error(`  ${formatFailureLine(f, label)} retry=${retry} wait=${Math.round(waitMs / 1000)}s`),
    });
    calls += result.attempts;
    await sleep(CALL_GAP_MS);
    return { runs: result.value, last: result.failures.at(-1) ?? null, label };
  };

  const writeRuns = async (resort: SyncResort, pt: ResortPoint, runs: ModelRun[]) => {
    if (!dryRun) {
      for (const run of runs) {
        await insertRun(resort.id, pt.point, run, issuedAt);
        runsWritten++;
      }
    } else {
      runsWritten += runs.length;
    }
  };

  const logFinalFailure = (resortId: string, seen: OpenMeteoFailure | null, label: string) => {
    failedResorts.add(resortId);
    pointsFailed++;
    // One line per failed point, with the status, any Retry-After and
    // rate-limit headers and Open-Meteo's reason (lib/open-meteo-failure.ts).
    // A 200 whose body held no usable run has no failure object: "other".
    countFailure(failures, seen);
    console.error(`  ${seen ? formatFailureLine(seen, label) : `${new Date().toISOString()} Open-Meteo FAIL ${label} class=other status=200 reason="response held no usable model run"`}`);
  };

  for (const resort of resorts) {
    if (dailyLimitReached()) break;
    try {
      const points = resortPoints(resort);
      const models = modelsForCountry(resort.country);
      const existing = dryRun ? new Set<string>() : await existingRunKeys(resort.id, issuedAt);
      const perPoint: string[] = [];
      let retryPending = false;
      for (const pt of points) {
        const wanted = models.filter((m) => !existing.has(`${pt.point}:${m}`));
        if (!wanted.length) {
          runsSkipped += models.length;
          perPoint.push(`${pt.point}: already written`);
          continue;
        }
        const { runs, last, label } = await fetchPoint(resort, pt, wanted);
        if (!runs) {
          // A daily or hourly limit, an empty 200 or another 4xx will not clear in 90 s: no second pass.
          if (retryDelayMs(last, 1, new Date()) != null) {
            retryLater.push({ resort, pt, wanted });
            retryPending = true;
            perPoint.push(`${pt.point}: Open-Meteo failed (${last?.kind}${last?.status != null ? ` ${last.status}` : ""}), tried again at the end of the run`);
          } else {
            logFinalFailure(resort.id, last, label);
            perPoint.push(`${pt.point}: Open-Meteo failed (${last ? `${last.kind}${last.status != null ? ` ${last.status}` : ""}` : "empty response"})`);
            if (dailyLimitReached()) break;
          }
          continue;
        }
        await writeRuns(resort, pt, runs);
        const blend = blendRuns(runs);
        perPoint.push(
          `${pt.point}${pt.elevationFt != null ? ` ${pt.elevationFt} ft` : ""}: ${runs.length} models (${runs.map((r) => `${modelLabel(r.model)} ${r.horizonDays}d`).join(", ")}) → 48h ${blend.next48hCm} cm, 7d ${blend.total7dCm} cm, 14d ${blend.total14dCm} cm${blend.peak ? `, peak ${blend.peak.cm} cm on ${blend.peak.date} (${blend.peak.windowDays} d)` : ""}`,
        );
        if (dryRun) {
          for (const d of blend.days) {
            console.log(`    ${d.date}  ${String(d.snowfallCm).padStart(5)} cm  [${d.snowfallLoCm}–${d.snowfallHiCm}]  ${d.modelCount} models  ${d.tempMaxC ?? "–"}/${d.tempMinC ?? "–"} °C  code ${d.weatherCode ?? "–"}`);
          }
        }
      }
      const result = failedResorts.has(resort.id) ? "FAIL" : retryPending ? "RETRY" : "OK";
      console.log(`  ${result.padEnd(5)} ${resort.name}\n       ${perPoint.join("\n       ")}`);
    } catch (err) {
      failedResorts.add(resort.id);
      console.error(`  FAIL ${resort.name} — ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // End-of-run pass: the failed points get one more set of tries after a pause.
  if (retryLater.length && !dailyLimitReached()) {
    console.log(`\n[forecast-sync] ${retryLater.length} point(s) failed; trying them again in ${END_PASS_WAIT_MS / 1000} s`);
    await sleep(END_PASS_WAIT_MS);
    for (const { resort, pt, wanted } of retryLater) {
      if (dailyLimitReached()) break;
      try {
        const { runs, last, label } = await fetchPoint(resort, pt, wanted);
        if (!runs) {
          logFinalFailure(resort.id, last, label);
          continue;
        }
        await writeRuns(resort, pt, runs);
        pointsRecovered++;
        console.log(`  RECOVERED ${label}: ${runs.length} models`);
      } catch (err) {
        failedResorts.add(resort.id);
        console.error(`  FAIL ${resort.name} ${pt.point} (end-of-run pass) — ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  const resortsFailed = failedResorts.size;
  if (dailyLimitReached()) {
    console.error("[forecast-sync] Open-Meteo daily limit reached. Stopped remaining calls and retries. This issue is incomplete.");
  }

  // Retention: once a day, in the 01:05 Central run (isPruneRun,
  // lib/forecast/retention.ts), or on request with --prune.
  const shouldPrune = !dryRun && !noPrune && (forcePrune || isPruneRun(startedAt));
  let pruned = 0;
  let pruneFailed = 0;
  if (shouldPrune) {
    for (const resort of resorts) {
      try {
        pruned += await pruneResort(resort.id, startedAt);
      } catch (err) {
        pruneFailed++;
        console.error(`  PRUNE FAIL ${resort.name} — ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  console.log(
    `\n[forecast-sync] Done. ${resorts.length} resorts, ${calls} Open-Meteo calls, ${runsWritten} runs ${dryRun ? "would be " : ""}written, ${runsSkipped} already present, ${pointsFailed} points failed (${pointsRecovered} recovered on the end-of-run pass), ${resortsFailed} resorts failed. Retention: ${shouldPrune ? `${pruned} old runs pruned${pruneFailed ? `, ${pruneFailed} resorts failed to prune` : ""}` : `not this run (${dryRun ? "dry run" : noPrune ? "--no-prune" : `only the run that starts before ${PRUNE_BEFORE_UTC_HOUR}:00 UTC prunes`})`}. Open-Meteo failures by class: ${formatTally(failures)}. Run ${formatRunWindow(startedAt, new Date())}. Weather data by Open-Meteo.com (CC BY 4.0).`,
  );
  // Already-complete issues are successful no-ops. An exhausted quota always
  // warrants attention, even if the first few points were written.
  if (dailyLimitReached() || (resortsFailed > 0 && runsWritten === 0)) process.exitCode = 1;
}

main().catch((err) => {
  console.error("[forecast-sync] Fatal:", err instanceof Error ? err.message : err);
  process.exit(1);
});
