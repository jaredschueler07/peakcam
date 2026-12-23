// ─────────────────────────────────────────────────────────────
// The write side of the live snow report, shared by the two production
// feeds: scripts/snotel-sync.ts (source "snotel") and scripts/model-sync.ts
// (source "open_meteo"). Each script keeps its own fetch-and-QC half and
// hands the result here, so the row shapes, the `"tags||narrative"` packing
// and the error text cannot drift between SNOTEL and non-SNOTEL resorts.
//
// Row builders are pure. The writer takes the Supabase URL, the service-role
// headers and (for tests) a fetch implementation; importing this module
// reads no env.
// ─────────────────────────────────────────────────────────────

import type { computeConditions, UserConditionReport } from "./conditions-engine";
import { normalizeStrictIsoTimestamp } from "./depth/public";

export type SnowReportSource = "snotel" | "open_meteo";

/** The part of the conditions engine's result a `snow_reports` row stores. */
export type ReportConditions = Pick<
  ReturnType<typeof computeConditions>,
  "tags" | "narrative" | "trend7d" | "outlook" | "condRating"
>;

export interface SnowReportInput {
  resortId: string;
  source: SnowReportSource;
  /** Station or model depth in inches; rounded to a whole inch in the row. */
  baseDepthIn: number | null;
  /** Stored as given: the caller decides the rounding for its source. */
  newSnow24hIn: number;
  newSnow48hIn: number;
  sweIn: number | null;
  /** Null where there is no climatology (every model-sync resort). */
  pctOfNormal: number | null;
  conditions: ReportConditions;
  snowingNow: boolean;
  /** Resort-local or UTC ISO timestamp with explicit zone for `open_meteo` rows; normalized to UTC `model_valid_at`. */
  modelValidAt?: string | null;
}

/** `snow_reports.conditions` is one string: `"tag1,tag2||narrative"`. */
export function packConditions(tags: readonly string[], narrative: string): string {
  return `${tags.join(",")}||${narrative}`;
}

export function buildSnowReportRow(input: SnowReportInput, now: Date = new Date()) {
  const { conditions } = input;
  const modelValidAt = input.source === "open_meteo" ? normalizeStrictIsoTimestamp(input.modelValidAt) : null;
  return {
    resort_id: input.resortId,
    base_depth: input.baseDepthIn != null ? Math.round(input.baseDepthIn) : null,
    new_snow_24h: input.newSnow24hIn,
    new_snow_48h: input.newSnow48hIn,
    swe_in: input.sweIn,
    pct_of_normal: input.pctOfNormal,
    trend_7d: conditions.trend7d,
    outlook: conditions.outlook,
    auto_cond_rating: conditions.condRating,
    conditions: packConditions(conditions.tags, conditions.narrative),
    snowing_now: input.snowingNow,
    source: input.source,
    updated_at: now.toISOString(),
    ...(modelValidAt != null ? { model_valid_at: modelValidAt } : {}),
  };
}

/** One `snowpack_daily` row; the columns beyond the key differ per feed. */
export type SnowpackDailyRow = {
  resort_id: string;
  station_id: string;
  date: string;
} & Record<string, unknown>;

export interface SnowReportWriterOptions {
  supabaseUrl: string;
  /** Service-role headers with the JSON content type. */
  headers: Record<string, string>;
  fetchImpl?: typeof fetch;
}

/** How far back a user report still counts toward the blend. */
export const USER_REPORT_WINDOW_MS = 24 * 3600_000;

export function createSnowReportWriter({ supabaseUrl, headers, fetchImpl = fetch }: SnowReportWriterOptions) {
  const rest = `${supabaseUrl}/rest/v1`;

  async function write(what: string, url: string, init: RequestInit): Promise<void> {
    const resp = await fetchImpl(url, init);
    if (!resp.ok) {
      const text = await resp.text();
      throw new Error(`${what} failed (${resp.status}): ${text}`);
    }
  }

  return {
    /** Unflagged user reports from the last 24 h; a failed read is an empty list, never a failed resort. */
    async fetchUserReports(resortId: string, now: Date = new Date()): Promise<UserConditionReport[]> {
      const cutoff = new Date(now.getTime() - USER_REPORT_WINDOW_MS).toISOString();
      const url =
        `${rest}/user_conditions?resort_id=eq.${resortId}&is_flagged=eq.false&created_at=gte.${cutoff}` +
        `&select=snow_quality,visibility,wind,trail_conditions`;
      const resp = await fetchImpl(url, { headers });
      if (!resp.ok) return [];
      return await resp.json();
    },

    /** Upsert on the table's (resort, station, date) key. */
    upsertSnowpackDaily(row: SnowpackDailyRow): Promise<void> {
      return write("snowpack_daily upsert", `${rest}/snowpack_daily`, {
        method: "POST",
        headers: { ...headers, Prefer: "resolution=merge-duplicates" },
        body: JSON.stringify(row),
      });
    },

    /** Append one `snow_reports` row (the table is append-only). */
    insertSnowReport(input: SnowReportInput, now: Date = new Date()): Promise<void> {
      return write("snow_reports insert", `${rest}/snow_reports`, {
        method: "POST",
        headers,
        body: JSON.stringify(buildSnowReportRow(input, now)),
      });
    },

    updateResortRating(resortId: string, condRating: string): Promise<void> {
      return write("resorts.cond_rating update", `${rest}/resorts?id=eq.${resortId}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ cond_rating: condRating }),
      });
    },
  };
}

export type SnowReportWriter = ReturnType<typeof createSnowReportWriter>;
