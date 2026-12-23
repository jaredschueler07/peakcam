import type { ConditionRating, ResortWithData, SnowReport } from "@/lib/types";
import { isOffSeason } from "@/lib/map-utils";
import { RATING_BASIS_NOTE, RATING_THRESHOLDS, explainRating, type RatingBasis } from "@/lib/conditions-engine";
import { formatOpeningDate } from "@/lib/openings";
import { visibleBaseDepth } from "@/lib/depth/public";
import { reportObservedDate } from "@/lib/provenance";

/**
 * Data-derived prose for resort pages: an "about" paragraph and a FAQ block
 * synthesized from live DB fields. Pure functions — the page passes `now` so
 * output is deterministic per render and testable.
 *
 * Rules that keep this from reading as generated filler:
 * - Every sentence carries a fact from the database. No sentence exists only
 *   to pad ("nestled in the heart of...", "offers something for everyone").
 * - Missing data drops the sentence; it is never papered over with vagueness.
 * - Provenance is branched, not blurred: a resort with an assigned NRCS
 *   station (SNOTEL or SCAN) gets sensor wording; a resort without one
 *   (snotel_station_id null → scripts/model-sync.ts, Open-Meteo) says its
 *   numbers are model estimates. Claiming SNOTEL for Whistler is how a site
 *   loses an answer engine's trust.
 */

export interface ResortFaqItem {
  question: string;
  answer: string;
}

export const COUNTRY_NAMES: Record<string, string> = {
  US: "the United States",
  CA: "Canada",
  CL: "Chile",
  AR: "Argentina",
};

/** Only the codes present in data/resorts.csv; unknown codes pass through. */
const STATE_NAMES: Record<string, string> = {
  AK: "Alaska", AZ: "Arizona", CA: "California", CO: "Colorado", ID: "Idaho",
  MA: "Massachusetts", MD: "Maryland", ME: "Maine", MI: "Michigan", MN: "Minnesota",
  MT: "Montana", NH: "New Hampshire", NM: "New Mexico", NV: "Nevada", NY: "New York",
  OR: "Oregon", PA: "Pennsylvania", UT: "Utah", VA: "Virginia", VT: "Vermont",
  WA: "Washington", WI: "Wisconsin", WV: "West Virginia", WY: "Wyoming",
  BC: "British Columbia", AB: "Alberta", ON: "Ontario", QC: "Quebec",
  NB: "New Brunswick", NS: "Nova Scotia", NL: "Newfoundland and Labrador",
};

const inches = (n: number) => `${n} ${n === 1 ? "inch" : "inches"}`;
const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/**
 * Ends `text` with exactly one terminal mark. Narratives arrive from the sync
 * as "Expect clear skies today.." and callers add their own period, which is
 * how "today.. 2 webcams" reached the SERPs.
 */
function asSentence(text: string): string {
  const trimmed = text.trim().replace(/\.{2,}$/, ".");
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/** Full state/province name, or the country for Andes rows that store it in `state`. */
export function stateLabel(resort: Pick<ResortWithData, "state" | "country">): string {
  const countryName = COUNTRY_NAMES[resort.country] ?? resort.country;
  if (resort.state === countryName || resort.state === resort.country) return countryName;
  return STATE_NAMES[resort.state] ?? resort.state;
}

/**
 * "Region, State" for a description — same dedupe rules as locationSentence
 * (no "Colorado Rockies, Colorado", no "Chile, Chile"), and a missing region
 * drops to the state alone rather than leaving a dangling comma.
 */
function placeLabel(resort: ResortWithData): string {
  const region = resort.region?.trim() || null;
  const state = stateLabel(resort);
  if (!region) return state;
  return region.includes(state) ? region : `${region}, ${state}`;
}

/**
 * The season a resort is waiting for while isOffSeason() is true. Northern
 * resorts sit out May–Oct ahead of a "2026–27" winter; Andes seasons run
 * May–Oct inside one calendar year, so a Nov–Apr off-season precedes "2027".
 */
function upcomingSeasonLabel(lat: number, now: Date): string {
  const year = now.getFullYear();
  if (lat >= 0) return `${year}–${String((year + 1) % 100).padStart(2, "0")}`;
  return String(now.getMonth() + 1 >= 11 ? year + 1 : year);
}

/** Geographic features take "the" ("the Wasatch Range"); places don't ("Summit County", "Lake Tahoe"). */
const REGION_NEEDS_THE =
  /\b(Mountains?|Range|Rockies|Sierra|Andes|Cascades|Adirondacks|Catskills|Berkshires|Poconos|Wasatch|Lake District)\b/;

function regionPhrase(region: string): string {
  return REGION_NEEDS_THE.test(region) ? `the ${region}` : region;
}

/** "{Name} is a ski resort in the Wasatch Range, Utah." — shared with the identity FAQ (lib/resort-faq.ts). */
export function locationSentence(resort: Pick<ResortWithData, "name" | "state" | "country" | "region">): string {
  const countryName = COUNTRY_NAMES[resort.country] ?? resort.country;
  // Andes rows store the country name in `state`; saying it twice reads as a
  // mail-merge bug ("Central Andes, Chile, Chile").
  if (resort.state === countryName || resort.state === resort.country) {
    return `${resort.name} is a ski resort in ${regionPhrase(resort.region)}, ${countryName}.`;
  }
  const stateName = STATE_NAMES[resort.state] ?? resort.state;
  // "the Colorado Rockies, Colorado" repeats itself — the region already
  // places the resort when it contains the state's name.
  if (resort.region.includes(stateName)) {
    return `${resort.name} is a ski resort in ${regionPhrase(resort.region)}.`;
  }
  return `${resort.name} is a ski resort in ${regionPhrase(resort.region)}, ${stateName}.`;
}

function hasStation(resort: ResortWithData): boolean {
  return Boolean(resort.snotel_station_id);
}

/**
 * How a snow report may be described. "Measured", "sensor" and "fell" are
 * said of a station reading (`snotel`) only; an Open-Meteo row is a
 * weather-model estimate; anything else is reported without either claim.
 */
function reportKind(snow: Pick<SnowReport, "source">): "station" | "model" | "other" {
  return snow.source === "snotel" ? "station" : snow.source === "open_meteo" ? "model" : "other";
}

function trendPhrase(trend: string | null | undefined): string | null {
  switch (trend) {
    case "rising":
      return "the snowpack has been building over the past week";
    case "falling":
      return "the snowpack has been shrinking over the past week";
    case "stable":
      return "the snowpack has held steady over the past week";
    default:
      return null;
  }
}

/**
 * The overloaded `snow_reports.conditions` string is "tags||narrative". With
 * no "||" there is no narrative — only a tag list ("powder,fresh"), which is
 * not a sentence and must not be published as one.
 */
export function conditionsNarrative(conditions: string | null | undefined): string | null {
  if (!conditions || !conditions.includes("||")) return null;
  const narrative = conditions.split("||")[1].trim();
  return narrative || null;
}

/**
 * `<meta name="description">` for a resort page. Off-season the live numbers
 * read as a dead listing in a SERP ("0″ base, Expect clear bluebird skies
 * today.."), so the copy points at the coming season instead; in season it
 * leads with the numbers. Cam counts are active cams only.
 *
 * Google cuts descriptions at roughly 155–160 characters. The off-season copy
 * is fixed apart from name, place and season, so it is budgeted against the
 * longest catalogue name ("Volcán Osorno (Centro de Ski y Montaña Volcán
 * Osorno)", 53 chars) — lib/resort-copy.test.ts holds the line at 160.
 */
export function buildResortMetaDescription(resort: ResortWithData, now: Date): string {
  const snow = resort.snow_report;
  const camCount = resort.cams.filter((c) => c.is_active).length;

  if (isOffSeason(resort.lat, now)) {
    const lead =
      camCount > 0
        ? `${resort.name} live webcams and snow report.`
        : `${resort.name} snow report and ski conditions.`;
    return `${lead} ${placeLabel(resort)}. Opens ${upcomingSeasonLabel(resort.lat, now)} — first snow and forecasts on PeakCam.`;
  }

  if (!snow) {
    return `Live webcams and real-time snow conditions at ${resort.name}, ${stateLabel(resort)}. Check base depth, trail status, and powder reports.`;
  }

  const parts: string[] = [];
  const baseDepth = visibleBaseDepth(snow);
  const kind = reportKind(snow);
  const isStation = kind === "station" && hasStation(resort);
  if (baseDepth != null) {
    parts.push(
      isStation
        ? `${baseDepth}″ SNOTEL depth`
        : kind === "model"
          ? `${baseDepth}″ est. snow depth`
          : snow.source === "pipeline"
            ? `${baseDepth}″ blend snow depth`
            : kind === "station"
              ? `${baseDepth}″ reported snow depth`
              : `${baseDepth}″ base`,
    );
  }
  const narrative = conditionsNarrative(snow.conditions);
  if (narrative) parts.push(narrative);

  const subject = camCount > 0 ? `${resort.name} live cams` : `${resort.name} snow report`;
  const lead = parts.length
    ? `${subject} — ${asSentence(parts.join(", "))}`
    : camCount > 0
      ? `${resort.name} live cams and snow report.`
      : `${resort.name} snow report.`;
  const cams = camCount > 0 ? ` ${plural(camCount, "webcam")} available.` : "";
  return `${lead}${cams} Real-time snow report for ${stateLabel(resort)}.`;
}

/**
 * `SkiResort.description` for the page JSON-LD: the narrative half of the
 * overloaded `conditions` string, never the tag list, with one period.
 */
export function buildResortSchemaDescription(resort: ResortWithData): string {
  const snow = resort.snow_report;
  const camCount = resort.cams.filter((c) => c.is_active).length;
  if (!snow) return `Live webcams and snow conditions at ${resort.name}, ${stateLabel(resort)}.`;

  const parts: string[] = [];
  const baseDepth = visibleBaseDepth(snow);
  const kind = reportKind(snow);
  const isStation = kind === "station" && hasStation(resort);
  if (baseDepth != null) {
    parts.push(
      isStation
        ? `${baseDepth}″ snow depth (SNOTEL station)`
        : kind === "model"
          ? `${baseDepth}″ snow depth (model estimate)`
          : snow.source === "pipeline"
            ? `${baseDepth}″ snow depth (PeakCam blend)`
            : kind === "station"
              ? `${baseDepth}″ snow depth (reported, no assigned station)`
              : `${baseDepth}″ base depth`,
    );
  }
  const narrative = conditionsNarrative(snow.conditions);
  if (narrative) parts.push(narrative);

  const lead = parts.length
    ? `${resort.name} — ${asSentence(parts.join(", "))}`
    : `${resort.name} snow report and webcams.`;
  const cams = camCount > 0 ? ` ${plural(camCount, "webcam")} available.` : "";
  return `${lead}${cams}`;
}

/** Percent-of-normal is published only inside this band (inclusive). */
export const PCT_OF_NORMAL_MIN = 10;
export const PCT_OF_NORMAL_MAX = 300;
/** …and only once the station holds this much snow water equivalent, in inches. */
export const PCT_OF_NORMAL_MIN_SWE_IN = 2;

/**
 * Why a report does or does not carry a publishable percent of normal. Every
 * name but `no_report` is a public API enum value (`snow.pctOfNormalStatus`,
 * SNOW_PCT_OF_NORMAL_STATUSES below): additive only.
 */
export const PCT_OF_NORMAL_STATUSES = [
  "published",            // a station reading inside the band, on enough SWE
  "no_report",            // no snow report on file
  "no_station",           // not an assigned station's reading (a model run, for one): no station record to compare with
  "no_swe",               // the station reports no snow water equivalent
  "no_normal",            // SWE is reported, but no percentage: no usable median for the date
  "withheld_low_swe",     // a percentage exists, but SWE is under PCT_OF_NORMAL_MIN_SWE_IN
  "withheld_out_of_band", // a percentage exists, outside PCT_OF_NORMAL_MIN..MAX
] as const;

export type PctOfNormalStatus = (typeof PCT_OF_NORMAL_STATUSES)[number];

/**
 * The statuses a report can have: every one but `no_report`. This is the
 * enum the public API publishes. With no report on file the API serves
 * `snow: null`, so `no_report` could never appear in a response; it stays
 * in the union above for the page helpers, which are handed `null`.
 */
export const SNOW_PCT_OF_NORMAL_STATUSES = [
  "published",
  "no_station",
  "no_swe",
  "no_normal",
  "withheld_low_swe",
  "withheld_out_of_band",
] as const satisfies readonly PctOfNormalStatus[];

export type SnowPctOfNormalStatus = (typeof SNOW_PCT_OF_NORMAL_STATUSES)[number];

/**
 * Percent-of-normal compares SWE against the station's 1991–2020 median for
 * this day of the water year. Early and late season the median is near zero
 * and the ratio explodes (400% of nothing, or 900% on an October dusting) —
 * so the number is publishable only from a station-fed report, inside the
 * 10–300 band, and once at least 2 in. of SWE is on the ground.
 *
 * This is the one copy of that rule. `pct` is the percent to show and is
 * non-null only when `status` is `published`; otherwise `status` says why
 * there is nothing to show, checked in the order of PCT_OF_NORMAL_STATUSES
 * (a model row with a stray percentage is `no_station`; a missing SWE wins
 * over a missing percentage). Every surface that prints the figure goes
 * through it, and so do the API and the Snow Score sync
 * (scripts/score-sync.ts), so none can print a number another withholds. The
 * rating is the exception by design: it reads the stored percentage
 * (reportRatingBasis below).
 */
export function pctOfNormalStatus(
  snow: Pick<SnowReport, "pct_of_normal" | "swe_in" | "source"> | null | undefined,
  hasStation: boolean,
): { status: PctOfNormalStatus; pct: number | null } {
  return snow ? reportPctOfNormalStatus(snow, hasStation) : { status: "no_report", pct: null };
}

/**
 * pctOfNormalStatus for a report that exists: the same rule, typed to the
 * six statuses a report can have (the published enum). The API serializer
 * calls this one, so it cannot emit `no_report`.
 */
export function reportPctOfNormalStatus(
  snow: Pick<SnowReport, "pct_of_normal" | "swe_in" | "source">,
  hasStation: boolean,
): { status: SnowPctOfNormalStatus; pct: number | null } {
  const none = (status: SnowPctOfNormalStatus) => ({ status, pct: null });
  if (!hasStation || snow.source !== "snotel") return none("no_station");
  const swe = snow.swe_in == null ? null : Number(snow.swe_in);
  if (swe == null || !Number.isFinite(swe)) return none("no_swe");
  const pct = snow.pct_of_normal;
  if (pct == null || !Number.isFinite(pct)) return none("no_normal");
  if (swe < PCT_OF_NORMAL_MIN_SWE_IN) return none("withheld_low_swe");
  if (pct < PCT_OF_NORMAL_MIN || pct > PCT_OF_NORMAL_MAX) return none("withheld_out_of_band");
  return { status: "published", pct };
}

/** True when a stored percentage exists and the rule holds it back, as opposed to there being none. */
export function isPctOfNormalWithheld(status: PctOfNormalStatus): boolean {
  return status === "withheld_low_swe" || status === "withheld_out_of_band";
}

/**
 * The same rule over a `snow_reports` row as the REST API returns it, where a
 * numeric column can arrive as a string: the publishable percentage, and
 * whether a stored one was withheld. scripts/score-sync.ts scores depth
 * against the first and words the basis sentence with the second.
 */
export function storedPctOfNormal(
  row: { source: string; swe_in: number | string | null; pct_of_normal: number | string | null },
  hasStation: boolean,
): { pct: number | null; withheld: boolean } {
  const number = (v: number | string | null): number | null => {
    if (v == null) return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const { status, pct } = pctOfNormalStatus(
    { source: row.source as SnowReport["source"], swe_in: number(row.swe_in), pct_of_normal: number(row.pct_of_normal) },
    hasStation,
  );
  return { pct, withheld: isPctOfNormalWithheld(status) };
}

/**
 * The percent to show, or null to say nothing: pctOfNormalStatus without the
 * reason. Shared by the resort page copy, the freshness sentences
 * (lib/quotable.ts) and the percent-of-normal leaderboard.
 */
export function publishablePctOfNormal(
  snow: Pick<SnowReport, "pct_of_normal" | "swe_in" | "source"> | null | undefined,
  hasStation: boolean,
): number | null {
  return pctOfNormalStatus(snow, hasStation).pct;
}

/**
 * The percentage a table shows for a resort right now: the publishable
 * figure, or null off-season, when the cell prints a dash whatever is
 * stored. The /snow-report table reads it for the column's visibility and
 * for the sort, so neither can count a figure the cell does not print.
 */
export function displayedPctOfNormal(resort: Pick<ResortWithData, "snow_report" | "snotel_station_id" | "lat">, now: Date): number | null {
  return isOffSeason(resort.lat, now) ? null : publishablePctOfNormal(resort.snow_report, Boolean(resort.snotel_station_id));
}

/**
 * Sort order for a column where a missing value is not a small value: rows
 * with a figure are ordered by it in the chosen direction, and rows without
 * one come last in both directions.
 */
export function compareNullsLast(a: number | null, b: number | null, dir: "asc" | "desc"): number {
  if (a == null || b == null) return a == null ? (b == null ? 0 : 1) : -1;
  return dir === "desc" ? b - a : a - b;
}

/**
 * What to print where the percentage would go: `short` fits a tile or a table
 * cell, `note` is the full sentence (a `title`, or a line of prose). The
 * numbers come from the rule's constants.
 */
export const PCT_OF_NORMAL_NULL_COPY: Record<Exclude<PctOfNormalStatus, "published">, { short: string; note: string }> = {
  no_report: {
    short: "No report",
    note: "No snow report on file.",
  },
  no_station: {
    short: "No station",
    note: "No percent of normal: this report is not a reading from an assigned NRCS station (a weather-model estimate, for example), so there is no station record to compare it with.",
  },
  no_swe: {
    short: "No SWE reading",
    note: "No percent of normal: this station is not reporting snow water equivalent.",
  },
  no_normal: {
    short: "No normal for this date",
    note: "No percent of normal: this station has no usable 1991–2020 median for today's date (usually a record shorter than five winters in that period, or a median of zero).",
  },
  withheld_low_swe: {
    short: `Under ${PCT_OF_NORMAL_MIN_SWE_IN} in. of SWE`,
    note: `Percent of normal is withheld while the station holds under ${PCT_OF_NORMAL_MIN_SWE_IN} in. of snow water equivalent; below that the ratio is noise.`,
  },
  withheld_out_of_band: {
    short: `Outside ${PCT_OF_NORMAL_MIN}–${PCT_OF_NORMAL_MAX}%`,
    note: `Percent of normal is withheld outside ${PCT_OF_NORMAL_MIN}–${PCT_OF_NORMAL_MAX}%, where the ratio is too unstable to print.`,
  },
};

/**
 * A text cell for a missing percentage: the surface's own placeholder, then
 * the reason in brackets ("n/a (no station)", "— (under 2 in. of SWE)"). The
 * bare placeholder when the status is unknown, as on a document serialized
 * before `pctOfNormalStatus` existed.
 */
export function pctOfNormalNullText(status: PctOfNormalStatus | null | undefined, placeholder: string): string {
  if (!status || status === "published") return placeholder;
  const short = PCT_OF_NORMAL_NULL_COPY[status].short;
  return `${placeholder} (${short.charAt(0).toLowerCase()}${short.slice(1)})`;
}

function pctOfNormalSentence(resort: ResortWithData): string | null {
  const pct = publishablePctOfNormal(resort.snow_report, hasStation(resort));
  if (pct == null) return null;
  return `Snow water equivalent is ${pct}% of this station's 1991–2020 median for today's date.`;
}

/**
 * The rule clause behind `rating` for this report (explainRating in
 * lib/conditions-engine.ts). It reads the stored percent of normal, not the
 * publishable one, on purpose: that is the figure the rating read, including
 * on days when publishablePctOfNormal withholds it from display. The API's
 * `snow.ratingBasis` and the resort overview's one-line note both come from
 * here.
 */
export function reportRatingBasis(
  snow: Pick<SnowReport, "base_depth" | "new_snow_24h" | "new_snow_48h" | "pct_of_normal"> | null | undefined,
  rating: ConditionRating | null | undefined,
): RatingBasis | null {
  if (!snow) return null;
  return explainRating({
    newSnow24h: snow.new_snow_24h,
    newSnow48h: snow.new_snow_48h,
    snowDepthIn: snow.base_depth,
    pctOfNormal: snow.pct_of_normal,
    rating: rating ?? null,
  });
}

/**
 * The resort overview's line under the snow strip: why the rating the page
 * shows (`cond_rating`) is Fair with no percent of normal behind it, or Poor
 * on a deep base. Null for every other basis; the caller hides it off-season,
 * when the page shows an off-season chip in place of the rating.
 *
 * The Poor line names a percentage, and the tile right above it follows
 * pctOfNormalStatus: so the plain sentence is used only when that tile
 * shows the number. When the tile holds it back the line says the rating
 * still checked it, and with no station behind the row (no tile at all)
 * there is nothing to say about a station.
 */
export function ratingBasisLine(resort: Pick<ResortWithData, "snow_report" | "cond_rating" | "snotel_station_id">): string | null {
  const basis = reportRatingBasis(resort.snow_report, resort.cond_rating);
  if (!basis) return null;
  if (basis === "base_below_normal_line") {
    const { status } = pctOfNormalStatus(resort.snow_report, Boolean(resort.snotel_station_id));
    if (status === "no_station" || status === "no_report") return null;
    if (status !== "published") return ratingBasisHiddenPctNote(isPctOfNormalWithheld(status));
  }
  return RATING_BASIS_NOTE[basis] ?? null;
}

/** The Poor-on-a-deep-base line for a station whose percentage the tile above does not print. */
function ratingBasisHiddenPctNote(withheld: boolean): string {
  return `Conditions rating: Poor despite the base. The station's percent of normal is ${withheld ? "withheld" : "not shown"} above, but the rating still checks it, and it is under ${RATING_THRESHOLDS.fair.pctOfNormal}%.`;
}

export function buildAboutParagraphs(resort: ResortWithData, now: Date): string[] {
  const snow = resort.snow_report;
  const offSeason = isOffSeason(resort.lat, now);
  const camCount = resort.cams.filter((c) => c.is_active).length;

  const p1: string[] = [locationSentence(resort)];
  const camClause =
    camCount > 0 ? `${camCount} webcam${camCount === 1 ? "" : "s"} here, plus ` : "";
  if (hasStation(resort)) {
    p1.push(
      `PeakCam tracks ${camClause}snow depth from the assigned NRCS station, updated every six hours.`,
    );
    if (!offSeason && snow?.source === "open_meteo") {
      p1.push(`The latest report is a weather-model estimate, not a station reading.`);
    }
  } else {
    p1.push(
      camCount > 0
        ? `PeakCam tracks ${camCount} webcam${camCount === 1 ? "" : "s"} here. Snow figures on this page are weather-model estimates, not ground-sensor readings.`
        : `Snow figures on this page are weather-model estimates, not ground-sensor readings.`,
    );
  }

  const p2: string[] = [];
  if (offSeason) {
    // isOffSeason is a blunt Nov–Apr / May–Oct hemisphere split. A mountain
    // spinning lifts in May (Mammoth, Killington) can still show a real base,
    // so the wording defers to the data instead of denying it.
    p2.push(
      `PeakCam treats this as the off-season here; if the mountain is still operating, the numbers and cams above are the thing to trust.`,
    );
  } else if (snow) {
    const kind = reportKind(snow);
    const isStation = kind === "station" && hasStation(resort);
    const baseDepth = visibleBaseDepth(snow);
    if (baseDepth != null) {
      p2.push(
        isStation
          ? `The measured snow depth at the assigned NRCS station is ${inches(baseDepth)}.`
          : kind === "model"
            ? `The weather model estimates snow depth at ${inches(baseDepth)}.`
            : snow.source === "pipeline"
              ? `The PeakCam blend estimates snow depth at ${inches(baseDepth)}.`
              : kind === "station"
                ? `The reported snow depth is ${inches(baseDepth)}.`
                : `The reported base depth is ${inches(baseDepth)}.`,
      );
    }
    const hasNewSnow = snow.new_snow_24h != null && snow.new_snow_24h > 0;
    if (hasNewSnow) {
      p2.push(
        isStation
          ? `${inches(snow.new_snow_24h!)} of new snow fell in the last 24 hours.`
          : kind === "model"
            ? `${baseDepth != null ? "It" : "The weather model"} estimates ${inches(snow.new_snow_24h!)} of new snow in the last 24 hours.`
            : `${inches(snow.new_snow_24h!)} of new snow is reported in the last 24 hours.`,
      );
    }
    const pctSentence = pctOfNormalSentence(resort);
    if (pctSentence) p2.push(pctSentence);
    const trend = trendPhrase(snow.trend_7d);
    if (trend) p2.push(`${isStation ? "Sensor history shows" : kind === "model" ? "Model estimates show" : "Recent reports show"} ${trend}.`);
    const readingDay = isStation ? formatOpeningDate(reportObservedDate(snow, true)) : null;
    if (readingDay && (baseDepth != null || hasNewSnow)) {
      p2.push(`The station reading is for ${readingDay}.`);
    }
    if (snow.trails_open != null && snow.trails_total != null) {
      const noun = snow.trails_total === 1 ? "trail" : "trails";
      p2.push(`Resort-reported: ${snow.trails_open} of ${snow.trails_total} ${noun} open.`);
    }
  }

  return [p1.join(" "), p2.join(" ")].filter((p) => p.length > 0);
}

export function buildResortFaq(resort: ResortWithData, now: Date): ResortFaqItem[] {
  const snow = resort.snow_report;
  const offSeason = isOffSeason(resort.lat, now);
  const camCount = resort.cams.filter((c) => c.is_active).length;
  const station = hasStation(resort);
  const faq: ResortFaqItem[] = [];

  const baseDepth = visibleBaseDepth(snow);
  const kind = snow ? reportKind(snow) : "other";
  const isStation = kind === "station" && station;

  // Q1 — snow right now. The question every answer engine gets asked.
  if (offSeason) {
    const baseNote =
      baseDepth != null && baseDepth >= 20
        ? kind === "model"
          ? ` The latest model estimate still shows ${inches(baseDepth)} of snow depth — if lifts are running late-season, that number is current.`
          : isStation
            ? ` The latest reading still shows ${inches(baseDepth)} of station snow depth — if lifts are running late-season, that number is current.`
            : ` The latest reading still shows a ${inches(baseDepth)} base — if lifts are running late-season, that number is current.`
        : "";
    faq.push({
      question: `How much snow does ${resort.name} have right now?`,
      answer: `${resort.name} is outside its usual season, so current readings reflect off-season conditions.${baseNote} PeakCam updates this page year-round.`,
    });
  } else if (snow && baseDepth != null) {
    const sentences = [
      isStation
        ? `The assigned NRCS station for ${resort.name} shows a measured snow depth of ${inches(baseDepth)}.`
        : kind === "model"
          ? `A weather model estimates ${resort.name}'s snow depth at ${inches(baseDepth)}.`
          : `${resort.name} has a reported base depth of ${inches(baseDepth)}.`,
    ];
    if (snow.new_snow_24h != null && snow.new_snow_24h > 0) {
      sentences.push(
        isStation
          ? `${inches(snow.new_snow_24h)} fell in the last 24 hours.`
          : kind === "model"
            ? `It estimates ${inches(snow.new_snow_24h)} of new snow in the last 24 hours.`
            : `${inches(snow.new_snow_24h)} of new snow is reported in the last 24 hours.`,
      );
    }
    const pctSentence = pctOfNormalSentence(resort);
    if (pctSentence) sentences.push(pctSentence);
    const readingDay = isStation ? formatOpeningDate(reportObservedDate(snow, true)) : null;
    if (readingDay) sentences.push(`The reading is for ${readingDay}.`);
    // Provenance follows the report quoted above, not the resort: a station
    // resort's report can be a model fallback, and a manual or resort-published
    // row is neither a station reading nor a model estimate.
    sentences.push(
      isStation
        ? `The reading comes from the assigned NRCS station and updates every six hours.`
        : kind === "model"
          ? `The figures are weather-model estimates, updated every six hours.`
          : `Reports update every six hours.`,
    );
    faq.push({
      question: `How much snow does ${resort.name} have right now?`,
      answer: sentences.join(" "),
    });
  }

  // Q2 — webcams. `embed_type` mixes live video, refreshing stills, and
  // link-outs; "streams" would oversell the stills.
  if (camCount > 0) {
    const liveVideo = resort.cams.filter(
      (c) => c.is_active && (c.embed_type === "youtube" || c.embed_type === "iframe"),
    ).length;
    const kind =
      liveVideo === camCount
        ? "live video"
        : liveVideo > 0
          ? "a mix of live video and refreshing stills"
          : "regularly refreshing stills";
    faq.push({
      question: `Does ${resort.name} have live webcams?`,
      answer: `Yes — this page has ${camCount} webcam${camCount === 1 ? "" : "s"} for ${resort.name} (${kind}), free and without an account.`,
    });
  }

  // Q3 — conditions today, only when a real narrative exists.
  const narrative = conditionsNarrative(snow?.conditions);
  if (!offSeason && narrative) {
    faq.push({
      question: `What are the ski conditions at ${resort.name} today?`,
      answer: narrative,
    });
  }

  // Q4 — lifts/trails. Not on the sensor path, so it is labeled as the
  // resort's own count, and the verb agrees when the count is 1.
  if (!offSeason && snow?.lifts_open != null && snow?.lifts_total != null) {
    const liftNoun = snow.lifts_total === 1 ? "lift" : "lifts";
    const trails =
      snow.trails_open != null && snow.trails_total != null
        ? ` and ${snow.trails_open} of ${snow.trails_total} ${snow.trails_total === 1 ? "trail" : "trails"}`
        : "";
    const verb = snow.lifts_total === 1 && !trails ? "is" : "are";
    faq.push({
      question: `How many lifts are running at ${resort.name}?`,
      answer: `Resort-reported: ${snow.lifts_open} of ${snow.lifts_total} ${liftNoun}${trails} ${verb} open at ${resort.name}.`,
    });
  }

  // Q5 — data provenance: the answer engines' "cite your source" question.
  faq.push(
    station
      ? {
          question: `Where does ${resort.name}'s snow data come from?`,
          answer: `From the NRCS snow-telemetry station assigned to ${resort.name}. PeakCam syncs it every six hours and runs range and spike quality checks. When at least two unflagged on-mountain user reports land within 24 hours, they can move the conditions rating by one tier — they never change the depth number. Sensor readings can differ from the resort's own report, which usually quotes the upper mountain.${snow?.source === "open_meteo" ? " The latest report on this page is a weather-model estimate (Open-Meteo), not a station reading." : ""}`,
        }
      : {
          question: `Where does ${resort.name}'s snow data come from?`,
          answer: `${resort.name} has no NRCS telemetry station, so depth and new-snow figures here are weather-model estimates (Open-Meteo), updated every six hours. They are a good storm signal but will not match an on-the-ground measurement exactly.`,
        },
  );

  return faq;
}
