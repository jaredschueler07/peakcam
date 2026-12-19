// SSR and pipeline readers only. The browser receives a narrow projection,
// never the raw tables, even when Supabase adds columns.
import { withFetchRetry, withFetchTimeout, SUPABASE_FETCH_TIMEOUT_MS } from "../supabase";
import type { LiveConditions, PublicUserCondition } from "../types";
import { reportClient } from "./report-server";

function reader() {
  return reportClient(withFetchRetry(withFetchTimeout(fetch, SUPABASE_FETCH_TIMEOUT_MS)));
}

export async function getLiveConditions(resortId: string): Promise<LiveConditions | null> {
  const db = reader();
  if (!db) return null;
  const { data, error } = await db
    .from("resort_conditions_live")
    .select("resort_id,top_snow_quality,snow_quality_votes,snow_quality_score,top_comfort,comfort_votes,comfort_score,total_votes_12h")
    .eq("resort_id", resortId)
    .maybeSingle();
  if (error) console.warn("[PeakCam] Live conditions unavailable:", error.code);
  return data ?? null;
}

export async function getUserConditions(resortId: string, limit = 10): Promise<PublicUserCondition[]> {
  const db = reader();
  if (!db) return [];
  const { data, error } = await db
    .from("public_user_conditions")
    .select("id,snow_quality,visibility,wind,trail_conditions,notes,created_at")
    .eq("resort_id", resortId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) console.warn("[PeakCam] User reports unavailable:", error.code);
  return data ?? [];
}
