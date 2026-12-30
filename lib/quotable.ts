// ─────────────────────────────────────────────────────────────
// Quotable freshness sentences.
//
// One dated, source-labelled sentence per surface, written so an answer
// engine can lift it verbatim: "As of 6:00 a.m. MT Oct 18, the most new snow
// in the last 24 h is 8 in. at Lagunillas (model estimate) …". Every function
// here is pure — the page passes `now` in and the output is a function of its
// inputs only, so the ISR'd HTML is identical on every machine and the whole
// module is unit-tested in lib/quotable.test.ts without a database.
//
// Rules:
// - The timestamp is the newest `updated_at` across the reports the sentence
//   actually used — never the render time. A sentence rendered from stale
//   data must say so by carrying the stale time. `updated_at` is when
//   PeakCam's sync last read the source, so no sentence credits that time
//   to the sensor: a station reading is named by its own day when the
//   report carries one (lib/provenance.ts), and its age is "checked N h ago".
// - Mountain time with the zone named, because that is where most of the
//   catalogue's stations are and because an unlabelled time is unquotable.
// - Every number is labelled with where it came from: "SNOTEL" for a
//   telemetry station, "model estimate" for Open-Meteo rows only, "PeakCam
//   blend" for pipeline rows; an unrecognised source is "source unknown",
//   never dressed up as a model.
// - Missing fields drop out of the sentence; they are never papered over.
// ─────────────────────────────────────────────────────────────

import type { ResortWithData, SnowReport } from "./types";
import { formatOpeningDate, toPacificDay, upcomingOpeningDay, type ResortOpening } from "./openings";
import { officialReportDate, visibleBaseDepth, type OfficialDepth } from "./depth/public";
import { staleSnowObservation } from "./depth-display";
import { publishablePctOfNormal } from "./resort-copy";
import { sourceLabel } from "./snow-source";
import { reportObservedDate } from "./provenance";
import { resortLocalDay } from "./resort-timezone";

/** The zone every sentence is dated in. */
export const QUOTABLE_TIME_ZONE = "America/Denver";
/** Fixed zone label; "MT" rather than MDT/MST so copy reads the same year-round. */
export const QUOTABLE_ZONE_LABEL = "MT";

export interface QuotableSegment {
  text: string;
  /** Set on resort names and the opening-dates reference so the UI can link them. */
  href?: string;
}

export interface Quotable {
  /** ISO timestamp of the newest report the sentence used; null when it used none. */
  asOf: string | null;
  /** The full sentence as plain text (what curl and crawlers see). */
  text: string;
  /** The first link in the sentence, when there is one. */
  href?: string;
  /** The sentence split for rendering, with links on the segments that carry them. */
  segments: QuotableSegment[];
}

export interface StationInfo {
  /** NRCS station name, e.g. "Hoosier Pass". */
  name: string;
  /** Station elevation in feet. */
  elevationFt?: number | null;
}

/** The slice of a resort the home sentence needs — `ResortWithData` satisfies it. */
export type QuotableResort = Pick<ResortWithData, "id" | "name" | "slug" | "snotel_station_id" | "snow_report"> &
  // Optional: with its location a resort's "today" is its own calendar day (resortSentence).
  Partial<Pick<ResortWithData, "state" | "country" | "lat" | "lng">>;

// ── Formatting ───────────────────────────────────────────────

const MT_TIME = new Intl.DateTimeFormat("en-US", {
  timeZone: QUOTABLE_TIME_ZONE,
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
  month: "short",
  day: "numeric",
});

/**
 * "6:00 a.m. MT Oct 18" for an ISO instant, in Mountain time regardless of the
 * machine's zone. Returns "" for an unparseable input rather than "Invalid Date".
 */
export function formatMountainTime(iso: string | Date): string {
  const d = iso instanceof Date ? iso : new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const parts = MT_TIME.formatToParts(d);
  const part = (type: Intl.DateTimeFormatPart["type"]) => parts.find((p) => p.type === type)?.value ?? "";
  const period = part("dayPeriod").toLowerCase().startsWith("p") ? "p.m." : "a.m.";
  return `${part("hour")}:${part("minute")} ${period} ${QUOTABLE_ZONE_LABEL} ${part("month")} ${part("day")}`;
}

/** Keep a date-only report on the resort's calendar day in every time zone. */
export function formatOfficialReportTime(depth: OfficialDepth): string {
  const date = officialReportDate(depth);
  return date.length === 10 ? formatOpeningDate(date) : formatMountainTime(date);
}

/** Inches as the site writes them in data copy: "8 in.", "0.5 in.". */
export function inches(value: number): string {
  const n = Number(value);
  const rounded = Math.round(n * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)} in.`;
}

// The source words live in lib/snow-source.ts (dependency-free, so client
// components can import them); re-exported here for the sentence builders'
// callers.
export { MODEL_ESTIMATE_TITLE, isModelEstimate, sourceLabel } from "./snow-source";

/** The newest `updated_at` across a set of reports, or null when none has one. */
export function latestUpdatedAt(reports: ReadonlyArray<Pick<SnowReport, "updated_at"> | null | undefined>): string | null {
  let best: { iso: string; ms: number } | null = null;
  for (const report of reports) {
    if (!report?.updated_at) continue;
    const ms = Date.parse(report.updated_at);
    if (Number.isNaN(ms)) continue;
    if (!best || ms > best.ms) best = { iso: report.updated_at, ms };
  }
  return best ? new Date(best.ms).toISOString() : null;
}

/**
 * Ends a sentence with exactly one period. Half the clauses end in the
 * abbreviation "in.", and "base 76 in.." is how a quotable line stops being
 * quoted. Applied to the joined segments, so a trailing "." segment is dropped
 * when the text before it already closes the sentence.
 */
function endSentence(segments: QuotableSegment[]): QuotableSegment[] {
  const out = segments.filter((s) => s.text.length > 0);
  if (out.length === 0) return out;
  const last = out[out.length - 1];
  if (last.text === "." && out.length > 1 && out[out.length - 2].text.endsWith(".")) return out.slice(0, -1);
  if (!last.text.endsWith(".")) return [...out.slice(0, -1), { ...last, text: `${last.text}.` }];
  return out;
}

function finish(asOf: string | null, rawSegments: QuotableSegment[]): Quotable {
  const segments = endSentence(rawSegments);
  const text = segments.map((s) => s.text).join("");
  const href = segments.find((s) => s.href)?.href;
  return href ? { asOf, text, href, segments } : { asOf, text, segments };
}

function asNumber(value: number | string | null | undefined): number | null {
  if (value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function newSnow24h(resort: QuotableResort): number {
  return asNumber(resort.snow_report?.new_snow_24h) ?? 0;
}

// ── Openings ─────────────────────────────────────────────────

export interface UpcomingOpening {
  name: string;
  slug: string;
  /** YYYY-MM-DD, confirmed when the resort has announced, else projected. */
  date: string;
  confirmed: boolean;
}

/**
 * The next `limit` openings on or after `now`'s calendar day (US Pacific, the
 * same day /opening-dates uses), soonest first. A row whose resort is not in
 * `resorts` (inactive, or a stale id) is skipped rather than named blindly.
 */
export function upcomingOpenings(
  openings: readonly ResortOpening[],
  resorts: ReadonlyArray<Pick<ResortWithData, "id" | "name" | "slug">>,
  now: Date,
  limit = 3,
): UpcomingOpening[] {
  const today = toPacificDay(now);
  const byId = new Map(resorts.map((r) => [r.id, r]));
  const rows: UpcomingOpening[] = [];
  for (const row of openings) {
    const resort = byId.get(row.resort_id);
    if (!resort) continue;
    // Not a resort its lift feed has already opened ahead of the date on file (lib/openings.ts upcomingOpeningDay).
    const date = upcomingOpeningDay(row, today);
    if (!date) continue;
    rows.push({ name: resort.name, slug: resort.slug, date, confirmed: row.confirmed_open != null });
  }
  rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.name.localeCompare(b.name, "en")));
  return rows.slice(0, limit);
}

// ── Home ─────────────────────────────────────────────────────

/**
 * Picks the resorts the in-season sentence names: the SNOTEL leader first
 * (a measured number outranks a modelled one however large), then the model
 * leader; when only one source has snow, the top two from that source. Ties
 * break alphabetically so the sentence is stable between syncs.
 */
export function snowLeaders(resorts: readonly QuotableResort[], limit = 2): QuotableResort[] {
  const withSnow = resorts
    .filter((r) => newSnow24h(r) > 0)
    .sort((a, b) => newSnow24h(b) - newSnow24h(a) || a.name.localeCompare(b.name, "en"));
  const measured = withSnow.filter((r) => r.snow_report?.source === "snotel");
  const modelled = withSnow.filter((r) => r.snow_report?.source !== "snotel");
  if (measured.length && modelled.length) return [measured[0], modelled[0]].slice(0, limit);
  return (measured.length ? measured : modelled).slice(0, limit);
}

/**
 * The homepage sentence. In season (any resort reporting new snow in the last
 * 24 h): the leaders with their sources. Off season: the honest count and the
 * next three openings, linking /opening-dates.
 */
export function homeSentence(
  resorts: readonly QuotableResort[],
  openings: readonly ResortOpening[],
  now: Date,
): Quotable {
  const asOf = latestUpdatedAt(resorts.map((r) => r.snow_report));
  const stamp = asOf ? `As of ${formatMountainTime(asOf)}, ` : "";
  const leaders = snowLeaders(resorts);

  if (leaders.length) {
    const segments: QuotableSegment[] = [{ text: `${stamp}the most new snow in the last 24 h is ` }];
    leaders.forEach((r, i) => {
      const snow = r.snow_report!;
      if (i > 0) segments.push({ text: " and " });
      segments.push({ text: `${inches(newSnow24h(r))} at ` });
      segments.push({ text: r.name, href: `/resorts/${r.slug}` });
      segments.push({ text: ` (${sourceLabel(snow.source)})` });
    });
    segments.push({ text: "." });
    return finish(asOf, segments);
  }

  const reporting = resorts.filter((r) => r.snow_report).length;
  const segments: QuotableSegment[] = [
    { text: `${stamp}0 of ${reporting} resorts report new snow in the last 24 h.` },
  ];
  const next = upcomingOpenings(openings, resorts, now);
  if (next.length) {
    segments.push({ text: " " });
    segments.push({ text: "First openings", href: "/opening-dates" });
    segments.push({
      text: `: ${next.map((o) => `${o.name} (${formatOpeningDate(o.date)})`).join(", ")}.`,
    });
  }
  return finish(asOf, segments);
}

// ── Resort ───────────────────────────────────────────────────

export interface ResortSentenceExtras {
  /** NRCS station name and elevation, when known; omitted from the sentence otherwise. */
  station?: StationInfo | null;
  /** This resort's opening row, used only when there is no report yet. */
  opening?: ResortOpening | null;
}

/** "1 in. of new snow in 24 h, 3 in. in 48 h, snow depth 12 in., snowpack 85% of normal" — null fields dropped. */
function readingClauses(snow: SnowReport, hasStation: boolean): string[] {
  const clauses: string[] = [];
  const n24 = asNumber(snow.new_snow_24h);
  const n48 = asNumber(snow.new_snow_48h);
  const base = visibleBaseDepth(snow);
  if (n24 != null) clauses.push(`${inches(n24)} of new snow in 24 h`);
  if (n48 != null) clauses.push(n24 != null ? `${inches(n48)} in 48 h` : `${inches(n48)} of new snow in 48 h`);
  if (base != null) {
    const isNonResortDepth = snow.source === "snotel" || snow.source === "open_meteo" || snow.source === "pipeline";
    clauses.push(isNonResortDepth ? `snow depth ${inches(base)}` : `base ${inches(base)}`);
  }
  const pct = publishablePctOfNormal(snow, hasStation);
  if (pct != null) clauses.push(`snowpack ${pct}% of normal`);
  return clauses;
}

/**
 * The first sentence under a resort page's H1. Branches on the report's
 * source so a station reading is never dressed up as a model estimate or the
 * other way round; a resort with no report yet says so and names its opening
 * date when one is known.
 */
export function resortSentence(
  resort: QuotableResort,
  now: Date,
  extras: ResortSentenceExtras = {},
): Quotable {
  const snow = resort.snow_report;
  if (!snow) {
    const segments: QuotableSegment[] = [{ text: `No snow report yet this season for ${resort.name}` }];
    const opening = extras.opening ?? null;
    // "Ahead" on the resort's own calendar day, the day its status chip uses, whenever a state, a country or a
    // finite longitude says where the resort is; US Pacific for a caller with no location. NaN is not a
    // longitude, and an unknown one stands in as a Pacific one (-120), so a code the zone tables cannot place
    // without it lands on US Pacific as well.
    const state = resort.state?.trim() ?? "";
    const country = resort.country?.trim() ?? "";
    const lng = typeof resort.lng === "number" && Number.isFinite(resort.lng) ? resort.lng : null;
    const today =
      state || country || lng != null
        ? resortLocalDay({ state, country, lng: lng ?? -120, lat: resort.lat }, now)
        : toPacificDay(now);
    const date = opening ? upcomingOpeningDay(opening, today) : null;
    if (date) {
      segments.push({ text: "; " });
      segments.push({
        text: `${opening?.confirmed_open ? "opening" : "projected opening"} ${formatOpeningDate(date)}`,
        href: "/opening-dates",
      });
    }
    segments.push({ text: "." });
    return finish(null, segments);
  }

  const asOf = latestUpdatedAt([snow]);
  if (staleSnowObservation(snow, now)) {
    if (snow.source === "snotel") {
      const day = formatOpeningDate(reportObservedDate(snow, Boolean(resort.snotel_station_id)));
      const last = day ? `The last daily reading from ${extras.station?.name || "the SNOTEL station"} was for ${day}. ` : "";
      return finish(asOf, [{ text: `${last}Current station measurements are unavailable for ${resort.name}` }]);
    }
    return finish(asOf, [{ text: `Current weather model estimates are unavailable for ${resort.name}` }]);
  }
  const stamp = asOf ? `As of ${formatMountainTime(asOf)}, ` : "";
  const hasStation = Boolean(resort.snotel_station_id);
  const clauses = readingClauses(snow, hasStation);

  if (snow.source === "snotel" && hasStation) {
    // The stamp is PeakCam's last check of the source. The reading is the
    // station's once-a-day value, so it is named by its own day when known.
    const station = extras.station?.name
      ? `${extras.station.name}${
          extras.station.elevationFt != null ? `, ${Math.round(extras.station.elevationFt).toLocaleString("en-US")} ft` : ""
        }`
      : "";
    const detail = [formatOpeningDate(reportObservedDate(snow, hasStation)), station].filter(Boolean).join("; ");
    const subject = `the ${resort.name} SNOTEL station's latest daily reading${detail ? ` (${detail})` : ""}`;
    const body = clauses.length ? `shows ${clauses.join(", ")}` : "has no values";
    return finish(asOf, [{ text: `${stamp}${subject} ${body}` }]);
  }

  if (snow.source === "manual" || snow.source === "resort") {
    const body = clauses.length ? `${resort.name} reports ${clauses.join(", ")}` : `${resort.name} has no readings in its latest report`;
    return finish(asOf, [{ text: `${stamp}${body} (resort-reported)` }]);
  }

  if (snow.source === "open_meteo") {
    const body = clauses.length
      ? `a weather-model estimate for ${resort.name} puts ${clauses.join(", ")}`
      : `the weather-model estimate for ${resort.name} has no readings in its latest run`;
    return finish(asOf, [{ text: `${stamp}${body}` }]);
  }

  // Neither a station, a resort report nor an Open-Meteo run: named with
  // sourceLabel()'s words ("PeakCam blend", "source unknown"), never as a model.
  const label = sourceLabel(snow.source);
  if (snow.source === "pipeline") {
    const body = clauses.length ? `the ${label} for ${resort.name} puts ${clauses.join(", ")}` : `the ${label} for ${resort.name} has no readings in its latest run`;
    return finish(asOf, [{ text: `${stamp}${body}` }]);
  }
  const body = clauses.length ? `the latest report for ${resort.name} has ${clauses.join(", ")}` : `the latest report for ${resort.name} has no readings`;
  return finish(asOf, [{ text: `${stamp}${body} (${label})` }]);
}

// ── Operating status (P6 conditions contract) ────────────────

/** The slice of the contract the status sentence reads (lib/conditions-contract.ts ConditionsContract fits). */
export interface StatusSentenceInput {
  status: { value: string | null; source: string; observedAt: string | null; freshness: { tier: string; ageHours: number | null } };
  liftsOpen: { value: number | null };
  /** The feed over the resort's local day (lib/operator-day.ts), when it decided the status. */
  liftDay?: { state: "operated" | "scheduled" | "closed"; liftsOpen: number; liftsTotal: number | null; liftsScheduled: number | null; observedAt: string; current: boolean; carried?: boolean } | null;
  liftsTotal: { value: number | null; source: string };
  baseDepthIn: { value: number | null; source: string; freshness: { tier: string; ageHours: number | null } };
  operatorBaseDepthIn: { value: number | null };
  newSnow24hIn: { value: number | null; source: string };
  seasonOpening: { value: string | null; source: string };
  seasonClosing: { value: string | null };
  depthDisagreement: { measuredIn: number; operatorIn: number } | null;
}

const STATUS_WORDS: Record<string, string> = {
  OPEN: "is open",
  CLOSED_TODAY: "is closed today",
  PRE_SEASON: "has not opened for the season",
  OFF_SEASON: "is closed for the season",
  UNKNOWN: "has no confirmed operating status",
};

function contractSourceLabel(source: string): string {
  if (source === "snotel" || source === "station:snotel") return "SNOTEL";
  if (source.startsWith("station:")) return `${source.slice(8).toUpperCase()} station`;
  if (source === "operator") return "operator-reported";
  if (source === "model") return "model estimate";
  if (source === "profile") return "catalogue";
  return source;
}

function baseDepthNoun(source: string): string {
  if (source === "snotel" || source.startsWith("station:")) return "station depth";
  if (source === "model" || source === "open_meteo") return "modeled depth";
  if (source === "derived") return "snow depth";
  return "base";
}

function ageClause(ageHours: number | null): string {
  if (ageHours == null) return "";
  if (ageHours < 1) return ", under an hour old";
  return `, ${Math.round(ageHours)} h old`;
}

/** For a snow-report number: its age is the time since PeakCam last read the source, not the age of the reading. */
function checkedClause(ageHours: number | null): string {
  if (ageHours == null) return "";
  if (ageHours < 1) return ", checked under an hour ago";
  return `, checked ${Math.round(ageHours)} h ago`;
}

/**
 * The quotable status line: "As of 11:00 a.m. MT Dec 20, Alta is open: 7 of
 * 11 lifts open (operator feed, 1 h old); station depth 42 in. (SNOTEL, checked 5 h
 * ago), 6 in. of new snow in 24 h." The measured base leads; an operator base that
 * disagrees is named after it, never instead of it. Dated by the status
 * source's own time when it has one, else by the resort's calendar day.
 */
export function conditionsStatusSentence(resortName: string, c: StatusSentenceInput, localDate: string): Quotable {
  const asOf = c.status.observedAt;
  const stamp = asOf ? `As of ${formatMountainTime(asOf)}, ` : `As of ${formatOpeningDate(localDate)}, `;
  const status = c.status.value ?? "UNKNOWN";
  const segments: QuotableSegment[] = [{ text: stamp }, { text: resortName }, { text: ` ${STATUS_WORDS[status] ?? STATUS_WORDS.UNKNOWN}` }];

  const detail: string[] = [];
  if (status === "OPEN" || status === "CLOSED_TODAY") {
    const day = c.liftDay ?? null;
    if (c.status.source === "operator" && day?.state === "operated" && day.carried) {
      // Before the day's first reading: yesterday's last open count, dated as such.
      detail.push(`${day.liftsOpen} of ${day.liftsTotal ?? "?"} lifts were open at ${formatMountainTime(day.observedAt)}, the operator feed's last open reading; no reading yet this morning`);
    } else if (c.status.source === "operator" && day?.state === "operated" && !day.current) {
      // Lifts ran today and have stopped: quote the day's last open count with its own time, not "0 open".
      detail.push(`lifts ran today, ${day.liftsOpen} of ${day.liftsTotal ?? "?"} open at ${formatMountainTime(day.observedAt)} (operator feed)`);
    } else if (c.status.source === "operator" && day?.state === "scheduled") {
      // Also the feed that flags lifts "open" before first chair (lib/operator-day.ts FIRST_CHAIR_HOUR): a plan, not a count of lifts turning.
      detail.push(`${day.liftsScheduled} ${day.liftsScheduled === 1 ? "lift" : "lifts"} set to run today per the operator's feed, none confirmed turning yet${ageClause(c.status.freshness.ageHours) ? ` (feed${ageClause(c.status.freshness.ageHours)})` : ""}`);
    } else if (c.status.source === "operator" && day?.state === "operated") {
      detail.push(`${day.liftsOpen} of ${day.liftsTotal ?? "?"} lifts open (operator feed${ageClause(c.status.freshness.ageHours)})`);
    } else if (c.status.source === "operator" && c.status.observedAt && c.liftsOpen.value != null) {
      // observedAt is set only when the feed decided the status; a status that rests on the dates does not quote a lift count.
      detail.push(`${c.liftsOpen.value} of ${c.liftsTotal.value ?? "?"} lifts open (operator feed${ageClause(c.status.freshness.ageHours)})`);
    } else if (c.seasonOpening.value && c.seasonOpening.source === "operator") {
      detail.push(`confirmed opening ${formatOpeningDate(c.seasonOpening.value)}`);
    } else if (c.seasonClosing.value) {
      detail.push(`season closes ${formatOpeningDate(c.seasonClosing.value)}`);
    }
  } else if (status === "PRE_SEASON" && c.seasonOpening.value) {
    detail.push(`${c.seasonOpening.source === "operator" ? "confirmed" : "projected"} opening ${formatOpeningDate(c.seasonOpening.value)}`);
  } else if (status === "UNKNOWN" && c.seasonOpening.value && c.seasonOpening.source === "profile" && c.seasonOpening.value < localDate) {
    // A projection that has come and gone: the status stays unknown, the sentence says what is on file (audit #10).
    detail.push(`it was projected to open ${formatOpeningDate(c.seasonOpening.value)} and that has not been confirmed`);
  } else if (status === "OFF_SEASON" && c.seasonClosing.value) {
    detail.push(`closed ${formatOpeningDate(c.seasonClosing.value)}`);
  }
  if (detail.length) segments.push({ text: `: ${detail.join(", ")}` });

  const snow: string[] = [];
  const baseValue = visibleBaseDepth({ base_depth: asNumber(c.baseDepthIn.value), source: c.baseDepthIn.source });
  if (baseValue != null) {
    snow.push(`${baseDepthNoun(c.baseDepthIn.source)} ${inches(baseValue)} (${contractSourceLabel(c.baseDepthIn.source)}${checkedClause(c.baseDepthIn.freshness.ageHours)})`);
    if (c.depthDisagreement) snow.push(`the operator reports ${inches(c.depthDisagreement.operatorIn)}`);
  } else if (c.operatorBaseDepthIn.value != null) {
    snow.push(`base ${inches(c.operatorBaseDepthIn.value)} (operator-reported)`);
  }
  if (c.newSnow24hIn.value != null) snow.push(`${inches(c.newSnow24hIn.value)} of new snow in 24 h (${contractSourceLabel(c.newSnow24hIn.source)})`);
  if (snow.length) segments.push({ text: `; ${snow.join(", ")}` });
  segments.push({ text: "." });
  return finish(asOf, segments);
}

// ── Snow Score (P7) ──────────────────────────────────────────

/** The slice of a score row the tagline reads (lib/score.ts ScoreResult and the API's ResortScore both fit). */
export interface ScoreSentenceInput {
  /** YYYY-MM-DD the score is for. */
  date: string;
  score: number;
  rating: string;
  components: Record<string, { points: number; max: number; source: string }>;
  /** Set when a limit held the score below what the components add to (lib/score.ts scoreCap). */
  cap?: { reason: string } | null;
}

const SCORE_CLAUSE_LABELS: Record<string, string> = {
  depthVsNormal: "depth vs normal",
  recentSnow7d: "7-day snow",
  forecast7d: "7-day forecast",
  snowQuality: "snow quality",
  operatingStatus: "operating status",
};

/**
 * The score tagline: "As of Oct 20, Alta's PeakCam Snow Score is 72 of 100
 * (good): depth vs normal 24 of 30, 7-day snow 17 of 25, 7-day forecast 10
 * of 20, snow quality 12 of 15, operating status 10 of 10." Dated by the
 * score's own day, never the render; components with nothing behind them
 * are left out rather than printed as zero. A score the thin-base limit held
 * says so before the components, whose points add to more: "… is 54 of 100
 * (fair), held there because the base is under 12 in.: depth vs normal …".
 */
export function scoreSentence(resort: Pick<ResortWithData, "name" | "slug">, score: ScoreSentenceInput): Quotable {
  const clauses = Object.entries(score.components)
    .filter(([, c]) => c.source !== "none")
    .sort(([, a], [, b]) => b.points / b.max - a.points / a.max)
    .map(([id, c]) => `${SCORE_CLAUSE_LABELS[id] ?? id} ${c.points} of ${c.max}`);
  const segments: QuotableSegment[] = [
    { text: `As of ${formatOpeningDate(score.date)}, ` },
    { text: resort.name, href: `/resorts/${resort.slug}` },
    { text: `'s PeakCam Snow Score is ${score.score} of 100 (${score.rating})${score.cap ? `, held there because ${score.cap.reason}` : ""}` },
  ];
  segments.push({ text: clauses.length ? `: ${clauses.join(", ")}.` : "; no component has data behind it yet." });
  return finish(null, segments);
}

export interface ScoreLeader {
  name: string;
  slug: string;
  score: number;
  date: string;
}

/**
 * The homepage "Where's it good?" sentence: "As of Oct 20, the best PeakCam
 * Snow Scores are Alta (82 of 100), Snowbird (79) and Brighton (76)." Dated
 * by the newest score day among the leaders; with no scores it says so.
 */
export function scoreLeadersSentence(leaders: readonly ScoreLeader[], limit = 3): Quotable {
  const top = leaders.slice(0, limit);
  if (!top.length) {
    return finish(null, [{ text: "No PeakCam Snow Scores yet; the daily scoring run writes the first ones." }]);
  }
  const day = top.map((l) => l.date).sort().reverse()[0];
  const segments: QuotableSegment[] = [{ text: `As of ${formatOpeningDate(day)}, the best PeakCam Snow Score${top.length === 1 ? " is" : "s are"} ` }];
  top.forEach((l, i) => {
    if (i > 0) segments.push({ text: i === top.length - 1 ? " and " : ", " });
    segments.push({ text: l.name, href: `/resorts/${l.slug}` });
    segments.push({ text: i === 0 ? ` (${l.score} of 100)` : ` (${l.score})` });
  });
  segments.push({ text: "." });
  return finish(null, segments);
}

// ── Percent of normal (Sprint 9 leaderboard) ─────────────────

export interface PctOfNormalEntry {
  name: string;
  slug: string;
  pct: number;
  sweIn: number;
  updatedAt: string;
}

/**
 * SNOTEL-fed resorts with a publishable percent-of-normal (the 10–300 band,
 * at least 2 in. of SWE — lib/resort-copy.ts owns the rule), ranked deepest
 * relative to normal first. Everything the leaderboard page lists comes
 * through here, so nothing outside the band can appear on it.
 */
export function rankPctOfNormal(resorts: readonly QuotableResort[]): PctOfNormalEntry[] {
  const rows: PctOfNormalEntry[] = [];
  for (const r of resorts) {
    const snow = r.snow_report;
    const pct = publishablePctOfNormal(snow, Boolean(r.snotel_station_id));
    if (pct == null || !snow) continue;
    rows.push({ name: r.name, slug: r.slug, pct, sweIn: asNumber(snow.swe_in) ?? 0, updatedAt: snow.updated_at });
  }
  return rows.sort((a, b) => b.pct - a.pct || a.name.localeCompare(b.name, "en"));
}

/**
 * The dated sentence for the percent-of-normal page: "As of …, 42 SNOTEL-fed
 * resorts have a snowpack to measure against normal; the deepest relative to
 * its 1991–2020 median is Breckenridge at 140%, the thinnest Ski Cooper at
 * 35%." With nothing publishable (early October), it says why.
 */
export function pctOfNormalSentence(resorts: readonly QuotableResort[], now: Date): Quotable {
  void now; // the sentence is dated by the data, not the clock; kept for API symmetry with homeSentence
  const ranked = rankPctOfNormal(resorts);
  const stationFed = resorts.filter((r) => r.snotel_station_id && r.snow_report?.source === "snotel");
  const asOf = latestUpdatedAt((ranked.length ? stationFed : resorts).map((r) => r.snow_report));
  const stamp = asOf ? `As of ${formatMountainTime(asOf)}, ` : "";

  if (!ranked.length) {
    return finish(asOf, [
      {
        text: `${stamp}none of the ${stationFed.length} SNOTEL-fed resorts has the 2 in. of snow water equivalent needed to compare its snowpack with the 1991–2020 median.`,
      },
    ]);
  }

  const top = ranked[0];
  const bottom = ranked[ranked.length - 1];
  const segments: QuotableSegment[] = [
    { text: `${stamp}${ranked.length} of ${stationFed.length} SNOTEL-fed resorts have enough snow to measure against normal; the deepest relative to its 1991–2020 median is ` },
    { text: top.name, href: `/resorts/${top.slug}` },
    { text: ` at ${top.pct}%` },
  ];
  if (ranked.length > 1) {
    segments.push({ text: ", the thinnest " });
    segments.push({ text: bottom.name, href: `/resorts/${bottom.slug}` });
    segments.push({ text: ` at ${bottom.pct}%` });
  }
  segments.push({ text: "." });
  return finish(asOf, segments);
}
