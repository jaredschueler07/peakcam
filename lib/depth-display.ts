// ─────────────────────────────────────────────────────────────
// Compact display metadata for telemetry snow `base_depth` values.
//
// Depends only on pure helpers and types, so both
// Server Components and Client Components can import it without pulling
// server code into the browser bundle.
// ─────────────────────────────────────────────────────────────

import {
  formatOfficialDepth,
  freshOfficialDepth,
  parseStrictIsoTimestamp,
  visibleBaseDepth,
  type OfficialDepth,
} from "./depth/public";
import { MODEL_ESTIMATE_TITLE, isModelEstimate } from "./snow-source";
import { localDay } from "./resort-timezone";
import type { ResortWithData, SnowReport, SnowReportSource } from "./types";

export { visibleBaseDepth };

export type DepthOriginLabel = "Station" | "Resort" | "Est." | "Base" | "Stale";

export interface DepthDisplay {
  /** Base depth in inches, or null when absent or a suppressed modeled zero. */
  value: number | null;
  /** Formatted text: e.g. `36″`, `0″` (measured/non-model zero), or `—` (null). */
  formatted: string;
  /** Compact origin label for tight UI slots. */
  label: DepthOriginLabel;
  /** Tooltip explaining the reading origin, or undefined when generic/absent. */
  title: string | undefined;
  /** Screen-reader expansion paired with `label` so touch/AT users get the origin. */
  srNote: string | undefined;
  /** True only when `value != null` and the source is `open_meteo`. */
  isEstimated: boolean;
  /** True only when `value != null` and the source is `snotel`. */
  isStation: boolean;
}

export const STATION_DEPTH_TITLE = "SNOTEL station snow depth (single-point sensor reading)";
const RESORT_DEPTH_TITLE = "Resort-reported base depth";
const BLEND_DEPTH_TITLE = "PeakCam blended base depth";

/**
 * Compact value, origin label (`Station` / `Est.` / `Base`), tooltip, and
 * screen-reader note for a telemetry `base_depth` reading.
 */
export function depthDisplay(
  baseDepth: number | null | undefined,
  source?: SnowReportSource | null,
): DepthDisplay {
  const value = visibleBaseDepth({ base_depth: baseDepth, source });
  if (value == null) {
    return {
      value: null,
      formatted: "—",
      label: "Base",
      title: undefined,
      srNote: undefined,
      isEstimated: false,
      isStation: false,
    };
  }
  if (source === "snotel") {
    return {
      value,
      formatted: `${value}″`,
      label: "Station",
      title: STATION_DEPTH_TITLE,
      srNote: " (SNOTEL station snow depth)",
      isEstimated: false,
      isStation: true,
    };
  }
  if (isModelEstimate(source)) {
    return {
      value,
      formatted: `${value}″`,
      label: "Est.",
      title: MODEL_ESTIMATE_TITLE,
      srNote: " (weather-model estimate)",
      isEstimated: true,
      isStation: false,
    };
  }
  const title =
    source === "manual" || source === "resort"
      ? RESORT_DEPTH_TITLE
      : source === "pipeline"
        ? BLEND_DEPTH_TITLE
        : undefined;
  const srNote =
    source === "manual" || source === "resort"
      ? " (resort-reported base depth)"
      : source === "pipeline"
        ? " (PeakCam blended base depth)"
        : undefined;
  return {
    value,
    formatted: `${value}″`,
    label: "Base",
    title,
    srNote,
    isEstimated: false,
    isStation: false,
  };
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;
const MODEL_MAX_AGE_MS = 36 * 3_600_000;
const MODEL_MAX_FUTURE_MS = 15 * 60_000;

type SnowObservationMeta = {
  source?: SnowReportSource | null;
  observed_date?: string | null;
  observed_time_zone?: string | null;
  model_valid_at?: string | null;
};

// Compare calendar days at the resort. A UTC midnight rollover can otherwise
// drop yesterday's daily observation in the middle of the ski day.
function stationDayCurrent(day: string, now: Date, zone?: string | null): boolean {
  if (typeof day !== "string" || !DAY_RE.test(day)) return false;
  const reading = Date.parse(day + "T00:00:00Z");
  if (!Number.isFinite(reading) || new Date(reading).toISOString().slice(0, 10) !== day) return false;
  try {
    const today = Date.parse(localDay(now, zone ?? "UTC") + "T00:00:00Z");
    return reading === today || today - reading === DAY_MS;
  } catch {
    return false;
  }
}

/**
 * Pure freshness check for the underlying snow observation metadata,
 * independent of whether `base_depth` is populated.
 *
 * - SNOTEL gives a calendar day, not a time of day. Tolerate the ordinary
 *   one-day reporting lag in the resort's time zone; a re-fetch of an older
 *   day never makes it current.
 * - Open-Meteo `model_valid_at` must be within [now - 36h, now + 15m].
 * - Missing dates and non-SNOTEL/non-model sources return `false`; explicit
 *   malformed dates fail closed (`true`).
 */
export function staleSnowObservation(
  report: SnowObservationMeta | null | undefined,
  now: Date,
): boolean {
  if (!report) return false;
  if (report.source === "snotel") {
    const day = report.observed_date;
    return Boolean(day && !stationDayCurrent(day, now, report.observed_time_zone));
  }
  if (isModelEstimate(report.source)) {
    const hour = report.model_valid_at;
    if (!hour) return false;
    const ms = now.getTime();
    const hourMs = parseStrictIsoTimestamp(hour);
    return (
      !Number.isFinite(ms) ||
      hourMs === null ||
      ms - hourMs > MODEL_MAX_AGE_MS ||
      hourMs - ms > MODEL_MAX_FUTURE_MS
    );
  }
  return false;
}

/**
 * Return the original `report` reference when `null` or fresh, or a shallow
 * copy with stale snow-observation fields nulled when expired. Retains
 * independent `official_depth`, lift/trail status, the `snowing_now` forecast
 * flag, and provenance metadata without mutating the input.
 */
export function currentSnowReadings(report: SnowReport | null, now: Date): SnowReport | null {
  if (!report || !staleSnowObservation(report, now)) return report;
  return {
    ...report,
    base_depth: null,
    new_snow_24h: null,
    new_snow_48h: null,
    swe_in: null,
    pct_of_normal: null,
    trend_7d: null,
    conditions: null,
    outlook: null,
    auto_cond_rating: null,
  };
}

/** Apply after joining the station day. Preserve the raw API and history rows. */
export function withCurrentSnow(resort: ResortWithData, now: Date): ResortWithData {
  if (resort.snowReadingsStale) return resort;
  const snow = currentSnowReadings(resort.snow_report, now);
  if (snow === resort.snow_report) return resort;
  return { ...resort, snow_report: snow, snowReadingsStale: true };
}

/**
 * Depth display preferring a fresh operator-reported `official_depth` range
 * on the resort cards. The underlying station or model reading stays separate.
 * A measured station zero remains a reading when the resort has no report.
 * Sets `value` to `official.minIn` for range sorting only.
 */
export function resortDepthDisplay(
  report: {
    base_depth?: number | null;
    source?: SnowReportSource | null;
    official_depth?: OfficialDepth | null;
    observed_date?: string | null;
    observed_time_zone?: string | null;
    model_valid_at?: string | null;
    updated_at?: string | null;
  } | null | undefined,
  now: Date = new Date(),
): DepthDisplay {
  const base = depthDisplay(report?.base_depth, report?.source);
  const official = freshOfficialDepth(report, now);
  const stale = staleSnowObservation(report, now);
  if (!official) {
    if (stale) {
      const origin =
        report?.source === "snotel"
          ? `station reading from ${report.observed_date}`
          : `model estimate from ${report?.model_valid_at}`;
      const title = `Outdated ${origin}`;
      return { ...depthDisplay(null, report?.source), label: "Stale", title, srNote: ` (${title})` };
    }
    if (base.value == null) {
      const title = "No current base depth is available. The slopes may still have snow.";
      return { ...base, title, srNote: " (depth unavailable)" };
    }
    return base;
  }
  const station = base.isStation && !stale ? ` · Station ${base.formatted}` : "";
  return {
    value: official.minIn,
    formatted: formatOfficialDepth(official),
    label: "Resort",
    title: `${RESORT_DEPTH_TITLE} (${official.label})${station}`,
    srNote: ` (resort-reported base depth, ${official.label}${station})`,
    isEstimated: false,
    isStation: false,
  };
}
