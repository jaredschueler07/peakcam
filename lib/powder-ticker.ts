// ─────────────────────────────────────────────────────────────
// Rows for the homepage "Pow day" ticker and the "Pow Day" banner.
//
// One list feeds both (components/home/PowderTicker.tsx and PowderAlert in
// components/browse/BrowsePage.tsx), so they cannot disagree. A row is a
// resort whose latest snow report shows at least POWDER_DAY_IN of new snow in
// 24 hours, with two rules on top:
//
// - `modelEstimate` is set when the number is an Open-Meteo weather-model
//   estimate (snow_reports.source = 'open_meteo'), so the UI prints "est."
//   beside it. No snow-report number is called "live": a SNOTEL report is up
//   to 12 h old and a model value is an estimate (the freshness tiers in
//   lib/conditions-contract.ts).
// - A resort whose dates on file say it is not operating (opening day still
//   ahead, or the season closed) is left out: "pow day" reads as "go ski it".
//   The rule is deriveStatus() with no operator feed, the date rule behind
//   the resort page's status chip. A resort with nothing on file (UNKNOWN,
//   most of the catalogue) stays in.
//
// Pure: the page passes `now` in. lib/powder-ticker.test.ts pins every rule.
// ─────────────────────────────────────────────────────────────

import { deriveStatus } from "./conditions-contract";
import type { ResortOpening } from "./openings";
import { isModelEstimate } from "./snow-source";
import { resortLocalDay } from "./resort-timezone";
import { POWDER_DAY_IN } from "./season-stats";
import type { ResortWithData } from "./types";

export interface PowderTickerRow {
  slug: string;
  name: string;
  /** New snow in the last 24 h from the latest snow report, inches. */
  snow24h: number;
  /** True when that number is a weather-model estimate, not a station reading. */
  modelEstimate: boolean;
}

/** The slice of a resort the rows need; `ResortWithData` satisfies it. */
export type PowderTickerResort = Pick<ResortWithData, "id" | "slug" | "name" | "state" | "country" | "lat" | "lng" | "snow_report">;

/** Rows the ticker scrolls; the banner shows the first four of them. */
export const POWDER_TICKER_LIMIT = 8;

/**
 * True when the dates on file put the resort outside its season today:
 * a confirmed or projected opening still ahead (PRE_SEASON) or a closing date
 * that has passed (OFF_SEASON). Unknown is not "not operating".
 */
export function isKnownNotOperating(
  resort: Pick<PowderTickerResort, "state" | "country" | "lat" | "lng">,
  opening: ResortOpening | null,
  now: Date,
): boolean {
  const { status } = deriveStatus({
    opening,
    hemisphere: resort.lat < 0 ? "south" : "north",
    localDate: resortLocalDay(resort, now),
    operator: null,
    now,
  });
  return status === "PRE_SEASON" || status === "OFF_SEASON";
}

/** The powder rows, most new snow first (ties by name), at most `limit`. */
export function powderTickerRows(
  resorts: readonly PowderTickerResort[],
  openings: readonly ResortOpening[],
  now: Date,
  limit: number = POWDER_TICKER_LIMIT,
): PowderTickerRow[] {
  // resort_openings.resort_id is unique (migration 020): one row per resort.
  const openingByResort = new Map(openings.map((row) => [row.resort_id, row]));
  const rows: PowderTickerRow[] = [];
  for (const resort of resorts) {
    const snow = resort.snow_report;
    const snow24h = snow?.new_snow_24h;
    if (!snow || snow24h == null || !(snow24h >= POWDER_DAY_IN)) continue;
    if (isKnownNotOperating(resort, openingByResort.get(resort.id) ?? null, now)) continue;
    rows.push({ slug: resort.slug, name: resort.name, snow24h, modelEstimate: isModelEstimate(snow.source) });
  }
  return rows
    .sort((a, b) => b.snow24h - a.snow24h || a.name.localeCompare(b.name, "en"))
    .slice(0, limit);
}
