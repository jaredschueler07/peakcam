// ─────────────────────────────────────────────────────────────
// Provenance of a snow report: which reading it carries.
//
// `snow_reports` has one timestamp, `updated_at`, which the sync scripts set
// to the insert time. A SNOTEL value changes once a day while snotel-sync
// re-reads it five times a day, so `updated_at` says when PeakCam last
// checked the source, not when the station took the reading. The reading's
// own day is not stored on the report row. It is recovered here from
// `snowpack_daily`: snotel-sync upserts (resort, AWDB day) right before it
// inserts the report built from that same day, and `created_at` on that row
// is when the day was first written.
//
// Pure: no Supabase, no Next. `getLatestSnowpackDays()` in lib/supabase.ts
// loads the index; the API catalogue load and the two resort pages attach
// the day to the report as `observed_date`, and every serializer, sentence
// and page reads that one property through `reportObservedDate()`. A future
// `snow_reports.observed_date` column would fill the same property and win
// over the join.
//
// `sourceKindOf()` is the other half of provenance: one normalized word for
// what kind of evidence a number rests on, whatever feed vocabulary the
// object it sits on uses.
// ─────────────────────────────────────────────────────────────

import { normalizeStrictIsoTimestamp } from "./depth/public";
import { resortTimeZone, type TimeZoneResort } from "./resort-timezone";
import { endOfDayUtc } from "./stations/types";
import type { SnowReport } from "./types";

/** `snowpack_daily.station_id` of the rows model-sync writes; they record no observation. */
export const MODEL_STATION_ID = "open-meteo";

/**
 * Slack between the sync host's clock (which stamps `snow_reports.updated_at`)
 * and the database's (which stamps `snowpack_daily.created_at`).
 */
export const OBSERVED_DAY_CLOCK_SLACK_MS = 2 * 60_000;

/** One recent `snowpack_daily` row: the slice the day lookup needs. */
export interface SnowpackDayRef {
  /** YYYY-MM-DD: the source's own label for the day (the AWDB daily date). */
  date: string;
  stationId: string;
  /** When the row was first written; null when the column could not be read, and then the row dates no report. */
  createdAt: string | null;
}

/** Recent station days per resort id, with the instant the snapshot was read. */
export interface SnowpackDaysIndex {
  /** ISO instant the index was read from the database; null for the empty fail-soft index. */
  readAt: string | null;
  byResort: Record<string, SnowpackDayRef[]>;
}

export const EMPTY_SNOWPACK_DAYS: SnowpackDaysIndex = { readAt: null, byResort: {} };

/** The slice of a report the lookup reads (a `snow_reports` row fits). */
export type ObservedReport = Pick<SnowReport, "source" | "updated_at" | "observed_date">;

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

function isIsoDay(value: unknown): value is string {
  return typeof value === "string" && ISO_DAY.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

/**
 * The day (YYYY-MM-DD) of the station reading a report was built from, or
 * null when PeakCam does not know it.
 *
 * Null unless the report is a station report (`source === "snotel"` on a
 * resort with a station): a model estimate observes nothing. A day already
 * on the report wins. Otherwise, from `days`, the newest day of the
 * resort's current station that is not after the report's own UTC day and
 * was first written no later than the report (plus clock slack), so a
 * report served from an hour-old cache never takes a day that arrived
 * after it. When `indexReadAt` is given and the report is newer than that
 * snapshot, the day it was built from may not be in the snapshot yet, and
 * the answer is null rather than the day before. The newest candidate must
 * carry `createdAt`; a row without it proves nothing and the answer is null.
 *
 * `station` is the resort's `snotel_station_id`, or a boolean when only the
 * day already on the report is wanted. The join needs the id: `days` holds
 * one row per (resort, date), so after a station change the old station's
 * rows sit beside the new one's, and a row another station wrote is not
 * this report's reading. Without the id there is no join.
 */
export function reportObservedDate(
  report: ObservedReport | null | undefined,
  station: boolean | string | null | undefined,
  days?: readonly SnowpackDayRef[] | null,
  indexReadAt?: string | null,
): string | null {
  if (!report || report.source !== "snotel" || !station) return null;
  if (isIsoDay(report.observed_date)) return report.observed_date;
  if (typeof station !== "string" || !days?.length) return null;
  const reportMs = Date.parse(report.updated_at);
  if (Number.isNaN(reportMs)) return null;
  if (indexReadAt) {
    const readMs = Date.parse(indexReadAt);
    if (!Number.isNaN(readMs) && reportMs + OBSERVED_DAY_CLOCK_SLACK_MS > readMs) return null;
  }
  const reportDay = new Date(reportMs).toISOString().slice(0, 10);
  let best: string | null = null;
  let proven = false;
  for (const day of days) {
    if (day.stationId !== station || day.stationId === MODEL_STATION_ID || !isIsoDay(day.date) || day.date > reportDay) continue;
    if (day.createdAt != null) {
      const createdMs = Date.parse(day.createdAt);
      if (Number.isNaN(createdMs) || createdMs > reportMs + OBSERVED_DAY_CLOCK_SLACK_MS) continue;
    }
    if (best === null || day.date > best) {
      best = day.date;
      proven = day.createdAt != null;
    }
  }
  // `created_at` is the only proof the day was on file when the report was
  // written. A row without it (the column could not be read) may have been
  // written by a later sync than the one behind a cached report, the day
  // before the report's UTC day as easily as that day itself, so the newest
  // candidate has to carry it: otherwise the day is not known.
  return proven ? best : null;
}

/**
 * The reading day as an instant, stamped at the end of its UTC day: the same
 * convention `measuredNow[].observedAt` uses for a daily value, so the two
 * agree inside one payload. Day resolution; never a clock time of its own.
 */
export function reportObservedAt(report: ObservedReport | null | undefined, hasStation: boolean): string | null {
  const day = reportObservedDate(report, hasStation);
  return day ? endOfDayUtc(day) : null;
}

/** Valid UTC ISO instant for an `open_meteo` model valid hour, or null otherwise. */
export function reportModelValidAt(
  report: Pick<SnowReport, "source" | "model_valid_at"> | null | undefined,
): string | null {
  return report?.source === "open_meteo" ? normalizeStrictIsoTimestamp(report.model_valid_at) : null;
}

type ResortWithReport = Partial<TimeZoneResort> & { id: string; snotel_station_id?: string | null; snow_report: SnowReport | null };

/** One resort with its report's reading day filled from the index; the same object when there is nothing to add. */
export function withObservedDate<T extends ResortWithReport>(resort: T, index: SnowpackDaysIndex | null | undefined): T {
  const report = resort.snow_report;
  if (!report || !index || isIsoDay(report.observed_date)) return resort;
  const day = reportObservedDate(report, resort.snotel_station_id, index.byResort[resort.id], index.readAt);
  if (!day) return resort;
  const { state, country, lng, lat } = resort;
  const zone = state && country && typeof lng === "number" && Number.isFinite(lng)
    ? { observed_time_zone: resortTimeZone({ state, country, lng, lat }) } : {};
  return { ...resort, snow_report: { ...report, observed_date: day, ...zone } };
}

/** The catalogue with every station report's reading day filled from the index. Never overwrites a day already on a report. */
export function withObservedDates<T extends ResortWithReport>(resorts: readonly T[], index: SnowpackDaysIndex | null | undefined): T[] {
  return resorts.map((resort) => withObservedDate(resort, index));
}

// ── Source kind ──────────────────────────────────────────────

/**
 * What kind of evidence a number rests on, in one vocabulary for every
 * object the API serves. The `source` fields keep naming the specific feed,
 * and those vocabularies differ on purpose: a snow report says `open_meteo`
 * (the raw `snow_reports.source`) where a score component and a conditions
 * field say `model`. This is the field a client can compare across them.
 */
export const SOURCE_KINDS = ["station", "model", "operator", "derived", "profile"] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

/**
 * The kind for any source word PeakCam serves: a `snow_reports.source`
 * (MeasurementSource), a score source, a conditions-contract source
 * (`station:<network>` included) or a station network id. `hasStation`
 * matters only for `snotel`: a SNOTEL-labelled report on a resort with no
 * station is not a station reading, the same split `reportScoreSource`
 * (lib/score.ts) and `reportFieldSource` (lib/conditions-contract.ts) make.
 * `none`, null and anything unrecognised have no kind.
 */
export function sourceKindOf(source: string | null | undefined, hasStation = true): SourceKind | null {
  if (!source) return null;
  if (source.startsWith("station:")) return "station";
  switch (source) {
    case "snotel":
      return hasStation ? "station" : "derived";
    case "ghcn":
    case "nws":
    case "bc_asws":
    case "eccc":
      return "station";
    case "open_meteo":
    case "model":
      return "model";
    case "resort":
    case "manual":
    case "operator":
      return "operator";
    case "pipeline":
    case "derived":
      return "derived";
    case "profile":
      return "profile";
    default:
      return null;
  }
}
