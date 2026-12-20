import { createClient } from "@supabase/supabase-js";
import type { SeasonAggregateRow } from "../leaderboards";
import { withFetchTimeout, SUPABASE_FETCH_TIMEOUT_MS } from "../supabase";

const MISSING_FUNCTION_CODES = new Set(["PGRST202", "42883"]);

/**
 * Per-resort season aggregates from the `season_stats` SQL function
 * (migrations 030 and 044). `powderIn` is lib/season-stats.ts POWDER_DAY_IN, passed
 * in so the threshold lives in one place. Null when the function does not
 * exist yet, so the leaderboards can say "not available" instead of 500.
 */
export async function getSeasonAggregates(powderIn: number, seasonStart: string, weekStart: string): Promise<SeasonAggregateRow[] | null> {
  // Only the server-side single-flight loader supplies dates and threshold.
  // Keep this separate from browser clients. Never retry with the anon key.
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) return null;
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: withFetchTimeout(fetch, SUPABASE_FETCH_TIMEOUT_MS) },
  });
  const { data, error } = await db.rpc("season_stats", { powder_in: powderIn, season_start: seasonStart, week_start: weekStart });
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
