import { createClient } from "@supabase/supabase-js";
import { readAllPages } from "@/lib/paged-read";
import { unstable_cache } from "next/cache";
import { cache } from "react";
import type { Resort, Cam, SnowReport, ResortWithData, LiveConditions, SnowQuality, ComfortLevel, UserCondition, PowderProbability, PowderProbabilityForecast, PowderProbabilityWindow, ResortStationJoined, StationObservation, StationRole, StationRow, OperatorStatusRow, OperatorRecentReading, ResortScoreRow } from "./types";
import { openingStatus, type ResortOpening } from "./openings";
import { localDay, resortTimeZone } from "./resort-timezone";
import { EMPTY_SNOWPACK_DAYS, MODEL_STATION_ID, type SnowpackDayRef, type SnowpackDaysIndex } from "./provenance";
import type { StationNormalsSummary } from "./resort-faq";
import { withResolvedCamNames } from "./cam-name";
import { CAPTURE_INTERVAL_S, clampHours, filterRetained, KEEPER_RETENTION_DAYS, MAX_TIMELINE_HOURS, pickResortTimeline, shapeTimeline, THIN_BUCKET_HOURS, toFrame, type CamStillRow, type CamTimeline, type CamTimelineFrame } from "./cam-timeline";
import { shapeTimelapses, type CamTimelapseRow, type CamTimelapses } from "./cam-timelapse";
import { assembleStoredRuns, latestRunsPerModel, type ForecastDailyRow, type ForecastRunRow, type ForecastScoreRow, type StoredForecast } from "./forecast/store";
import type { CumulativeNormalRow, DailyRow, MonthlyNormalRow, NormalWindow } from "./snow-history";
import type { SeasonAggregateRow } from "./leaderboards";
import { buildHubLiftsIndex, type HubLifts, type HubLiftsResort } from "./hub-lifts";

// ─────────────────────────────────────────────────────────────
// Client
// ─────────────────────────────────────────────────────────────

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error(
    "Missing Supabase environment variables. " +
    "Copy .env.local.example → .env.local and fill in your project values."
  );
}

/**
 * Per-attempt fetch timeout. 8 s at runtime keeps a stuck connection from
 * holding an ISR revalidation (see withFetchTimeout). During `next build`
 * the 268+ prerenders share PostgREST's 10-connection pool with the Mac
 * mini's jobs (stills every 15 min, hourly stations sync, the daily cam
 * health check's 640 PATCHes); a burst from those queued build reads past
 * 8 s on 2026-10-20 01:51 UTC with an otherwise idle database. A build has
 * no user waiting, so it tolerates a long wait better than a failed deploy.
 */
const IS_NEXT_BUILD =
  process.env.NEXT_PHASE === "phase-production-build" || process.env.npm_lifecycle_event === "build";
const SUPABASE_FETCH_TIMEOUT_MS = IS_NEXT_BUILD ? 25_000 : 8_000;
const RESORT_CATALOG_REVALIDATE_SECONDS = 60 * 60;
// Stations refresh hourly on the mini; a 15-minute cache keeps "age" honest without a query per request.
const PUBLIC_API_STATIONS_REVALIDATE_SECONDS = 15 * 60;

/**
 * Wraps `fetch` so every request the client makes aborts after `ms` instead
 * of hanging indefinitely (the Aug 3 outage: a single stuck connection held
 * page renders for 8+ minutes). An abort rejects the fetch like any other
 * network failure, which — combined with the fail-closed error handling in
 * this file's query functions — means ISR keeps serving the last good stale
 * page instead of hanging the revalidation. Preserves any signal the caller
 * already supplied (none of the current call sites do, but this keeps the
 * wrapper correct if that changes).
 */
export function withFetchTimeout(fetchImpl: typeof fetch, ms: number): typeof fetch {
  return (input, init) =>
    fetchImpl(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(ms) });
}

/** Status codes PostgREST and the Supabase gateway return while they are briefly unavailable. */
const RETRYABLE_STATUS = new Set([502, 503, 504]);
const RETRY_DELAYS_MS = [1_000, 3_000, 6_000];

/**
 * Retries idempotent requests (GET/HEAD) that fail transiently: a 502/503/504
 * from the gateway, a network error, or the per-attempt timeout above.
 *
 * Why: PostgREST answers 503 `PGRST002` ("Could not query the database for the
 * schema cache") for roughly a minute after any DDL on the project, and the
 * schema-cache queries themselves took 13-20 s on 2026-10-20 01:33 UTC. Vercel
 * builds that happened to prerender in that window failed on the 8 s abort
 * even though the database itself was idle; Next's own
 * `staticGenerationRetryCount` could not help because the whole retry budget
 * elapsed inside the outage. Three retries with 1/3/6 s backoff cover that
 * window at the cost of at most ~34 s on a request that would have failed
 * anyway. Writes are never retried. A caller-supplied signal that aborts
 * stops the retries immediately.
 */
export function withFetchRetry(fetchImpl: typeof fetch, delays: readonly number[] = RETRY_DELAYS_MS): typeof fetch {
  return async (input, init) => {
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const idempotent = method === "GET" || method === "HEAD";
    let attempt = 0;
    for (;;) {
      try {
        const res = await fetchImpl(input, init);
        if (!idempotent || !RETRYABLE_STATUS.has(res.status) || attempt >= delays.length) return res;
        // Release the failed response stream before waiting to retry so sockets aren't held open.
        await res.body?.cancel().catch(() => {});
      } catch (err) {
        if (!idempotent || attempt >= delays.length || init?.signal?.aborted) throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
      attempt += 1;
    }
  };
}

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  global: { fetch: withFetchRetry(withFetchTimeout(fetch, SUPABASE_FETCH_TIMEOUT_MS)) },
});

// ─────────────────────────────────────────────────────────────
// Queries
// ─────────────────────────────────────────────────────────────

const POSTGREST_PAGE_SIZE = 1000;
const POSTGREST_IN_CHUNK_SIZE = 100;

type PagedQuery<T> = {
  range(from: number, to: number): PromiseLike<{ data: T[] | null; error: { code?: string; message: string } | null }>;
};

/**
 * Drain every page past PostgREST's 1,000-row `db-max-rows` ceiling. Callers
 * must supply a deterministic `.order(...)` ending in a unique column/PK so
 * offsets cannot skip or duplicate tied rows across pages.
 */
async function fetchAllPages<T>(
  buildQuery: () => PagedQuery<T>,
  pageSize = POSTGREST_PAGE_SIZE,
): Promise<{ data: T[]; error: { code?: string; message: string } | null }> {
  const rows: T[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await buildQuery().range(from, from + pageSize - 1);
    if (error) return { data: rows, error };
    const page = data ?? [];
    rows.push(...page);
    if (page.length < pageSize) return { data: rows, error: null };
  }
}

function chunkArray<T>(items: readonly T[], size = POSTGREST_IN_CHUNK_SIZE): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

/**
 * Share a cold catalog load between overlapping requests in this runtime.
 * Next's Data Cache below handles reuse across requests and function instances;
 * this promise only lives for the duration of a load and is cleared on success
 * or failure, so it cannot extend the data freshness window or retain errors.
 */
function singleFlight<T>(load: () => Promise<T>): () => Promise<T> {
  let inFlight: Promise<T> | undefined;
  return () => {
    if (inFlight) return inFlight;

    const current = Promise.resolve().then(load);
    inFlight = current;
    current.then(
      () => { if (inFlight === current) inFlight = undefined; },
      () => { if (inFlight === current) inFlight = undefined; },
    );
    return current;
  };
}

/** Fetch all active resorts with their latest snow report. */
async function fetchAllResorts(): Promise<ResortWithData[]> {
  const { data: resorts, error: resortError } = await fetchAllPages<Resort>(() =>
    supabase
      .from("resorts")
      .select("*")
      .eq("is_active", true)
      .order("name")
      .order("id"),
  );

  if (resortError) throw resortError;
  if (!resorts.length) return [];

  const resortIds = resorts.map((r) => r.id);
  const resortIdSet = new Set(resortIds);

  // Fetch snow reports (chunked IN list so URLs stay small) and all active
  // cams (paged past PostgREST's 1,000-row ceiling) in parallel.
  const [snowResults, camResult] = await Promise.all([
    Promise.all(
      chunkArray(resortIds).map((chunk) =>
        supabase
          .from("latest_snow_reports")
          .select("*")
          .in("resort_id", chunk),
      ),
    ),
    fetchAllPages<Cam>(() =>
      supabase
        .from("cams")
        .select("*")
        .eq("is_active", true)
        .order("id"),
    ),
  ]);

  const snowData: SnowReport[] = [];
  for (const res of snowResults) {
    if (res.error) throw res.error;
    for (const s of res.data ?? []) snowData.push(s);
  }
  if (camResult.error) throw camResult.error;

  // Index snow reports by resort (view already returns one per resort)
  const snowByResort = new Map<string, SnowReport>();
  for (const s of snowData) {
    snowByResort.set(s.resort_id, s);
  }

  // Group cams by resort using push() to avoid O(n²) spread. Names are
  // resolved here so every consumer gets the same non-blank label without each
  // one re-parsing cam URLs at render time.
  const camsByResort = new Map<string, Cam[]>();
  const activeResortCams = camResult.data.filter((c) => resortIdSet.has(c.resort_id));
  for (const c of withResolvedCamNames<Cam>(activeResortCams)) {
    if (!camsByResort.has(c.resort_id)) {
      camsByResort.set(c.resort_id, []);
    }
    camsByResort.get(c.resort_id)!.push(c);
  }

  return resorts.map((r) => ({
    ...r,
    snow_report: snowByResort.get(r.id) ?? null,
    cams: camsByResort.get(r.id) ?? [],
  }));
}

// This is public, anon-readable catalog data: it contains no session-specific
// rows or credentials. Persist it across routes/instances for the same one-hour
// window as their ISR pages. Next's cache writes only a successfully resolved
// value; failed cold loads still throw and stale cache entries are served while
// Next retries revalidation. During ISR, a failed refresh can therefore extend
// the age of the last good value until a later refresh succeeds. The process-local
// single-flight above also avoids duplicate PostgREST work when several cold
// renders overlap in one runtime.
const fetchAllResortsSingleFlight = singleFlight(fetchAllResorts);
const getAllResortsCached = unstable_cache(
  () => fetchAllResortsSingleFlight(),
  ["peakcam:get-all-resorts:v1", supabaseUrl],
  { revalidate: RESORT_CATALOG_REVALIDATE_SECONDS, tags: ["peakcam-resort-catalog"] },
);

export function getAllResorts(): Promise<ResortWithData[]> {
  return getAllResortsCached();
}

/**
 * Fetch a single resort by slug with full cam list and latest snow report.
 *
 * Returns `null` only for a genuine "no such resort" — the query succeeded
 * and returned zero rows. A failed query (network error, DB outage, etc.)
 * throws instead of returning `null`, so callers can tell "doesn't exist"
 * (real 404) apart from "couldn't check" (should fail closed, not 404).
 */
async function fetchResortBySlug(slug: string): Promise<ResortWithData | null> {
  const { data: resort, error: resortError } = await supabase
    .from("resorts")
    .select("*")
    .eq("slug", slug)
    .eq("is_active", true)
    .maybeSingle();

  if (resortError) throw resortError;
  if (!resort) return null;

  const [snowResult, camResult] = await Promise.all([
    supabase
      .from("latest_snow_reports")
      .select("*")
      .eq("resort_id", resort.id)
      .maybeSingle(),
    supabase
      .from("cams")
      .select("*")
      .eq("resort_id", resort.id)
      .eq("is_active", true)
      .order("name"),
  ]);

  if (snowResult.error) throw snowResult.error;
  if (camResult.error) throw camResult.error;

  return {
    ...resort,
    snow_report: snowResult.data ?? null,
    cams: withResolvedCamNames<Cam>(camResult.data ?? []),
  };
}

/**
 * `fetchResortBySlug`, memoized for one server render with React `cache()`.
 *
 * Every resort page route calls this from `generateMetadata` and again from
 * the page body. Without the memo each ISR regeneration ran the same three
 * PostgREST reads (resorts, latest_snow_reports, cams) twice: 42.6k / 42.8k /
 * 42.4k reads from Vercel on an ordinary day (Dec 13 2026), and 2,976 each in
 * the six minutes of the Dec 14 04:00 UTC crawler sweep. The memo lives for
 * one request only, so it changes no freshness: every regeneration still
 * reads the database, and the pages' `revalidate` windows are untouched.
 * Outside a React server render (route handlers, scripts) `cache()` calls
 * straight through.
 */
export const getResortBySlug = cache(fetchResortBySlug);

/**
 * The three outcomes of resolving a slug, kept distinct on purpose.
 *
 * `absent` is the only one a caller may turn into a 404. `errored` means we
 * couldn't check — 404ing on it would bake "this resort doesn't exist" into
 * the ISR cache for the length of the revalidate window, outliving the outage
 * that caused it.
 */
export type ResortNameLookup =
  | { status: "found"; name: string }
  | { status: "absent" }
  | { status: "errored" };

/**
 * Resolve a slug to a display name in one round trip.
 *
 * For callers that only need "is this a real resort, and what's it called?" —
 * `getResortBySlug` answers the same question but costs three queries (resort
 * + snow report + cams) to get there.
 */
export async function lookupResortNameBySlug(slug: string): Promise<ResortNameLookup> {
  const { data, error } = await supabase
    .from("resorts")
    .select("name")
    .eq("slug", slug)
    .eq("is_active", true)
    .maybeSingle();

  if (error) {
    console.warn(`[PeakCam] Could not resolve resort slug "${slug}":`, error.message);
    return { status: "errored" };
  }
  return data?.name ? { status: "found", name: data.name } : { status: "absent" };
}

// ─────────────────────────────────────────────────────────────
// Opening dates
// ─────────────────────────────────────────────────────────────

/** PostgREST's "relation does not exist" — the table is missing, not unreachable. */
const MISSING_TABLE_CODES = new Set(["PGRST205", "42P01"]);

/**
 * Every `resort_openings` row (one per resort, public-read — migration 020).
 * /opening-dates joins these to getAllResorts() in lib/openings.ts.
 *
 * A failed query throws so the ISR revalidation fails and the last good page
 * keeps serving (same policy as getAllResorts). The one exception is a
 * database that has not run migration 020 yet: that is "no dates known",
 * not an outage, so it returns [] — the page then shows every resort as TBA
 * instead of failing the build.
 */
export async function getResortOpenings(): Promise<ResortOpening[]> {
  const { data, error } = await supabase
    .from("resort_openings")
    .select("*");

  if (error) {
    if (MISSING_TABLE_CODES.has(error.code)) {
      console.warn("[PeakCam] resort_openings table missing — apply migration 020; showing every resort as TBA");
      return [];
    }
    throw error;
  }
  return data ?? [];
}

// ─────────────────────────────────────────────────────────────
// Powder probabilities (WeatherNext 3, migration 021)
// ─────────────────────────────────────────────────────────────

function toPowderWindow(row: PowderProbability): PowderProbabilityWindow {
  return {
    window_kind: row.window_kind,
    valid_start: row.valid_start,
    valid_end: row.valid_end,
    p_ge_6in: row.p_ge_6in,
    p_ge_8in: row.p_ge_8in,
    p_ge_12in: row.p_ge_12in,
    p10_snow_in: row.p10_snow_in,
    p50_snow_in: row.p50_snow_in,
    p90_snow_in: row.p90_snow_in,
    degraded: row.degraded,
  };
}

/**
 * Latest derived powder probabilities for one resort, grouped by
 * window (migration 021's `latest_powder_probabilities` view).
 *
 * Optional enrichment, never core data: every failure mode returns
 * null so callers render nothing. That covers a database without
 * migration 021 yet (MISSING_TABLE_CODES), the pre-gate RLS posture
 * (zero rows until calibration + terms review pass), a resort with
 * no forecast, and a partial run missing its `next_72h` row. A
 * `best_7d` row is only paired when it comes from the same run and
 * method as the `next_72h` row — mixing runs would pair one run's
 * probabilities with another run's dates. Freshness is the caller's
 * decision: runs disseminate ~7h45m after init, so surface
 * `model_init_at`; windows anchor at `horizon_start_at`, not "now".
 * No UI calls this yet.
 */
export async function getPowderProbabilities(resortId: string): Promise<PowderProbabilityForecast | null> {
  const { data, error } = await supabase
    .from("latest_powder_probabilities")
    .select("*")
    .eq("resort_id", resortId);

  if (error) {
    if (MISSING_TABLE_CODES.has(error.code)) {
      console.warn("[PeakCam] latest_powder_probabilities missing — apply migration 021; powder probabilities unavailable");
    } else {
      console.warn("[PeakCam] Could not fetch powder probabilities:", error.message);
    }
    return null;
  }

  const rows = (data ?? []) as PowderProbability[];
  const next = rows.find((r) => r.window_kind === "next_72h");
  if (!next) return null;
  const best = rows.find(
    (r) => r.window_kind === "best_7d"
      && r.model_init_at === next.model_init_at
      && r.method_version === next.method_version,
  );

  return {
    resort_id: next.resort_id,
    model_init_at: next.model_init_at,
    horizon_start_at: next.horizon_start_at,
    computed_at: next.computed_at,
    probability_kind: next.probability_kind,
    method_version: next.method_version,
    next72h: toPowderWindow(next),
    best7d: best ? toPowderWindow(best) : null,
  };
}

// ─────────────────────────────────────────────────────────────
// User-Verified Conditions
// ─────────────────────────────────────────────────────────────

/** Fetch live crowd-sourced conditions for a resort (last 12 hours). */
export async function getLiveConditions(resortId: string): Promise<LiveConditions | null> {
  const { data, error } = await supabase
    .from("resort_conditions_live")
    .select("*")
    .eq("resort_id", resortId)
    .maybeSingle();

  if (error) {
    console.warn("[PeakCam] Could not fetch live conditions:", error.message);
    return null;
  }
  return data;
}

/** Submit a condition vote (anonymous, session-based). */
export async function submitConditionVote(
  resortId: string,
  sessionId: string,
  snowQuality: SnowQuality | null,
  comfort: ComfortLevel | null,
  comment?: string
): Promise<{ ok: boolean; code?: "rate_limited" | "unavailable"; error?: string }> {
  // Rate limit: max 1 vote per resort per session per hour (fail closed on DB errors).
  const { data: recent, error: recentError } = await supabase
    .from("condition_votes")
    .select("id")
    .eq("resort_id", resortId)
    .eq("session_id", sessionId)
    .gte("created_at", new Date(Date.now() - 3600_000).toISOString())
    .limit(1);

  if (recentError) {
    console.error("[PeakCam] condition_votes rate-limit read failed:", recentError.code);
    return { ok: false, code: "unavailable", error: "Conditions voting is temporarily unavailable." };
  }

  if (recent && recent.length > 0) {
    return { ok: false, code: "rate_limited", error: "You've already reported conditions here recently. Try again in an hour." };
  }

  const { error } = await supabase
    .from("condition_votes")
    .insert({
      resort_id: resortId,
      session_id: sessionId,
      snow_quality: snowQuality,
      comfort,
      comment: comment?.slice(0, 280) ?? null,
    });

  if (error) {
    console.error("[PeakCam] condition_votes insert failed:", error.code);
    return { ok: false, code: "unavailable", error: "Could not save your conditions vote." };
  }
  return { ok: true };
}

// ─────────────────────────────────────────────────────────────
// User Conditions Reports
// ─────────────────────────────────────────────────────────────

/** Fetch recent user-submitted conditions reports for a resort (last 48 hours, unflagged). */
export async function getUserConditions(resortId: string, limit = 10): Promise<UserCondition[]> {
  const { data, error } = await supabase
    .from("user_conditions")
    .select("*")
    .eq("resort_id", resortId)
    .eq("is_flagged", false)
    .gte("created_at", new Date(Date.now() - 48 * 3600_000).toISOString())
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error) {
    console.warn("[PeakCam] Could not fetch user conditions:", error.message);
    return [];
  }
  return data ?? [];
}

// ─────────────────────────────────────────────────────────────
// Pipeline Queries
// ─────────────────────────────────────────────────────────────

/** Fetch blended conditions summary for a single resort. */
export async function getResortConditionsSummary(resortId: string) {
  const { data, error } = await supabase
    .from("resort_conditions_summary")
    .select("*")
    .eq("resort_id", resortId)
    .maybeSingle();

  if (error) {
    console.warn("[PeakCam] Could not fetch conditions summary:", error.message);
    return null;
  }
  return data;
}

/** Fetch all blended conditions summaries (one per resort). */
export async function getAllConditionsSummaries() {
  const { data, error } = await supabase
    .from("resort_conditions_summary")
    .select("*");

  if (error) {
    console.warn("[PeakCam] Could not fetch all conditions summaries:", error.message);
    return [];
  }
  return data ?? [];
}

/** Fetch a resort by slug with its metadata joined. */
export async function getResortWithMetadata(slug: string) {
  const { data, error } = await supabase
    .from("resorts")
    .select("*, resort_metadata(*)")
    .eq("slug", slug)
    .eq("is_active", true)
    .maybeSingle();

  if (error) {
    console.warn("[PeakCam] Could not fetch resort with metadata:", error.message);
    return null;
  }
  return data;
}

export interface ResortElevationRow {
  base_ft: number | null;
  summit_ft: number | null;
}

async function fetchResortElevationIndex(): Promise<Record<string, ResortElevationRow>> {
  // Migration 025 made resorts.elevation_base_ft/summit_ft the canonical
  // home; resort_metadata (migration 007) is the legacy copy and only fills a
  // gap the profile row leaves. A missing legacy table is not an outage.
  const [profileRes, legacyRes] = await Promise.all([
    supabase.from("resorts").select("id, elevation_base_ft, elevation_summit_ft").eq("is_active", true),
    supabase.from("resort_metadata").select("resort_id, elevation_base_ft, elevation_summit_ft"),
  ]);
  if (profileRes.error) throw profileRes.error;
  if (legacyRes.error && !MISSING_TABLE_CODES.has(legacyRes.error.code)) throw legacyRes.error;
  const out: Record<string, ResortElevationRow> = {};
  for (const row of legacyRes.data ?? []) {
    out[row.resort_id] = { base_ft: row.elevation_base_ft ?? null, summit_ft: row.elevation_summit_ft ?? null };
  }
  for (const row of profileRes.data ?? []) {
    const legacy = out[row.id];
    out[row.id] = {
      base_ft: row.elevation_base_ft ?? legacy?.base_ft ?? null,
      summit_ft: row.elevation_summit_ft ?? legacy?.summit_ft ?? null,
    };
  }
  return out;
}

/**
 * Base/summit elevation for every resort, keyed by resort id: the `resorts`
 * profile columns first, the legacy `resort_metadata` row where the profile
 * is blank. One pass for the whole catalogue (the public API serialises all
 * resorts per revalidation), cached alongside the catalogue for the same
 * window and tag. A failed query throws like getAllResorts so the ISR route
 * keeps serving its last good document.
 */
export const getResortElevationIndex = unstable_cache(
  fetchResortElevationIndex,
  ["peakcam:resort-elevations:v2", supabaseUrl],
  { revalidate: RESORT_CATALOG_REVALIDATE_SECONDS, tags: ["peakcam-resort-catalog"] },
);

// ─────────────────────────────────────────────────────────────
// Station layer (migration 026): each resort's stations with the newest
// observation per station. One query for the whole catalogue through
// PostgREST's embedded ordering/limit, so the API, the resort page and the
// MCP tool share a 15-minute cache like the catalogue. A database without
// migration 026 yet returns an empty index rather than failing the page.
// ─────────────────────────────────────────────────────────────

const RESORT_STATIONS_SELECT =
  "resort_id, role, distance_km, rank, " +
  "station:stations!inner(id, source, source_id, name, lat, lng, elevation_ft, kind, " +
  "station_observations(station_id, observed_at, snow_depth_in, swe_in, new_snow_in, temp_f, wind_mph))";

interface ResortStationQueryRow {
  resort_id: string;
  role: StationRole;
  distance_km: number | string | null;
  rank: number;
  station: StationRow & { station_observations: Array<Omit<StationObservation, "source_payload">> | null };
}

async function fetchResortStationsIndex(): Promise<Record<string, ResortStationJoined[]>> {
  // Paginate deterministically by composite PK (resort_id, station_id) so rows
  // never skip past 1,000, then restore each resort's rank order in memory.
  const { data, error } = await fetchAllPages<ResortStationQueryRow>(
    () =>
      supabase
        .from("resort_stations")
        .select(RESORT_STATIONS_SELECT)
        .neq("role", "approach")
        .order("resort_id", { ascending: true })
        .order("station_id", { ascending: true })
        .order("observed_at", { referencedTable: "stations.station_observations", ascending: false })
        .limit(1, { referencedTable: "stations.station_observations" }) as unknown as PagedQuery<ResortStationQueryRow>,
  );
  if (error) {
    if (error.code && MISSING_TABLE_CODES.has(error.code)) return {};
    throw error;
  }
  const out: Record<string, ResortStationJoined[]> = {};
  for (const row of data) {
    if (!row.station) continue;
    const { station_observations, ...station } = row.station;
    const latest = station_observations?.[0] ?? null;
    const num = (v: number | string | null | undefined) => (v == null ? null : Number(v));
    (out[row.resort_id] ??= []).push({
      role: row.role,
      distance_km: num(row.distance_km),
      rank: row.rank,
      station: { ...station, elevation_ft: num(station.elevation_ft) },
      latest: latest
        ? {
            station_id: latest.station_id,
            observed_at: latest.observed_at,
            snow_depth_in: num(latest.snow_depth_in),
            swe_in: num(latest.swe_in),
            new_snow_in: num(latest.new_snow_in),
            temp_f: num(latest.temp_f),
            wind_mph: num(latest.wind_mph),
            source_payload: null,
          }
        : null,
    });
  }
  for (const list of Object.values(out)) {
    list.sort((a, b) => a.rank - b.rank);
  }
  return out;
}

/** Stations and their newest observation for every resort, keyed by resort id. Cached with the catalogue. */
export const getResortStationsIndex = unstable_cache(
  fetchResortStationsIndex,
  ["peakcam:resort-stations:v1", supabaseUrl],
  { revalidate: PUBLIC_API_STATIONS_REVALIDATE_SECONDS, tags: ["peakcam-resort-catalog"] },
);

// ─────────────────────────────────────────────────────────────
// Operator status (migration 032; written by scripts/operator-sync.ts).
// The newest operator report per resort through `latest_operator_status`,
// one query for the whole catalogue, cached with the station index so the
// conditions route, the resort page and the MCP tool read the same row. A
// database without the migration returns an empty index rather than failing.
// ─────────────────────────────────────────────────────────────

async function fetchLatestOperatorStatusIndex(): Promise<Record<string, OperatorStatusRow>> {
  const { data, error } = await supabase.from("latest_operator_status").select("*");
  if (error) {
    if (MISSING_TABLE_CODES.has(error.code)) return {};
    throw error;
  }
  const out: Record<string, OperatorStatusRow> = {};
  for (const row of (data ?? []) as OperatorStatusRow[]) {
    if (row.resort_id) out[row.resort_id] = row;
  }
  // The day rules (lib/operator-day.ts) read every reading of the resort's
  // local day, not only the newest. Fail soft: without these the latest row
  // is the day's only reading.
  const recent = await fetchRecentOperatorReadings().catch(() => null);
  if (recent) {
    for (const [resortId, readings] of Object.entries(recent)) {
      if (out[resortId]) out[resortId] = { ...out[resortId], recent: readings };
    }
  }
  return out;
}

/** How far back the day rules can need a reading: a local day is at most 24 h old, plus slack for the zone spread. */
const OPERATOR_RECENT_HOURS = 30;
const OPERATOR_RECENT_PAGE = 1000;
/** ~93 resorts × 20 runs a day is under 2,000 rows in the window; the cap bounds a runaway table. */
const OPERATOR_RECENT_MAX_PAGES = 5;

/**
 * Every resort's readings from the last 30 h, newest first, slim columns,
 * one filtered scan paged past PostgREST's 1,000-row cap. Served by
 * `operator_status_observed_idx` (migration 033) when it exists; without it
 * the planner scans the table, which is small (about 1,900 rows a day).
 */
async function fetchRecentOperatorReadings(): Promise<Record<string, OperatorRecentReading[]>> {
  const since = new Date(Date.now() - OPERATOR_RECENT_HOURS * 3_600_000).toISOString();
  const out: Record<string, OperatorRecentReading[]> = {};
  for (let page = 0; page < OPERATOR_RECENT_MAX_PAGES; page++) {
    const from = page * OPERATOR_RECENT_PAGE;
    const { data, error } = await supabase
      .from("operator_status")
      .select("resort_id, observed_at, lifts_open, lifts_scheduled, lifts_total")
      .gte("observed_at", since)
      .order("observed_at", { ascending: false })
      .order("resort_id", { ascending: true })
      .range(from, from + OPERATOR_RECENT_PAGE - 1);
    if (error) throw error;
    const rows = (data ?? []) as (OperatorRecentReading & { resort_id: string })[];
    for (const { resort_id, ...reading } of rows) {
      if (!resort_id) continue;
      (out[resort_id] ??= []).push(reading);
    }
    if (rows.length < OPERATOR_RECENT_PAGE) break;
  }
  return out;
}

/** The newest operator report per resort, keyed by resort id; `{}` before migration 032. */
export const getLatestOperatorStatusIndex = unstable_cache(
  fetchLatestOperatorStatusIndex,
  ["peakcam:operator-status:v2", supabaseUrl],
  { revalidate: PUBLIC_API_STATIONS_REVALIDATE_SECONDS, tags: ["peakcam-resort-catalog"] },
);

/**
 * Current lift counts per resort id for the hub and pass tables
 * (lib/hub-lifts.ts). Fails soft: a missing view or a failed read gives an
 * empty index, so the tables render without the lift column's data.
 */
export async function getHubLiftsIndex(now: Date, resorts: readonly HubLiftsResort[] = []): Promise<Record<string, HubLifts>> {
  const operatorIndex = await getLatestOperatorStatusIndex().catch(() => ({}));
  // Which resorts have a confirmed opening behind them: a feed that only
  // lists lifts as scheduled shows "Opens today" for those alone. A failed
  // read hides the scheduled chips rather than showing unconfirmed ones.
  const openings = await getResortOpenings().catch(() => [] as ResortOpening[]);
  const zones = new Map(resorts.map((r) => [r.id, resortTimeZone(r)]));
  const inSeason = new Set(
    openings
      .filter((o) => openingStatus(o, localDay(now, zones.get(o.resort_id) ?? "America/Denver")) === "open")
      .map((o) => o.resort_id),
  );
  // The rows themselves go along for the pre-season glitch guard (a near-full count before opening day shows no chip).
  return buildHubLiftsIndex(operatorIndex, now, resorts, inSeason, new Map(openings.map((o) => [o.resort_id, o])));
}

// ─────────────────────────────────────────────────────────────
// Snow Score (migration 028; written by scripts/score-sync.ts, P7).
// The newest row per resort inside a short window is "today's score": the
// scorer writes one row per resort per day, so a missed run still shows
// yesterday's row, dated as such, rather than nothing. One query for the
// whole catalogue, cached beside the station and operator indexes. A
// database without the table returns an empty index rather than failing.
// ─────────────────────────────────────────────────────────────

/** Days back the "today" lookup will accept a score row; older rows are history, not a current score. */
export const SCORE_CURRENT_MAX_AGE_DAYS = 3;
const SCORE_COLUMNS = "resort_id, date, score, rating, components, scored_by";

async function fetchLatestScoresIndex(): Promise<Record<string, ResortScoreRow>> {
  const since = new Date(Date.now() - SCORE_CURRENT_MAX_AGE_DAYS * 86_400_000).toISOString().slice(0, 10);
  // Paged: the window holds a row per resort per day (about 1,270 at 318
  // resorts) and PostgREST returns 1,000 at most, whatever `limit` says.
  // `resort_id` ends the ORDER BY so pages neither repeat nor skip a row.
  let data: ResortScoreRow[];
  try {
    data = await readAllPages<ResortScoreRow>(async (from, to) => {
      const page = await supabase.from("resort_scores").select(SCORE_COLUMNS).gte("date", since).order("date", { ascending: false }).order("resort_id", { ascending: true }).range(from, to);
      if (page.error) throw page.error;
      return (page.data ?? []) as unknown as ResortScoreRow[];
    });
  } catch (error) {
    if (MISSING_TABLE_CODES.has((error as { code?: string }).code ?? "")) return {};
    throw error;
  }
  const out: Record<string, ResortScoreRow> = {};
  for (const row of data) {
    if (row.resort_id && !out[row.resort_id]) out[row.resort_id] = row;
  }
  return out;
}

/** The newest score row (≤ 3 days old) per resort, keyed by resort id; `{}` before the first scoring run or migration 028. */
export const getLatestScoresIndex = unstable_cache(
  fetchLatestScoresIndex,
  ["peakcam:resort-scores:v1", supabaseUrl],
  { revalidate: PUBLIC_API_STATIONS_REVALIDATE_SECONDS, tags: ["peakcam-resort-catalog"] },
);

/** Score rows for one resort over the trailing `days`, oldest first. Empty (not an error) without the table. */
export async function getResortScoreHistory(resortId: string, days: number): Promise<ResortScoreRow[]> {
  const since = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  const { data, error } = await supabase.from("resort_scores").select(SCORE_COLUMNS).eq("resort_id", resortId).gte("date", since).order("date", { ascending: true }).limit(days + 2);
  if (error) {
    if (MISSING_TABLE_CODES.has(error.code)) return [];
    throw error;
  }
  return (data ?? []) as ResortScoreRow[];
}

/** Midpoint elevation (base+summit)/2 in feet from the cached index (profile columns, legacy fallback). Base-only or null when incomplete. */
export async function getResortElevationFt(resortId: string): Promise<number | null> {
  let index: Record<string, ResortElevationRow>;
  try {
    index = await getResortElevationIndex();
  } catch {
    return null;
  }
  const row = index[resortId];
  if (!row) return null;
  if (row.base_ft != null && row.summit_ft != null) return Math.round((row.base_ft + row.summit_ft) / 2);
  return row.base_ft ?? null;
}

// ─────────────────────────────────────────────────────────────
// Stored forecasts (migration 027; written by scripts/forecast-sync.ts)
// ─────────────────────────────────────────────────────────────

/** Runs issued inside this window count as "current"; the sync runs every 6 h, so 36 h tolerates a missed run or two. */
export const FORECAST_RUN_MAX_AGE_HOURS = 36;

/**
 * The newest run per (point, model) for a resort with its daily rows, as the
 * serializer and the MCP tools consume them. `runs` is empty (not an error)
 * when the tables are missing or no job has written yet.
 */
export async function getForecastRuns(resortId: string, maxAgeHours = FORECAST_RUN_MAX_AGE_HOURS): Promise<StoredForecast> {
  const since = new Date(Date.now() - maxAgeHours * 3_600_000).toISOString();
  const { data: runRows, error: runError } = await supabase
    .from("forecast_runs")
    .select("id, resort_id, point, model, issued_at, horizon_days")
    .eq("resort_id", resortId)
    .gte("issued_at", since)
    .order("issued_at", { ascending: false })
    .limit(200);
  if (runError) {
    if (MISSING_TABLE_CODES.has(runError.code)) return { runs: [] };
    throw runError;
  }
  const latest = latestRunsPerModel((runRows ?? []) as ForecastRunRow[]);
  if (!latest.length) return { runs: [] };
  const { data: dailyRows, error: dailyError } = await supabase
    .from("forecast_daily")
    .select("run_id, date, snowfall_cm, snowfall_lo, snowfall_hi, temp_max, temp_min, precip_prob, wind_gust, weather_code")
    .in("run_id", latest.map((r) => r.id))
    .order("date");
  if (dailyError) throw dailyError;
  return { runs: assembleStoredRuns(latest, (dailyRows ?? []) as ForecastDailyRow[]) };
}

/** Every verification row for a resort (one per model and window). Empty when none computed yet. */
export async function getForecastScores(resortId: string): Promise<ForecastScoreRow[]> {
  const { data, error } = await supabase
    .from("forecast_scores")
    .select("resort_id, model, period_days, day1_mae, day3_mae, day7_mae, samples, bias_ratio, computed_at")
    .eq("resort_id", resortId);
  if (error) {
    if (MISSING_TABLE_CODES.has(error.code)) return [];
    throw error;
  }
  return (data ?? []) as ForecastScoreRow[];
}

export interface SnowDepthHistoryRow {
  date: string;
  station_id: string;
  snow_depth_in: number | null;
  qc_flag: string;
}

/** `snowpack_daily` depth rows for the trailing `days`, newest first — the accuracy surface counts the measured days from these. */
export async function getSnowDepthHistory(resortId: string, days: number): Promise<SnowDepthHistoryRow[]> {
  const since = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  const { data, error } = await supabase
    .from("snowpack_daily")
    .select("date, station_id, snow_depth_in, qc_flag")
    .eq("resort_id", resortId)
    .gte("date", since)
    .order("date", { ascending: false })
    .limit(days + 1);
  if (error) throw error;
  return (data ?? []) as SnowDepthHistoryRow[];
}

// ─────────────────────────────────────────────────────────────
// Static Params
// ─────────────────────────────────────────────────────────────

export interface ResortSitemapEntry {
  slug: string;
  name: string;
  /** Raw `resorts.state` ("CO", "BC", "Chile") — groups the entry into its /ski-cams hub. */
  state: string;
  region: string;
  /** "US" | "CA" | "CL" | "AR" — picks the resort's sitemap child file. */
  country: string;
  /** updated_at of the latest snow report, null when a resort has none. */
  lastReportAt: string | null;
}

/**
 * Slugs plus real last-report timestamps — used for sitemap lastModified.
 * Carries name/state/region too (it satisfies lib/hubs.ts HubResortLike), so
 * the sitemap can emit the /ski-cams hub URLs from the same two light queries
 * instead of the three-query getAllResorts().
 */
export async function getResortSitemapEntries(): Promise<ResortSitemapEntry[]> {
  const [resortsRes, reportsRes] = await Promise.all([
    fetchAllPages<{ id: string; slug: string; name: string; state: string; region: string; country: string }>(() =>
      supabase.from("resorts").select("id, slug, name, state, region, country").eq("is_active", true).order("id"),
    ),
    fetchAllPages<{ resort_id: string; updated_at: string }>(() =>
      supabase.from("latest_snow_reports").select("resort_id, updated_at").order("resort_id"),
    ),
  ]);
  if (resortsRes.error) throw resortsRes.error;
  if (reportsRes.error) throw reportsRes.error;

  const lastByResort = new Map<string, string>(
    reportsRes.data.map((r) => [r.resort_id, r.updated_at]),
  );
  return resortsRes.data.map((r) => ({
    slug: r.slug,
    name: r.name,
    state: r.state,
    region: r.region,
    country: r.country,
    lastReportAt: lastByResort.get(r.id) ?? null,
  }));
}

async function fetchAllResortSlugs(): Promise<string[]> {
  const { data, error } = await fetchAllPages<{ slug: string }>(() =>
    supabase
      .from("resorts")
      .select("slug")
      .eq("is_active", true)
      .order("id"),
  );

  if (error) throw error;
  return data.map((r) => r.slug);
}

// Single-flight: the resort page family (overview, snow-report, webcams) runs
// three generateStaticParams concurrently while `next build` collects page
// data, and they must all see the same slug list — one query, three callers.
const fetchAllResortSlugsSingleFlight = singleFlight(fetchAllResortSlugs);

/** Fetch all resort slugs — used for generateStaticParams. */
export function getAllResortSlugs(): Promise<string[]> {
  return fetchAllResortSlugsSingleFlight();
}

// ─────────────────────────────────────────────────────────────
// Cam still archive (migration 024)
// ─────────────────────────────────────────────────────────────

/**
 * Rows from the public `cam_still_timeline` view for one cam: everything in
 * the last `hours` plus the newest keeper of any age, deduplicated. The view
 * only exposes archive_allowed, active cams, so a cam switched off returns
 * nothing. Fails soft (null): the strip is decoration on a page whose core
 * data comes from getResortBySlug, and a missing view (migration 024 not
 * applied) must not fail the ISR revalidation.
 */
/** Frames one cam can write into one 6 h thinning bucket (24 at 900 s). */
const KEEPER_BUCKET_ROWS = (THIN_BUCKET_HOURS * 3_600) / CAPTURE_INTERVAL_S;

async function fetchCamStillRows(filter: { camId?: string; resortId?: string }, hours: number, now: Date): Promise<CamStillRow[] | null> {
  const since = new Date(now.getTime() - hours * 3_600_000).toISOString();
  const keeperSince = new Date(now.getTime() - KEEPER_RETENTION_DAYS * 86_400_000).toISOString();
  const base = () => {
    let q = supabase.from("cam_still_timeline").select("*");
    if (filter.camId) q = q.eq("cam_id", filter.camId);
    if (filter.resortId) q = q.eq("resort_id", filter.resortId);
    return q;
  };
  // Keepers: filterRetained()/stormKeeper() must see the newest storm bucket
  // whole to agree with selectPrune. A 6 h bucket holds at most
  // KEEPER_BUCKET_ROWS frames per cam at the 15-min cadence; the resort limit
  // covers 16 archive cams storming at once (prod max is 12 per resort,
  // 2026-11-07). The window query is unchanged: it is ≤ 48 h, which the
  // thinning never touches.
  const [win, keep] = await Promise.all([
    base().gte("captured_at", since).order("captured_at", { ascending: false }).limit(filter.camId ? MAX_TIMELINE_HOURS : 240),
    base().eq("keeper", true).gte("captured_at", keeperSince).order("captured_at", { ascending: false }).limit(filter.camId ? 2 * KEEPER_BUCKET_ROWS : 16 * KEEPER_BUCKET_ROWS),
  ]);
  const error = win.error ?? keep.error;
  if (error) {
    if (error.code && MISSING_TABLE_CODES.has(error.code)) {
      console.warn("[PeakCam] cam_still_timeline missing — apply migration 024; cam history unavailable");
    } else {
      console.warn("[PeakCam] Could not fetch cam still timeline:", error.message);
    }
    return null;
  }
  const seen = new Set<number>();
  const rows: CamStillRow[] = [];
  for (const row of [...((win.data ?? []) as CamStillRow[]), ...((keep.data ?? []) as CamStillRow[])]) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    rows.push(row);
  }
  return filterRetained(rows, now);
}

/**
 * Archived frames for one cam or one resort as public-URL frames, for the MCP
 * `get_cam_timeline` tool and the ask router: every in-window frame plus
 * surviving keepers, deduplicated and filtered against pruner retention. Null when
 * the view is unavailable.
 */
export async function getCamStillFrames(filter: { camId?: string; resortId?: string }, hours = 24): Promise<CamTimelineFrame[] | null> {
  const rows = await fetchCamStillRows(filter, clampHours(hours), new Date());
  return rows ? rows.map((row) => toFrame(row, supabaseUrl)) : null;
}

/**
 * Timeline for one archive-allowed cam: up to four frames from the last
 * `hours` (clamped to 48) and the newest storm keeper. Null when nothing is
 * on tape, the cam is not archive-allowed, or the query failed. This is the
 * function the MCP `get_cam_timeline(slug, camId, hours)` tool should call.
 */
export async function getCamTimeline(camId: string, hours = 24): Promise<CamTimeline | null> {
  const h = clampHours(hours);
  const now = new Date();
  const rows = await fetchCamStillRows({ camId }, h, now);
  if (!rows) return null;
  return shapeTimeline(rows, { camId, hours: h, now, supabaseUrl });
}

/**
 * The strip for a resort page: one query for every archived cam the resort
 * has, then the lead cam's timeline when it has frames, else the first cam
 * that does (lib/cam-timeline pickResortTimeline). `camOrder` is the page's
 * cam order, lead cam first.
 */
export async function getResortCamTimeline(resortId: string, camOrder: readonly string[], hours = 24): Promise<CamTimeline | null> {
  const h = clampHours(hours);
  const now = new Date();
  const rows = await fetchCamStillRows({ resortId }, h, now);
  if (!rows) return null;
  return pickResortTimeline(rows, camOrder, { hours: h, now, supabaseUrl });
}

/** Newest retained archived frame for a resort — the OG image background. Null when none. */
export async function getLatestArchivedStill(resortId: string): Promise<CamTimelineFrame | null> {
  const now = new Date();
  const keeperSince = new Date(now.getTime() - KEEPER_RETENTION_DAYS * 86_400_000).toISOString();
  const { data, error } = await supabase
    .from("cam_still_timeline")
    .select("*")
    .eq("resort_id", resortId)
    .gte("captured_at", keeperSince)
    .order("captured_at", { ascending: false })
    .limit(64);
  if (error) {
    if (!MISSING_TABLE_CODES.has(error.code)) console.warn("[PeakCam] Could not fetch latest archived still:", error.message);
    return null;
  }
  const retained = filterRetained((data ?? []) as CamStillRow[], now);
  return retained[0] ? toFrame(retained[0], supabaseUrl) : null;
}

/**
 * Newest `cam_stills.captured_at` across the archive, for `/api/v1/status`.
 * Two one-row probes, `keeper=eq.{false,true}&order=captured_at.desc&limit=1`,
 * each a backward scan of cam_stills_prune_idx (keeper, captured_at): ~0.6 ms
 * as anon on 2026-11-07 (98 k rows), where the unfiltered
 * `order=captured_at.desc&limit=1` is a seq scan + top-N sort (42 ms, growing
 * with the table) because there is no plain captured_at index. Both values
 * are needed: in a storm every new frame is a keeper. Fails soft to `null`
 * (missing table, error, the anon 3 s statement_timeout, empty archive) so
 * `/status` reports `checks.camStills` degraded instead of a 503.
 */
async function fetchNewestCamStillCapturedAt(): Promise<string | null> {
  const newest = async (keeper: boolean): Promise<string | null> => {
    const { data, error } = await supabase
      .from("cam_stills")
      .select("captured_at")
      .eq("keeper", keeper)
      .order("captured_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) {
      if (!MISSING_TABLE_CODES.has(error.code)) console.warn("[PeakCam] Could not fetch newest cam_stills timestamp:", error.message);
      return null;
    }
    return (data as { captured_at?: string } | null)?.captured_at ?? null;
  };
  try {
    const stamps = (await Promise.all([newest(false), newest(true)])).filter((t): t is string => !!t && !Number.isNaN(Date.parse(t)));
    return stamps.length ? stamps.reduce((a, b) => (Date.parse(a) >= Date.parse(b) ? a : b)) : null;
  } catch (err) {
    console.warn("[PeakCam] Could not fetch newest cam_stills timestamp:", err);
    return null;
  }
}

export const getNewestCamStillCapturedAt = unstable_cache(
  fetchNewestCamStillCapturedAt,
  ["peakcam:cam-stills:newest:v1", supabaseUrl],
  { revalidate: 300, tags: ["peakcam-resort-catalog"] },
);

// ─────────────────────────────────────────────────────────────
// Resort subpages (parity plan P2): history, normals, every cam's timeline
// ─────────────────────────────────────────────────────────────

/** One `snowpack_daily` row as the snow-report subpage reads it (migration 005). */
export interface SnowpackHistoryRow {
  date: string;
  station_id: string;
  snow_depth_in: number | null;
  swe_in: number | null;
  precip_accum_in: number | null;
  temp_max_f: number | null;
  temp_min_f: number | null;
  qc_flag: string;
}

const SNOWPACK_HISTORY_COLUMNS = "date,station_id,snow_depth_in,swe_in,precip_accum_in,temp_max_f,temp_min_f,qc_flag";

/**
 * The most recent `days` rows of `snowpack_daily` for a resort, newest first
 * (the same columns the MCP get_snow_history tool reads). Fails soft to []:
 * the history table is one section of the snow-report subpage, whose core
 * numbers come from getResortBySlug, and a missing table must not fail the
 * ISR revalidation.
 */
export async function getSnowpackHistory(resortId: string, days = 7): Promise<SnowpackHistoryRow[]> {
  const { data, error } = await supabase
    .from("snowpack_daily")
    .select(SNOWPACK_HISTORY_COLUMNS)
    .eq("resort_id", resortId)
    .order("date", { ascending: false })
    .limit(Math.max(1, Math.min(days, 60)));
  if (error) {
    if (!MISSING_TABLE_CODES.has(error.code)) console.warn("[PeakCam] Could not fetch snowpack history:", error.message);
    return [];
  }
  return (data ?? []) as unknown as SnowpackHistoryRow[];
}

/**
 * The peak of a station's 1991–2020 median snow depth across the water year
 * (`snotel_normals`, migration 005): the "typical season" figure the FAQ
 * quotes. Null for a resort without a station, a station the normals seed
 * does not cover, or a failed query (the FAQ then drops the question).
 */
export async function getStationNormalsSummary(stationId: string | null | undefined): Promise<StationNormalsSummary | null> {
  if (!stationId) return null;
  // Live-DB drift: migration 005 names these columns median_depth_in /
  // median_swe_in, but the table in prod (what scripts/seed-snotel-normals.ts
  // writes and scripts/snotel-sync.ts reads) has median_depth / median_swe.
  const { data, error } = await supabase
    .from("snotel_normals")
    .select("day_of_water_year, median_depth, median_swe")
    .eq("station_id", stationId)
    .not("median_depth", "is", null)
    .order("median_depth", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    if (!MISSING_TABLE_CODES.has(error.code)) console.warn("[PeakCam] Could not fetch station normals:", error.message);
    return null;
  }
  if (!data || data.median_depth == null) return null;
  const peak = Number(data.median_depth);
  if (!Number.isFinite(peak) || peak <= 0) return null;
  return {
    peakMedianDepthIn: peak,
    peakDayOfWaterYear: Number(data.day_of_water_year),
    peakMedianSweIn: data.median_swe == null ? null : Number(data.median_swe),
  };
}

/**
 * A timeline per archive-allowed cam for the webcams subpage: one query for
 * the resort, shaped per cam, in `camOrder`. Cams with nothing on tape are
 * absent from the map. Null when the view is missing or the query failed.
 */
export async function getResortCamTimelines(resortId: string, camOrder: readonly string[], hours = 24): Promise<Map<string, CamTimeline> | null> {
  const h = clampHours(hours);
  const now = new Date();
  const rows = await fetchCamStillRows({ resortId }, h, now);
  if (!rows) return null;
  const ids = new Set(rows.map((r) => r.cam_id));
  const out = new Map<string, CamTimeline>();
  for (const camId of [...camOrder.filter((id) => ids.has(id)), ...[...ids].filter((id) => !camOrder.includes(id))]) {
    const t = shapeTimeline(rows, { camId, hours: h, now, supabaseUrl });
    if (t) out.set(camId, t);
  }
  return out;
}

// ─────────────────────────────────────────────────────────────
// Cam timelapse clips (migrations 025 + 031)
// ─────────────────────────────────────────────────────────────

/**
 * Rendered clips for every archive-allowed cam of a resort from the public
 * `cam_timelapse_current` view (migration 031; joins through
 * cams.archive_allowed like the still timeline), shaped per cam in
 * `camOrder`: the current 24 h clip and the newest storm clips. Cams with
 * no clip are absent. Fails soft (null) when the view is missing — the
 * strip is decoration on a page whose core data comes from
 * getResortBySlug — so an unapplied migration never fails the ISR render.
 */
export async function getResortTimelapses(resortId: string, camOrder: readonly string[] = []): Promise<CamTimelapses[] | null> {
  const { data, error } = await supabase
    .from("cam_timelapse_current")
    .select("id,cam_id,resort_id,window,url,poster_url,frames,starts_at,ends_at,bytes,rendered_at,storm_date")
    .eq("resort_id", resortId)
    .order("rendered_at", { ascending: false })
    .limit(400);
  if (error) {
    if (MISSING_TABLE_CODES.has(error.code)) {
      console.warn("[PeakCam] cam_timelapse_current missing — apply migration 031; timelapses unavailable");
    } else {
      console.warn("[PeakCam] Could not fetch cam timelapses:", error.message);
    }
    return null;
  }
  return shapeTimelapses((data ?? []) as CamTimelapseRow[], camOrder);
}

// ── Season history (P5, migration 030) ───────────────────────


/** Error codes for a column or function that a migration has not created yet. */
const MISSING_COLUMN_CODES = new Set(["42703", "PGRST204"]);
const MISSING_FUNCTION_CODES = new Set(["PGRST202", "42883"]);

const HISTORY_PAGE_SIZE = 1000;

/**
 * Every `snowpack_daily` row for a resort on or after `since`, oldest
 * first, paged through PostgREST's 1,000-row limit. Ten water years is
 * about 3,650 rows (four pages). Throws on a failed query, like the
 * catalogue reads, so an ISR revalidation fails rather than caching an
 * empty history.
 */
export async function getSnowpackDailySince(resortId: string, since: string): Promise<DailyRow[]> {
  const out: DailyRow[] = [];
  for (let from = 0; ; from += HISTORY_PAGE_SIZE) {
    const { data, error } = await supabase
      .from("snowpack_daily")
      .select("date,snow_depth_in,swe_in,new_snow_in,qc_flag")
      .eq("resort_id", resortId)
      .gte("date", since)
      .order("date", { ascending: true })
      .range(from, from + HISTORY_PAGE_SIZE - 1);
    if (error) {
      // Before migration 030 the new_snow_in column does not exist; read without it.
      if (MISSING_COLUMN_CODES.has(error.code)) return getSnowpackDailyLegacy(resortId, since);
      throw error;
    }
    for (const r of data ?? []) {
      out.push({
        date: String(r.date),
        snowDepthIn: r.snow_depth_in == null ? null : Number(r.snow_depth_in),
        sweIn: r.swe_in == null ? null : Number(r.swe_in),
        newSnowIn: r.new_snow_in == null ? null : Number(r.new_snow_in),
        qcFlag: r.qc_flag,
      });
    }
    if (!data || data.length < HISTORY_PAGE_SIZE) return out;
  }
}

async function getSnowpackDailyLegacy(resortId: string, since: string): Promise<DailyRow[]> {
  const out: DailyRow[] = [];
  for (let from = 0; ; from += HISTORY_PAGE_SIZE) {
    const { data, error } = await supabase
      .from("snowpack_daily")
      .select("date,snow_depth_in,swe_in,qc_flag")
      .eq("resort_id", resortId)
      .gte("date", since)
      .order("date", { ascending: true })
      .range(from, from + HISTORY_PAGE_SIZE - 1);
    if (error) throw error;
    for (const r of data ?? []) {
      out.push({ date: String(r.date), snowDepthIn: r.snow_depth_in == null ? null : Number(r.snow_depth_in), sweIn: r.swe_in == null ? null : Number(r.swe_in), newSnowIn: null, qcFlag: r.qc_flag });
    }
    if (!data || data.length < HISTORY_PAGE_SIZE) return out;
  }
}

// ── Reading day of each station report (audit #4, lib/provenance.ts) ──

/** How far back the day lookup reads: snotel-sync builds a report from the newest day inside an 8-day AWDB window. */
const SNOWPACK_DAYS_LOOKBACK_DAYS = 10;

interface SnowpackDayQueryRow {
  resort_id: string;
  date: string;
  station_id: string;
  created_at?: string | null;
}

async function fetchLatestSnowpackDays(): Promise<SnowpackDaysIndex> {
  // Stamped before the read: a day written while the pages are being read
  // counts as "after this snapshot" (lib/provenance.ts reportObservedDate).
  const readAt = new Date().toISOString();
  const since = new Date(Date.now() - SNOWPACK_DAYS_LOOKBACK_DAYS * 86_400_000).toISOString().slice(0, 10);
  // Paged: about 124 station resorts x 10 days is past PostgREST's 1,000-row
  // ceiling. (resort_id, date) is the primary key, so the order is total.
  const read = (columns: string) =>
    fetchAllPages<SnowpackDayQueryRow>(
      () =>
        supabase
          .from("snowpack_daily")
          .select(columns)
          .gte("date", since)
          .neq("station_id", MODEL_STATION_ID)
          .order("resort_id", { ascending: true })
          .order("date", { ascending: false }) as unknown as PagedQuery<SnowpackDayQueryRow>,
    );
  let result = await read("resort_id,date,station_id,created_at");
  // created_at is in the migration 005 file, but migrations are applied by
  // hand: without the column the read still succeeds and is cached, and
  // lib/provenance.ts serves no reading day (it cannot prove one by date).
  if (result.error?.code && MISSING_COLUMN_CODES.has(result.error.code)) result = await read("resort_id,date,station_id");
  if (result.error) {
    if (result.error.code && MISSING_TABLE_CODES.has(result.error.code)) return { readAt, byResort: {} };
    throw result.error;
  }
  const byResort: Record<string, SnowpackDayRef[]> = {};
  for (const row of result.data) {
    if (!row.resort_id || !row.date) continue;
    (byResort[row.resort_id] ??= []).push({ date: String(row.date), stationId: row.station_id, createdAt: row.created_at ?? null });
  }
  return { readAt, byResort };
}

const fetchLatestSnowpackDaysSingleFlight = singleFlight(fetchLatestSnowpackDays);
const getLatestSnowpackDaysCached = unstable_cache(
  () => fetchLatestSnowpackDaysSingleFlight(),
  ["peakcam:snowpack-days:v1", supabaseUrl],
  { revalidate: PUBLIC_API_STATIONS_REVALIDATE_SECONDS, tags: ["peakcam-resort-catalog"] },
);

/**
 * The last ten days of station rows in `snowpack_daily` per resort id,
 * newest first: what lib/provenance.ts needs to say which day's reading a
 * SNOTEL snow report carries (the report row itself only has the sync's
 * write time). One paged read for the whole catalogue, cached 15 minutes
 * beside the station index. Deliberately not part of fetchAllResorts().
 *
 * Never rejects. A failed read is not cached and returns the empty index,
 * so the catalogue and the pages still render and every reading day reads
 * "not known" until the next call succeeds.
 */
export async function getLatestSnowpackDays(): Promise<SnowpackDaysIndex> {
  try {
    return await getLatestSnowpackDaysCached();
  } catch (error) {
    console.warn("[PeakCam] Could not read recent station days; reading days are left unknown:", (error as { message?: string } | null)?.message ?? error);
    return EMPTY_SNOWPACK_DAYS;
  }
}

/**
 * The cumulative new-snow normal for a station (migration 030 columns on
 * `snotel_normals`), by day of water year. Empty before the normals seed
 * has run or when the columns do not exist yet (fails soft: the page shows
 * the curve without a band).
 */
export async function getStationCumulativeNormals(stationId: string): Promise<CumulativeNormalRow[]> {
  const { data, error } = await supabase
    .from("snotel_normals")
    .select("day_of_water_year,cum_snow_mean_in,cum_snow_p25_in,cum_snow_p75_in,cum_snow_years,cum_snow_recent_mean_in,cum_snow_recent_years")
    .eq("station_id", stationId)
    .order("day_of_water_year", { ascending: true });
  if (error) {
    if (MISSING_COLUMN_CODES.has(error.code) || MISSING_TABLE_CODES.has(error.code)) {
      console.warn("[PeakCam] snotel_normals cumulative columns missing — apply migration 030 and run seed-normals");
      return [];
    }
    throw error;
  }
  return (data ?? [])
    .filter((r) => r.cum_snow_mean_in != null)
    .map((r) => ({
      dayOfWaterYear: r.day_of_water_year,
      meanIn: Number(r.cum_snow_mean_in),
      p25In: r.cum_snow_p25_in == null ? null : Number(r.cum_snow_p25_in),
      p75In: r.cum_snow_p75_in == null ? null : Number(r.cum_snow_p75_in),
      years: r.cum_snow_years,
      recentMeanIn: r.cum_snow_recent_mean_in == null ? null : Number(r.cum_snow_recent_mean_in),
      recentYears: r.cum_snow_recent_years,
    }));
}

/** The monthly climatology rows for a station (migration 030); empty when the table is missing. */
export async function getStationMonthlyNormals(stationId: string): Promise<MonthlyNormalRow[]> {
  const { data, error } = await supabase.from("snotel_monthly_normals").select("*").eq("station_id", stationId);
  if (error) {
    if (MISSING_TABLE_CODES.has(error.code)) {
      console.warn("[PeakCam] snotel_monthly_normals missing — apply migration 030 and run seed-normals");
      return [];
    }
    throw error;
  }
  return (data ?? []).map((r) => ({
    month: r.month,
    window: r.window as NormalWindow,
    avgSnowfallIn: r.avg_snowfall_in == null ? null : Number(r.avg_snowfall_in),
    avgSnowDays: r.avg_snow_days == null ? null : Number(r.avg_snow_days),
    avgDepthIn: r.avg_depth_in == null ? null : Number(r.avg_depth_in),
    maxStormIn: r.max_storm_in == null ? null : Number(r.max_storm_in),
    maxStormStart: r.max_storm_start ?? null,
    maxStormEnd: r.max_storm_end ?? null,
    yearsTracked: r.years_tracked ?? 0,
  }));
}

/**
 * Per-resort season aggregates from the `season_stats` SQL function
 * (migration 030). `powderIn` is lib/season-stats.ts POWDER_DAY_IN, passed
 * in so the threshold lives in one place. Null when the function does not
 * exist yet, so the leaderboards can say "not available" instead of 500.
 */
export async function getSeasonAggregates(powderIn: number, seasonStart: string, weekStart: string): Promise<SeasonAggregateRow[] | null> {
  const { data, error } = await supabase.rpc("season_stats", { powder_in: powderIn, season_start: seasonStart, week_start: weekStart });
  if (error) {
    if (MISSING_FUNCTION_CODES.has(error.code)) {
      console.warn("[PeakCam] season_stats() missing — apply migration 030; leaderboards unavailable");
      return null;
    }
    throw error;
  }
  return ((data ?? []) as Array<Record<string, unknown>>).map((r) => ({
    resortId: String(r.resort_id),
    stationId: (r.station_id as string | null) ?? null,
    seasonTotalIn: Number(r.season_total_in ?? 0),
    snowDays: Number(r.snow_days ?? 0),
    powderDays: Number(r.powder_days ?? 0),
    daysMeasured: Number(r.days_measured ?? 0),
    deepestBaseIn: r.deepest_base_in == null ? null : Number(r.deepest_base_in),
    deepestBaseDate: (r.deepest_base_date as string | null) ?? null,
    weekTotalIn: Number(r.week_total_in ?? 0),
    lastDate: (r.last_date as string | null) ?? null,
    latestDepthIn: r.latest_depth_in == null ? null : Number(r.latest_depth_in),
  }));
}
