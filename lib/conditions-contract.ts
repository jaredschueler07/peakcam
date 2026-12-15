// ─────────────────────────────────────────────────────────────
// Conditions contract v2 (parity plan block P6).
//
// Every field an assistant reads about a resort's conditions is a `Field`:
// the value, where it came from, when it was observed, how much to trust it
// and a freshness tier with the age in hours. On top of the fields sit three
// derived facts: an operating `status` that never defaults to open, a
// `recommendableToday` verdict with its reasons, and a `depthDisagreement`
// block when the station and the operator disagree about the base.
//
// Pure: no clock (the caller passes `now`), no database, no Next.js. The
// serializer in lib/public-api/conditions.ts feeds it rows from the
// catalogue; lib/conditions-contract.test.ts pins every rule below.
//
// Sources. `snotel` is the resort's own NRCS station as written to the snow
// report; `station:<network>` is a reading from the P3 station layer
// (migration 026); `operator` is the resort's published report (lift status
// via Liftie, a confirmed opening date); `model` is a weather-model estimate
// (Open-Meteo); `profile` is a static catalogue fact (lift and run totals, a
// projected opening date); `derived` is computed by PeakCam from other
// fields; `none` means PeakCam has nothing for the field.
//
// Freshness tiers, by age against the source's own cadence:
//   live       ≤ 3 h old from a source that publishes at least hourly
//              (operator feed, NWS / ECCC / BC ASWS observations)
//   recent     ≤ 30 h old otherwise: a daily station reading inside its
//              cadence, an hourly source between 3 and 30 h, a static
//              profile fact (which carries no age)
//   estimated  a model value ≤ 30 h old, whatever its exact age
//   stale      older than 30 h, any source
//   unknown    no value, no source or no observation time
//
// Confidence is 0–1 and starts from the source (SNOTEL 0.9, other stations
// 0.8, operator 0.7, profile 0.6, derived 0.6, model 0.5, none 0); a stale
// value is halved and an unknown one is 0. Derived fields take the lowest
// confidence of their inputs.
// ─────────────────────────────────────────────────────────────

import type { ResortOpening } from "./openings";
import { formatOpeningDate, isDateUnverified, isOpenBy, openingStatus, seasonStartDay } from "./openings";
import { DEFAULT_OPERATOR_TIME_ZONE, localClock, summarizeOperatorDay, type OperatorDay, type OperatorReading } from "./operator-day";
import type { OperatorStatusRow } from "./types";

export const CONDITIONS_SCHEMA_VERSION = "1.0.0";

export const FIELD_SOURCES = [
  "snotel",
  "station:snotel",
  "station:ghcn",
  "station:nws",
  "station:bc_asws",
  "station:eccc",
  "operator",
  "model",
  "profile",
  "derived",
  "none",
] as const;
export type FieldSource = (typeof FIELD_SOURCES)[number];

export const FRESHNESS_TIERS = ["live", "recent", "estimated", "stale", "unknown"] as const;
export type FreshnessTier = (typeof FRESHNESS_TIERS)[number];

export const RESORT_STATUSES = ["OPEN", "CLOSED_TODAY", "PRE_SEASON", "OFF_SEASON", "UNKNOWN"] as const;
export type ResortStatus = (typeof RESORT_STATUSES)[number];

export interface Freshness {
  tier: FreshnessTier;
  /** Hours between the observation and `now`, one decimal; null without an observation time. */
  ageHours: number | null;
}

export interface Field<T> {
  value: T | null;
  source: FieldSource;
  /** ISO-8601 instant the value was observed or published; null for static facts and empty fields. */
  observedAt: string | null;
  /** 0–1. */
  confidence: number;
  freshness: Freshness;
}

// ── Thresholds ───────────────────────────────────────────────

export const FRESHNESS_LIVE_MAX_HOURS = 3;
export const FRESHNESS_RECENT_MAX_HOURS = 30;
/** Sources that publish at least hourly, so a reading under 3 h old is "live". */
export const HOURLY_SOURCES: ReadonlySet<FieldSource> = new Set<FieldSource>(["operator", "station:nws", "station:bc_asws", "station:eccc"]);

export const BASE_CONFIDENCE: Record<FieldSource, number> = {
  snotel: 0.9,
  "station:snotel": 0.9,
  "station:ghcn": 0.8,
  "station:nws": 0.8,
  "station:bc_asws": 0.8,
  "station:eccc": 0.8,
  operator: 0.7,
  model: 0.5,
  profile: 0.6,
  derived: 0.6,
  none: 0,
};

/** Station and operator base depths that differ by more than this share of the larger one are flagged. */
export const DEPTH_DISAGREEMENT_RATIO = 0.3;

// ── Field helpers ────────────────────────────────────────────

const round1 = (v: number): number => Math.round(v * 10) / 10;
const round2 = (v: number): number => Math.round(v * 100) / 100;

export function ageHoursOf(observedAt: string | null | undefined, now: Date): number | null {
  if (!observedAt) return null;
  const ms = Date.parse(observedAt);
  if (Number.isNaN(ms)) return null;
  return round1(Math.max(0, now.getTime() - ms) / 3_600_000);
}

export function freshnessFor(source: FieldSource, observedAt: string | null | undefined, now: Date, hasValue = true): Freshness {
  if (!hasValue || source === "none") return { tier: "unknown", ageHours: ageHoursOf(observedAt, now) };
  if (source === "operator" && observedAt && Date.parse(observedAt) > now.getTime()) return { tier: "unknown", ageHours: null };
  if (source === "profile") return { tier: "recent", ageHours: null };
  const ageHours = ageHoursOf(observedAt, now);
  if (ageHours == null) return { tier: "unknown", ageHours: null };
  if (ageHours > FRESHNESS_RECENT_MAX_HOURS) return { tier: "stale", ageHours };
  if (source === "model") return { tier: "estimated", ageHours };
  if (ageHours <= FRESHNESS_LIVE_MAX_HOURS && HOURLY_SOURCES.has(source)) return { tier: "live", ageHours };
  return { tier: "recent", ageHours };
}

export function confidenceFor(source: FieldSource, tier: FreshnessTier, base: number = BASE_CONFIDENCE[source]): number {
  if (tier === "unknown") return 0;
  if (tier === "stale") return round2(base / 2);
  return round2(base);
}

export interface FieldOptions {
  /** Override the base confidence (derived fields pass the minimum of their inputs). */
  confidence?: number;
}

/** A populated field, or an empty one when `value` is null. */
export function field<T>(value: T | null | undefined, source: FieldSource, observedAt: string | null | undefined, now: Date, options: FieldOptions = {}): Field<T> {
  const present = value != null && !(typeof value === "number" && !Number.isFinite(value));
  if (!present) return noneField<T>();
  const freshness = freshnessFor(source, observedAt ?? null, now, true);
  return {
    value: value as T,
    source,
    observedAt: observedAt ? toIso(observedAt) : null,
    confidence: confidenceFor(source, freshness.tier, options.confidence),
    freshness,
  };
}

export function noneField<T>(): Field<T> {
  return { value: null, source: "none", observedAt: null, confidence: 0, freshness: { tier: "unknown", ageHours: null } };
}

function toIso(value: string): string | null {
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

/** True when the field carries a value fresh enough to act on (live, recent or estimated). */
export function isCurrent<T>(f: Field<T>): boolean {
  return f.value != null && (f.freshness.tier === "live" || f.freshness.tier === "recent" || f.freshness.tier === "estimated");
}

// ── Operator report ──────────────────────────────────────────

/** The latest operator report for a resort (migration 032 `latest_operator_status`), already normalised. */
export interface OperatorReport {
  /** `liftie` today; other feeds later. */
  source: string;
  sourceId: string;
  /** The provider's own timestamp for the lift status. */
  observedAt: string;
  liftsOpen: number | null;
  liftsHold: number | null;
  liftsScheduled: number | null;
  liftsClosed: number | null;
  liftsTotal: number | null;
  trailsOpen: number | null;
  trailsTotal: number | null;
  baseDepthIn: number | null;
  surface: string | null;
  /** The operator's own published opening date, when the feed carries one. */
  openingDate: string | null;
  verified: boolean;
  /**
   * The feed's readings from the last 30 h, when the caller has them
   * (lib/supabase.ts attaches them to the latest row). The status rules read
   * the resort's whole local day from these; without them the report itself
   * is the only reading.
   */
  readings?: readonly OperatorReading[] | null;
}

const rowNumber = (v: number | string | null | undefined): number | null => {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/**
 * A `latest_operator_status` row → the contract's operator report. Lives here
 * (not in lib/public-api/conditions.ts, which re-exports it) so the resort
 * document's season object can read the same feed without an import cycle.
 */
export function operatorReportFromRow(row: OperatorStatusRow | null | undefined): OperatorReport | null {
  if (!row || !row.observed_at) return null;
  return {
    source: row.source,
    sourceId: row.source_id,
    observedAt: row.observed_at,
    liftsOpen: rowNumber(row.lifts_open),
    liftsHold: rowNumber(row.lifts_hold),
    liftsScheduled: rowNumber(row.lifts_scheduled),
    liftsClosed: rowNumber(row.lifts_closed),
    liftsTotal: rowNumber(row.lifts_total),
    trailsOpen: rowNumber(row.trails_open),
    trailsTotal: rowNumber(row.trails_total),
    baseDepthIn: rowNumber(row.base_depth_in),
    surface: row.surface ?? null,
    openingDate: row.opening_date ?? null,
    verified: Boolean(row.verified),
    readings: row.recent?.length
      ? row.recent.filter((r) => r.observed_at).map((r) => ({ observedAt: r.observed_at, liftsOpen: rowNumber(r.lifts_open), liftsScheduled: rowNumber(r.lifts_scheduled), liftsTotal: rowNumber(r.lifts_total) }))
      : null,
  };
}

// ── Status ───────────────────────────────────────────────────

export interface StatusInput {
  opening: ResortOpening | null;
  hemisphere: "north" | "south";
  /** YYYY-MM-DD, the resort's own calendar day (lib/resort-timezone.ts). */
  localDate: string;
  operator: OperatorReport | null;
  now: Date;
  /** The resort's IANA zone (lib/resort-timezone.ts), for the feed's local day and hours; Mountain time when absent. */
  timeZone?: string;
}

export interface StatusResult {
  status: ResortStatus;
  /** What the status rests on: `operator` (lift feed or confirmed date), `profile` (projection), `none`. */
  source: FieldSource;
  /**
   * `feed`: a fresh operator feed decided it (observedAt is the feed's time).
   * `date`: an opening or closing date against the resort's calendar day
   * decided it; that is a fact about today, not an observation, so
   * observedAt is null and the field reads `recent` with no age.
   * `none`: nothing usable.
   */
  basis: "feed" | "date" | "none";
  observedAt: string | null;
  reasons: string[];
  /** What the operator feed said over the resort's local day, when it decided the status (lib/operator-day.ts). */
  liftDay?: OperatorDay | null;
}

function count(n: number | null | undefined): number {
  return n == null || !Number.isFinite(n) ? 0 : n;
}

/**
 * The operating status, never defaulting to open:
 *
 * 1. A fresh operator feed decides first, read over the resort's local day
 *    (lib/operator-day.ts): any reading today with a lift open → OPEN for
 *    the rest of that day; else lifts scheduled in the newest reading (before
 *    the lift day ends) → OPEN, but only once the season has started — a
 *    confirmed opening date has passed, or the feed itself showed a
 *    sustained lift day earlier this season (`feed_open`, stored by
 *    scripts/operator-sync.ts through lib/feed-opening.ts) — a standing
 *    "scheduled" flag never opens a resort by itself;
 *    else a core-hours reading (10:00–15:00 local)
 *    with nothing open or scheduled while the season is on → CLOSED_TODAY.
 *    A 0/0 reading outside core hours, yesterday's readings and a feed with
 *    no lift data say nothing and fall through.
 * 2. Else the opening row: a confirmed date or a stored feed opening that
 *    has passed (and no closing date behind it) → OPEN; a confirmed or projected date still ahead →
 *    PRE_SEASON; a closing date that has passed → OFF_SEASON; a projection
 *    that has come and gone without confirmation → UNKNOWN.
 * 3. Nothing on file → UNKNOWN. The calendar alone never opens a resort.
 */
/**
 * Share of a resort's lifts above which an "open" reading taken before its
 * opening date is treated as a feed glitch rather than an early opening.
 * Early openings run a handful of lifts (Vail 5 of 34, Breckenridge 8 of 35
 * in their first weeks of 2026-27); a page that flips every lift to "open"
 * ahead of opening day is being staged or tested.
 */
export const PRE_SEASON_IMPLAUSIBLE_OPEN_SHARE = 0.8;

/**
 * True when the feed says most lifts ran today but the calendar still puts opening day ahead.
 * Exported for lib/hub-lifts.ts, so a hub row cannot show an Open chip the resort page refuses.
 */
export function implausiblePreSeasonOpen(day: OperatorDay, opening: ResortOpening | null, openingState: ReturnType<typeof openingStatus>, localDate: string): boolean {
  // "confirmed" is a confirmed date still ahead; after migration 038 it can also be a passed date
  // public skiing has not been verified on, which is not "ahead".
  const ahead =
    (openingState === "confirmed" && opening?.confirmed_open != null && opening.confirmed_open > localDate) ||
    (openingState === "projected" && opening?.projected_open != null && opening.projected_open > localDate);
  if (!ahead) return false;
  const total = day.liftsTotal ?? 0;
  return total > 0 && day.liftsOpen / total >= PRE_SEASON_IMPLAUSIBLE_OPEN_SHARE;
}

/** Migration 038: the row carries verified_open (null or a day), so only a verified public opening starts the season. */
function verifiedMode(opening: ResortOpening | null): boolean {
  return opening != null && opening.verified_open !== undefined;
}

/**
 * Migration 038: lifts running today read as a passholder, early-access or
 * staff day, not public skiing, because a confirmed public opening date is
 * still ahead and the season has not been verified. Exported for
 * lib/hub-lifts.ts, so a hub row cannot show an Open chip the resort page refuses.
 */
export function beforePublicOpening(opening: ResortOpening | null, openingState: ReturnType<typeof openingStatus>, localDate: string): boolean {
  return verifiedMode(opening) && openingState !== "open" && opening?.confirmed_open != null && opening.confirmed_open > localDate;
}

/** Why the season counts as started, in words, for a row whose openingStatus is "open". */
function seasonStartedReason(opening: ResortOpening, seasonWord: string): string {
  if (verifiedMode(opening) && opening.verified_open) return `public skiing was verified on ${opening.verified_open}, so the ${seasonWord} has started`;
  return opening.feed_open && (!opening.confirmed_open || opening.feed_open < opening.confirmed_open)
    ? `the operator lift feed showed lifts running on ${opening.feed_open}, so the ${seasonWord} has started`
    : opening.confirmed_open
    ? `confirmed opening date ${opening.confirmed_open} has passed`
    : `inside the ${seasonWord} per the published closing date ${opening.closing_date}`;
}

export function deriveStatus(input: StatusInput): StatusResult {
  const { opening, localDate, operator, now } = input;
  const reasons: string[] = [];
  const seasonWord = input.hemisphere === "south" ? "Southern-hemisphere season" : "season";

  const openingState = openingStatus(opening, localDate);
  const seasonOn = openingState === "open";

  if (operator) {
    const fresh = freshnessFor("operator", operator.observedAt, now);
    const age = fresh.ageHours == null ? "" : ` (${fresh.ageHours} h old)`;
    if (fresh.tier === "live" || fresh.tier === "recent") {
      const timeZone = input.timeZone ?? DEFAULT_OPERATOR_TIME_ZONE;
      const readings: readonly OperatorReading[] = operator.readings?.length
        ? operator.readings
        : [{ observedAt: operator.observedAt, liftsOpen: operator.liftsOpen, liftsScheduled: operator.liftsScheduled, liftsTotal: operator.liftsTotal }];
      let day = summarizeOperatorDay(readings, timeZone, now);
      if (day?.state === "operated" && implausiblePreSeasonOpen(day, opening, openingState, localDate)) {
        // Beaver Creek, 2026-11-23: two days before its Nov 25 opening, its
        // lift page flipped 24 then 25 of 25 lifts to "open" for an hour
        // (14:05–15:05 MT) and back to closed. No resort opens with most of
        // its lifts on day one, so a near-full count while the calendar says
        // the season is still ahead is a page glitch, not an opening.
        reasons.push(
          `operator feed showed ${day.liftsOpen} of ${day.liftsTotal} lifts open at ${localClock(new Date(day.observedAt), timeZone)} resort time while the opening date is still ahead; a near-full count before opening day is not believed, so the dates decide`,
        );
        day = null;
      }
      if (day?.state === "operated" && opening && beforePublicOpening(opening, openingState, localDate)) {
        // Mt. Bachelor, 2026-12-12: 4 of 16 lifts ran for passholders two days
        // before its public Dec 14 opening. Lifts running before a confirmed
        // public opening date are a passholder, early-access or staff day, not
        // public skiing; the resort shows as pre-season until it is verified.
        reasons.push(
          `operator feed showed ${day.liftsOpen} of ${day.liftsTotal ?? "?"} lifts running before the confirmed public opening date ${opening.confirmed_open}; read as a passholder, early-access or staff day, not public skiing`,
        );
        return { status: "PRE_SEASON", source: "operator", basis: "date", observedAt: null, reasons, liftDay: day };
      }
      if (day?.state === "operated") {
        reasons.push(
          day.carried
            ? `operator feed${age}: nothing yet on ${localDate} before first chair; lifts ran on ${day.localDate}, ${day.liftsOpen} of ${day.liftsTotal ?? "?"} open at ${localClock(new Date(day.observedAt), timeZone)} resort time that day`
            : day.current
            ? `operator feed${age}: ${day.liftsOpen} of ${day.liftsTotal ?? "?"} lifts open`
            : `operator feed: lifts ran today, ${day.liftsOpen} of ${day.liftsTotal ?? "?"} open at ${localClock(new Date(day.observedAt), timeZone)} resort time; the newest reading${age} shows none open`,
        );
        return { status: "OPEN", source: "operator", basis: "feed", observedAt: day.newestAt, reasons, liftDay: day };
      }
      if (day?.state === "scheduled" && seasonOn) {
        reasons.push(`operator feed${age}: ${day.liftsScheduled} ${day.liftsScheduled === 1 ? "lift" : "lifts"} set to run today, none confirmed turning yet`);
        return { status: "OPEN", source: "operator", basis: "feed", observedAt: day.newestAt, reasons, liftDay: day };
      }
      if (day?.state === "scheduled") {
        // A "scheduled" flag alone is not an opening: Sun Valley's page listed
        // all 17 lifts as scheduled every day before its 2026-11-26 opening,
        // and Bogus Basin lists two non-lift rows that way on closed days.
        reasons.push(`operator feed${age}: ${day.liftsScheduled} ${day.liftsScheduled === 1 ? "lift" : "lifts"} listed as scheduled and none open; until a confirmed opening date has passed or the feed has shown a sustained lift day this season, a scheduled flag does not open the resort, so the dates decide`);
      } else if (day?.state === "closed") {
        reasons.push(`operator feed: 0 of ${day.liftsTotal ?? "?"} lifts open and none scheduled at ${localClock(new Date(day.observedAt), timeZone)} resort time, and no reading today showed a lift open`);
        if (seasonOn) {
          reasons.push(
            verifiedMode(opening) && opening?.verified_open
              ? `inside the ${seasonWord}: public skiing was verified on ${opening.verified_open}`
              : opening?.feed_open && (!opening.confirmed_open || opening.feed_open < opening.confirmed_open)
              ? `inside the ${seasonWord}: the operator lift feed showed lifts running on ${opening.feed_open}`
              : `inside the ${seasonWord} per the confirmed opening date${opening?.confirmed_open ? ` ${opening.confirmed_open}` : ""}`,
          );
          return { status: "CLOSED_TODAY", source: "operator", basis: "feed", observedAt: day.newestAt, reasons, liftDay: day };
        }
        // Not known to be in season: the feed agrees with the calendar below.
      } else if (count(operator.liftsTotal) > 0) {
        reasons.push(`operator feed${age}: no reading today shows a lift open or scheduled; outside core hours that does not mean closed, so the dates decide`);
      } else {
        reasons.push(`operator feed${age} carries no lift counts`);
      }
    } else {
      reasons.push(`operator feed is ${fresh.tier}${age}; not used`);
    }
  }

  if (!opening) {
    reasons.push("no opening date on file");
    return { status: "UNKNOWN", source: "none", basis: "none", observedAt: null, reasons };
  }
  switch (openingState) {
    case "open": {
      const started = seasonStartedReason(opening, seasonWord);
      const closing = opening.closing_date && !started.startsWith("inside")
        ? started.includes("has started") ? `; closing ${opening.closing_date}` : `, closing ${opening.closing_date}`
        : "";
      reasons.push(`${started}${closing}`);
      return { status: "OPEN", source: "operator", basis: "date", observedAt: null, reasons };
    }
    case "confirmed":
      if (isDateUnverified(opening, localDate)) {
        // Whitewater (Dec 4) and Revelstoke (Dec 5) postponed after their
        // confirmed dates; a date reaching today is an announcement, not
        // public skiing, so the resort is unknown until a lift feed or a
        // day-of check verifies it.
        reasons.push(`confirmed opening date ${opening.confirmed_open} has passed, but public skiing has not been verified by a lift feed or a day-of check`);
        return { status: "UNKNOWN", source: "none", basis: "none", observedAt: null, reasons };
      }
      reasons.push(`confirmed opening date ${opening.confirmed_open} is ahead of ${localDate}`);
      return { status: "PRE_SEASON", source: "operator", basis: "date", observedAt: null, reasons };
    case "projected": {
      const date = opening.projected_open!;
      if (date >= localDate) {
        reasons.push(`projected opening date ${date} (third-party estimate) is ahead of ${localDate}`);
        return { status: "PRE_SEASON", source: "profile", basis: "date", observedAt: null, reasons };
      }
      reasons.push(`projected opening date ${date} has passed without confirmation from the resort`);
      return { status: "UNKNOWN", source: "none", basis: "none", observedAt: null, reasons };
    }
    case "closed":
      reasons.push(`closing date ${opening.closing_date} has passed`);
      return { status: "OFF_SEASON", source: "operator", basis: "date", observedAt: null, reasons };
    default:
      reasons.push("no sourced opening or closing date for this season");
      return { status: "UNKNOWN", source: "none", basis: "none", observedAt: null, reasons };
  }
}

// ── Season state (audit #10) ─────────────────────────────────

/**
 * What a season status rests on:
 *   operator_feed   today's lift feed alone: the dates on file do not say the season has started (none on file,
 *                   an opening still ahead, a projection that passed unconfirmed, or a closing date behind)
 *   verified_open   the day public skiing was verified (`resort_openings.verified_open`, migration 038)
 *   feed_open       a sustained lift day the feed showed earlier this season (`resort_openings.feed_open`)
 *   confirmed_date  the resort's confirmed opening date (passed: open; ahead: closed; after migration 038,
 *                   passed but not verified: unknown, with `openingUnverified`)
 *   closing_date    a published closing date (Southern rows in season: open; passed: closed)
 *   projected_date  only a projection is on file (ahead or passed), so the season is unknown
 *   none            nothing on file
 */
export const SEASON_BASES = ["operator_feed", "verified_open", "feed_open", "confirmed_date", "closing_date", "projected_date", "none"] as const;
export type SeasonBasis = (typeof SEASON_BASES)[number];

export interface SeasonState {
  /** deriveStatus's answer for the same inputs: is the resort running today. */
  operatingStatus: ResortStatus;
  /** Has the season started: the three-value answer the API has always served. */
  season: "open" | "closed" | "unknown";
  basis: SeasonBasis;
  /** The day the season started (the earlier of the confirmed date and the stored feed opening), when the dates say it has; null when only today's feed says open. */
  openedOn: string | null;
  /** Migration 038: the season was verified open by this day but its first day is not known; openedOn is then null. */
  openedBy: string | null;
  /** True when the only date on file is a projection that has passed without confirmation. */
  projectionPassed: boolean;
  /** Migration 038: true when a confirmed opening date has passed but public skiing has not been verified. */
  openingUnverified: boolean;
  result: StatusResult;
}

/**
 * The season answer, derived from deriveStatus so the two can never disagree
 * (the API's season object used to read the dates alone and said "unknown"
 * for a resort the lift feed showed open). OPEN and CLOSED_TODAY mean the
 * season is on; OFF_SEASON and a confirmed date still ahead mean closed; a
 * projection, ahead or passed, and nothing on file stay unknown. Without an
 * operator report this is exactly the old date-only mapping; a feed only ever
 * moves unknown or closed to open.
 */
export function deriveSeasonState(input: StatusInput): SeasonState {
  const result = deriveStatus(input);
  const { opening, localDate } = input;
  const dates = openingStatus(opening, localDate);
  const passed = result.status === "UNKNOWN" && dates === "projected" && opening?.projected_open != null && opening.projected_open < localDate;
  const base = { operatingStatus: result.status, openedOn: null, openedBy: null, projectionPassed: false, openingUnverified: false, result };
  switch (result.status) {
    case "OPEN":
    case "CLOSED_TODAY": {
      // The dates do not say the season is on: only today's feed does.
      if (dates !== "open" || !opening) return { ...base, season: "open", basis: "operator_feed" };
      const start = seasonStartDay(opening);
      const basis: SeasonBasis =
        verifiedMode(opening) && opening.verified_open
          ? "verified_open"
          : opening.feed_open && (!opening.confirmed_open || opening.feed_open < opening.confirmed_open) ? "feed_open" : opening.confirmed_open ? "confirmed_date" : "closing_date";
      const day = start && start <= localDate ? start : null;
      if (basis === "verified_open" && isOpenBy(opening)) return { ...base, season: "open", basis, openedBy: day };
      return { ...base, season: "open", basis, openedOn: day };
    }
    case "OFF_SEASON":
      return { ...base, season: "closed", basis: "closing_date" };
    case "PRE_SEASON":
      return result.source === "operator" ? { ...base, season: "closed", basis: "confirmed_date" } : { ...base, season: "unknown", basis: "projected_date" };
    default:
      if (opening && isDateUnverified(opening, localDate)) return { ...base, season: "unknown", basis: "confirmed_date", openingUnverified: true };
      return { ...base, season: "unknown", basis: dates === "projected" ? "projected_date" : "none", projectionPassed: passed };
  }
}

// ── Depth disagreement ───────────────────────────────────────

export interface DepthDisagreement {
  measuredIn: number;
  operatorIn: number;
  /** |measured − operator| as a percent of the larger value. */
  differencePct: number;
  preferred: "measured";
  note: string;
}

export function depthDisagreement(measuredIn: number | null | undefined, operatorIn: number | null | undefined): DepthDisagreement | null {
  if (measuredIn == null || operatorIn == null || !Number.isFinite(measuredIn) || !Number.isFinite(operatorIn)) return null;
  const larger = Math.max(Math.abs(measuredIn), Math.abs(operatorIn));
  if (larger === 0) return null;
  const ratio = Math.abs(measuredIn - operatorIn) / larger;
  if (ratio <= DEPTH_DISAGREEMENT_RATIO) return null;
  const differencePct = Math.round(ratio * 100);
  return {
    measuredIn,
    operatorIn,
    differencePct,
    preferred: "measured",
    note: `The station measures ${measuredIn} in and the operator reports ${operatorIn} in, ${differencePct} % apart; they may reflect different locations on the mountain (a fixed station vs. the operator's reported base). Quote both with their source and location.`,
  };
}

// ── Contract ─────────────────────────────────────────────────

export const CONDITION_FIELD_NAMES = [
  "status",
  "seasonOpening",
  "seasonClosing",
  "baseDepthIn",
  "operatorBaseDepthIn",
  "newSnow24hIn",
  "newSnow48hIn",
  "sweIn",
  "liftsOpen",
  "liftsTotal",
  "runsOpen",
  "runsTotal",
  "surface",
  "snowQuality",
  "tempF",
  "windMph",
  "forecastNext48hCm",
  "percentOfNormal",
] as const;
export type ConditionFieldName = (typeof CONDITION_FIELD_NAMES)[number];

export type SnowQuality = "powder" | "packed" | "spring" | "ice";

export interface ConditionsContract {
  status: Field<ResortStatus>;
  recommendableToday: boolean;
  /** Why the status and the verdict came out as they did, in order. */
  reasons: string[];
  /**
   * The operator feed over the resort's local day, when it decided the
   * status: `operated` (lifts ran today; the count is the day's latest open
   * reading), `scheduled` (none open yet, some scheduled) or `closed`.
   * Null when the dates, not the feed, decided.
   */
  liftDay: OperatorDay | null;
  depthDisagreement: DepthDisagreement | null;
  seasonOpening: Field<string>;
  seasonClosing: Field<string>;
  baseDepthIn: Field<number>;
  operatorBaseDepthIn: Field<number>;
  newSnow24hIn: Field<number>;
  newSnow48hIn: Field<number>;
  sweIn: Field<number>;
  liftsOpen: Field<number>;
  liftsTotal: Field<number>;
  runsOpen: Field<number>;
  runsTotal: Field<number>;
  surface: Field<string>;
  snowQuality: Field<SnowQuality>;
  tempF: Field<number>;
  windMph: Field<number>;
  forecastNext48hCm: Field<number>;
  percentOfNormal: Field<number>;
}

/** The snow report row as the contract needs it (a `snow_reports` row fits). */
export interface ReportInput {
  source: "snotel" | "open_meteo" | "pipeline" | "manual" | "resort" | string;
  updated_at: string;
  base_depth: number | null;
  new_snow_24h: number | null;
  new_snow_48h: number | null;
  swe_in: number | null;
  /** Already the publishable value, null when withheld (lib/resort-copy.ts pctOfNormalStatus, applied by serializeSnow). */
  pct_of_normal: number | null;
  auto_cond_rating?: string | null;
  /** Condition tags from the engine (`Powder Day`, `Spring Skiing`, `Icy`, …). */
  tags: string[];
}

/** One station-layer reading, the slice the contract reads (MeasuredNow from lib/public-api/schema.ts fits). */
export interface MeasuredInput {
  role: "summit" | "mid" | "base" | "approach";
  source: "snotel" | "ghcn" | "nws" | "bc_asws" | "eccc";
  observedAt: string;
  snowDepthIn: number | null;
  tempF: number | null;
  windMph: number | null;
}

export interface ConditionsInput {
  now: Date;
  /** YYYY-MM-DD in the resort's zone. */
  localDate: string;
  hemisphere: "north" | "south";
  report: ReportInput | null;
  /** True when the resort has an NRCS station (its report is a measurement). */
  hasStation: boolean;
  opening: ResortOpening | null;
  operator: OperatorReport | null;
  /** Exact-point operator depth (`minIn === maxIn`) from fresh `snow.officialDepth`, with its own timestamp. */
  operatorBaseDepth?: { value: number; observedAt: string } | null;
  /** The resort's IANA zone; Mountain time when absent. */
  timeZone?: string;
  profile: { liftsTotal: number | null; runsTotal: number | null };
  measured: readonly MeasuredInput[];
  /** The P4 blend summary's next-48-hour total, cm, and the newest run's issue instant. */
  forecast: { next48hCm: number; issuedAt: string } | null;
}

/** Map a `snow_reports.source` onto a contract source. */
export function reportFieldSource(source: string | null | undefined, hasStation: boolean): FieldSource {
  switch (source) {
    case "snotel":
      return hasStation ? "snotel" : "derived";
    case "open_meteo":
      return "model";
    case "pipeline":
      return "derived";
    case "manual":
    case "resort":
      return "operator";
    default:
      return "none";
  }
}

export function snowQualityFromTags(tags: readonly string[]): SnowQuality | null {
  const lower = tags.map((t) => t.toLowerCase());
  if (lower.some((t) => t.includes("powder"))) return "powder";
  if (lower.some((t) => t.includes("spring"))) return "spring";
  if (lower.some((t) => t.includes("icy") || t.includes("ice"))) return "ice";
  if (lower.some((t) => t.includes("packed") || t.includes("groomed"))) return "packed";
  return null;
}

const ROLE_ORDER: MeasuredInput["role"][] = ["summit", "mid", "base", "approach"];

/**
 * A temperature or wind reading older than this is not "now": it is left out
 * rather than shown as the current value. SNOTEL publishes temperature as a
 * daily value stamped 23:59:59 UTC, so by mid-morning Mountain time it is
 * about 15 hours old and must not stand in for the current reading.
 */
/**
 * Label for the baseDepthIn field. Only a station reading is "measured"; a
 * weather-model value is an estimate and must say so (Killington, 2026-11-24,
 * showed a model 0 in as "Base depth (measured)").
 */
export function baseDepthLabel(source: FieldSource): string {
  if (source === "model") return "Base depth (model estimate)";
  if (source === "snotel" || source.startsWith("station:")) return "Base depth (measured)";
  return "Base depth";
}

export const STATION_NOW_MAX_HOURS = 6;

/**
 * The current reading for `key`, as a field sourced to its network.
 *
 * Freshness decides before elevation: among readings inside the live window
 * (FRESHNESS_LIVE_MAX_HOURS) the highest station wins; with none that fresh,
 * the newest reading inside STATION_NOW_MAX_HOURS; older readings never.
 * Sorting by role alone (the earlier rule) let a summit SNOTEL daily value
 * 15 h old, or a GHCN reading nine days old (Lake Louise, 2026-11-24), beat a
 * base station read an hour ago.
 */
function stationField(measured: readonly MeasuredInput[], key: "tempF" | "windMph", now: Date): Field<number> {
  const rows = [...measured]
    .filter((m) => m[key] != null)
    .map((m) => ({ m, age: ageHoursOf(m.observedAt, now) }))
    .filter((r): r is { m: MeasuredInput; age: number } => r.age != null && r.age <= STATION_NOW_MAX_HOURS);
  const live = rows.filter((r) => r.age <= FRESHNESS_LIVE_MAX_HOURS).sort((a, b) => ROLE_ORDER.indexOf(a.m.role) - ROLE_ORDER.indexOf(b.m.role) || a.age - b.age);
  const pick = live[0]?.m ?? [...rows].sort((a, b) => a.age - b.age || ROLE_ORDER.indexOf(a.m.role) - ROLE_ORDER.indexOf(b.m.role))[0]?.m;
  if (!pick) return noneField<number>();
  return field(pick[key], `station:${pick.source}` as FieldSource, pick.observedAt, now);
}

export interface RecommendInput {
  status: Field<ResortStatus>;
  baseDepthIn: Field<number>;
  operatorBaseDepthIn: Field<number>;
  newSnow24hIn: Field<number>;
  rating: string | null;
}

/**
 * The reason a poor conditions rating withholds the verdict. Served text, so
 * the words do not change; named because the markdown and the tool text look
 * for it when they explain a verdict that disagrees with a Good Snow Score
 * (lib/public-api/headline-text.ts).
 */
export const RATING_POOR_REASON = "PeakCam conditions rating is poor";

/**
 * True only when the resort is OPEN on a usable source and PeakCam has a
 * current base depth to stand on; a poor rating withholds the recommendation.
 * Every input to the verdict is spelled out in `reasons`.
 */
export function recommendToday(input: RecommendInput): { value: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const { status } = input;
  if (status.value !== "OPEN") {
    reasons.push(`status is ${status.value ?? "UNKNOWN"}`);
    return { value: false, reasons };
  }
  const base =
    isCurrent(input.baseDepthIn) && (input.baseDepthIn.value ?? 0) > 0
      ? input.baseDepthIn
      : isCurrent(input.operatorBaseDepthIn) && (input.operatorBaseDepthIn.value ?? 0) > 0
        ? input.operatorBaseDepthIn
        : null;
  if (!base) {
    const primaryEmpty = input.baseDepthIn.value == null || input.baseDepthIn.value <= 0;
    const operatorEmpty = input.operatorBaseDepthIn.value == null || input.operatorBaseDepthIn.value <= 0;
    const staleField = input.baseDepthIn.value != null && input.baseDepthIn.value > 0
      ? input.baseDepthIn
      : input.operatorBaseDepthIn.value != null && input.operatorBaseDepthIn.value > 0
        ? input.operatorBaseDepthIn
        : null;
    reasons.push(
      primaryEmpty && operatorEmpty
        ? "no base depth on file"
        : `base depth is ${staleField!.freshness.tier}`,
    );
    return { value: false, reasons };
  }
  // The snow report's time is when PeakCam last read the source, so its base is "checked N h ago"; an operator base carries the feed's own age.
  const baseAge = base.freshness.ageHours == null ? "" : base === input.baseDepthIn ? `, checked ${base.freshness.ageHours} h ago` : `, ${base.freshness.ageHours} h old`;
  reasons.push(`base ${base.value} in (${base.source}, ${base.freshness.tier}${baseAge})`);
  if (isCurrent(input.newSnow24hIn)) reasons.push(`${input.newSnow24hIn.value} in of new snow in 24 h (${input.newSnow24hIn.source})`);
  if (input.rating === "poor") {
    // Names the system: the conditions rating, not the Snow Score's rating, which can read good on the same day.
    reasons.push(RATING_POOR_REASON);
    return { value: false, reasons };
  }
  return { value: true, reasons };
}

export function buildConditions(input: ConditionsInput): ConditionsContract {
  const { now, report, opening, operator, hasStation } = input;
  const reportSource = reportFieldSource(report?.source, hasStation);
  // The sync's write time, i.e. when PeakCam last read the source: not the station's reading time. The tier,
  // confidence and verdict of the report fields therefore measure "time since last checked". The reading's own
  // day is served beside the contract as meta.snowReport.observedAt (lib/public-api/conditions.ts).
  const reportAt = report?.updated_at ?? null;
  const rf = <T>(value: T | null | undefined): Field<T> => field<T>(value, reportSource, reportAt, now);

  const operatorAt = operator?.observedAt ?? null;
  const of = <T>(value: T | null | undefined): Field<T> => field<T>(value, "operator", operatorAt, now);

  const statusResult = deriveStatus({ opening, hemisphere: input.hemisphere, localDate: input.localDate, operator, now, timeZone: input.timeZone });
  const status: Field<ResortStatus> =
    statusResult.basis === "feed"
      ? field<ResortStatus>(statusResult.status, statusResult.source, statusResult.observedAt, now)
      : statusResult.basis === "date"
        ? // A date against today's calendar is a current fact with no observation time, like a profile value.
          { value: statusResult.status, source: statusResult.source, observedAt: null, confidence: round2(BASE_CONFIDENCE[statusResult.source]), freshness: { tier: "recent", ageHours: null } }
        : { ...noneField<ResortStatus>(), value: "UNKNOWN", source: "none" };

  const openingAt = opening?.updated_at ?? null;
  const seasonOpening: Field<string> = opening?.confirmed_open
    ? field(opening.confirmed_open, "operator", openingAt, now)
    : opening?.projected_open
      ? field(opening.projected_open, "profile", openingAt, now)
      : noneField<string>();
  const seasonClosing: Field<string> = opening?.closing_date ? field(opening.closing_date, "operator", openingAt, now) : noneField<string>();

  // A weather model's snow depth is the natural snowpack of a grid cell whose
  // mean elevation is often far below the runs, so it commonly reads 0 while
  // the resort has snow on the mountain (Lake Louise 22–27 cm, Killington and
  // Whistler running lifts, 2026-11-24). Suppress modeled zeros across every
  // operating status; legitimate station zeros remain intact.
  const modelZero = reportSource === "model" && report?.base_depth != null && report.base_depth <= 0;
  const baseDepthIn = modelZero ? noneField<number>() : rf<number>(report?.base_depth);
  const operatorBaseDepthIn =
    operator?.baseDepthIn != null && Number.isFinite(operator.baseDepthIn)
      ? of<number>(operator.baseDepthIn)
      : input.operatorBaseDepth
        ? field<number>(input.operatorBaseDepth.value, "operator", input.operatorBaseDepth.observedAt, now)
        : noneField<number>();
  const newSnow24hIn = rf<number>(report?.new_snow_24h);
  const newSnow48hIn = rf<number>(report?.new_snow_48h);
  const sweIn = rf<number>(report?.swe_in);
  const percentOfNormal = report ? field<number>(report.pct_of_normal, hasStation ? "derived" : "none", reportAt, now, { confidence: Math.min(BASE_CONFIDENCE.derived, BASE_CONFIDENCE[reportSource]) }) : noneField<number>();

  const liftsOpen = of<number>(operator?.liftsOpen);
  const liftsTotal: Field<number> = operator?.liftsTotal != null ? of<number>(operator.liftsTotal) : field<number>(input.profile.liftsTotal, "profile", null, now);
  const runsOpen = of<number>(operator?.trailsOpen);
  const runsTotal: Field<number> = operator?.trailsTotal != null ? of<number>(operator.trailsTotal) : field<number>(input.profile.runsTotal, "profile", null, now);
  const surface = of<string>(operator?.surface);

  const quality = report ? snowQualityFromTags(report.tags) : null;
  const snowQuality = quality ? field<SnowQuality>(quality, "derived", reportAt, now, { confidence: Math.min(BASE_CONFIDENCE.derived, BASE_CONFIDENCE[reportSource]) }) : noneField<SnowQuality>();

  const tempF = stationField(input.measured, "tempF", now);
  const windMph = stationField(input.measured, "windMph", now);
  const forecastNext48hCm = input.forecast ? field<number>(input.forecast.next48hCm, "model", input.forecast.issuedAt, now) : noneField<number>();

  const disagreement = depthDisagreement(baseDepthIn.source === "snotel" ? baseDepthIn.value : null, operatorBaseDepthIn.value);
  const verdict = recommendToday({ status, baseDepthIn, operatorBaseDepthIn, newSnow24hIn, rating: report?.auto_cond_rating ?? null });
  const reasons = [...statusResult.reasons, ...verdict.reasons];
  if (modelZero) reasons.push("the weather model shows 0 in of snow; that is the model grid cell's snowpack, not the resort's base, so no base depth is shown");
  if (disagreement) reasons.push(`station and operator base depths disagree by ${disagreement.differencePct} %; they may reflect different locations on the mountain`);

  return {
    status,
    recommendableToday: verdict.value,
    reasons,
    liftDay: statusResult.liftDay ?? null,
    depthDisagreement: disagreement,
    seasonOpening,
    seasonClosing,
    baseDepthIn,
    operatorBaseDepthIn,
    newSnow24hIn,
    newSnow48hIn,
    sweIn,
    liftsOpen,
    liftsTotal,
    runsOpen,
    runsTotal,
    surface,
    snowQuality,
    tempF,
    windMph,
    forecastNext48hCm,
    percentOfNormal,
  };
}

/** `{ fieldName: tier }` for the envelope's `meta.freshness`. */
export function freshnessMap(contract: ConditionsContract): Record<ConditionFieldName, FreshnessTier> {
  const out = {} as Record<ConditionFieldName, FreshnessTier>;
  for (const name of CONDITION_FIELD_NAMES) out[name] = (contract[name] as Field<unknown>).freshness.tier;
  return out;
}

/** The newest observation instant across the populated fields, or null. */
export function newestObservation(contract: ConditionsContract): string | null {
  let best: string | null = null;
  for (const name of CONDITION_FIELD_NAMES) {
    const at = (contract[name] as Field<unknown>).observedAt;
    if (at && (!best || at > best)) best = at;
  }
  return best;
}

/** Human wording for a status value. */
export const STATUS_LABELS: Record<ResortStatus, string> = {
  OPEN: "Open",
  CLOSED_TODAY: "Closed today",
  PRE_SEASON: "Pre-season",
  OFF_SEASON: "Off season",
  UNKNOWN: "Status unknown",
};

/**
 * What the status chip prints. `data.status` stays OPEN while the operator's
 * feed only lists lifts as planned for today (liftDay.state "scheduled": no
 * reading has shown one turning, lib/operator-day.ts); the chip then reads
 * "Opens today" in the outlined style the hub tables use, so the resort page
 * and its hub row say the same thing. An UNKNOWN status whose only date is a
 * projection that has passed (`passedProjection`, from projectionPassed below)
 * reads "Opening unconfirmed" rather than a bare "Status unknown": the label
 * changes, the status and its score points do not. Every other case is the
 * plain label.
 */
export function statusChipDisplay(
  status: ResortStatus,
  liftDayState?: string | null,
  passedProjection?: boolean,
): { label: string; variant: "status" | "opens-today" } {
  if (status === "OPEN" && liftDayState === "scheduled") return { label: "Opens today", variant: "opens-today" };
  if (status === "UNKNOWN" && passedProjection) return { label: "Opening unconfirmed", variant: "status" };
  return { label: STATUS_LABELS[status], variant: "status" };
}

/** The slice of the contract the two helpers below read. */
type ProjectionInput = { status: { value: string | null }; seasonOpening: { value: string | null; source: string } };

/**
 * True when the only opening date on file is a projection that has passed
 * without confirmation: the status is UNKNOWN, the date is the catalogue's
 * projection (`profile`) and it is behind the resort's own calendar day.
 * A projection never opens a resort by itself (deriveStatus), so this says
 * what is known instead.
 */
export function projectionPassed(contract: ProjectionInput, localDate: string): boolean {
  return (
    (contract.status.value === "UNKNOWN" && contract.seasonOpening.source === "profile" && contract.seasonOpening.value != null && contract.seasonOpening.value < localDate) ||
    confirmedDateUnverified(contract, localDate)
  );
}

/**
 * Migration 038: a resort-confirmed opening date has arrived (or passed) but
 * public skiing has not been verified, so the status is UNKNOWN with an
 * operator-sourced date on or behind today. Before 038 a passed confirmed date
 * always read OPEN, so this is never true there. The chip reads "Opening
 * unconfirmed" as for a passed projection.
 */
export function confirmedDateUnverified(contract: ProjectionInput, localDate: string): boolean {
  return contract.status.value === "UNKNOWN" && contract.seasonOpening.source === "operator" && contract.seasonOpening.value != null && contract.seasonOpening.value <= localDate;
}

/** The line shown beside the chip in that case, "Projected Nov 26 · not confirmed" or "Announced Dec 4 · not verified"; null otherwise. */
export function projectionPassedNote(contract: ProjectionInput, localDate: string): string | null {
  if (confirmedDateUnverified(contract, localDate)) return `Announced ${formatOpeningDate(contract.seasonOpening.value)} · not verified`;
  return projectionPassed(contract, localDate) ? `Projected ${formatOpeningDate(contract.seasonOpening.value)} · not confirmed` : null;
}
