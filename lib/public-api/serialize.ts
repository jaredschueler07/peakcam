// ─────────────────────────────────────────────────────────────
// Public API v1 — serializers.
//
// Pure functions from the read path's `ResortWithData` (plus the optional
// opening row and elevation that getAllResorts() does not carry) to the wire
// shapes in schema.ts. No Supabase, no Next.js: the /api/v1 routes, the
// Sprint 4 markdown alternates and the Sprint 5 MCP tools all call these with
// whatever they fetched, and the tests build fixtures by hand.
// ─────────────────────────────────────────────────────────────

import type { Cam, ConditionRating, OperatorStatusRow, Resort, ResortScoreRow, ResortStationJoined, ResortWithData, SnowReport } from "@/lib/types";
import { SITE_URL } from "@/lib/site";
import { SCORE_VERSION, parseStoredComponents, scoreCap, scoreRating } from "@/lib/score";
import { scoreSentence } from "@/lib/quotable";
import { headlineRating } from "@/lib/headline-rating";
import { toHeadlineScore } from "@/lib/headline-score-rows";
import { cameraPreview } from "@/lib/cam-preview";
import { camLive } from "@/lib/cam-health";
import { bigWhiteSourceUrl } from "@/lib/cam-url";
import { camDisplayName } from "@/lib/cam-name";
import { conditionsNarrative, publishablePctOfNormal, reportPctOfNormalStatus, reportRatingBasis } from "@/lib/resort-copy";
import type { ResortOpening } from "@/lib/openings";
import { deriveSeasonState, operatorReportFromRow } from "@/lib/conditions-contract";
import { freshOfficialDepth, publicSnowReport } from "@/lib/depth/public";
import { resortLocalDay, resortTimeZone } from "@/lib/resort-timezone";
import { reportModelValidAt, reportObservedAt, sourceKindOf } from "@/lib/provenance";
import { PUBLIC_API_ATTRIBUTION, PUBLIC_API_LICENSE_URL } from "./headers";
import { resortTabUrl } from "@/lib/resort-pages";
import type { CamTimelapses } from "@/lib/cam-timelapse";
import type {
  CamListPublic,
  CamPublic,
  CamTimelapsePublic,
  CamTimelapsesPublic,
  HeadlinePublic,
  TimelapseListPublic,
  Measurement,
  MeasurementSource,
  MeasuredNowPublic,
  ObservationStationPublic,
  StationSourcePublic,
  PowderEntryPublic,
  PowderListPublic,
  PowderWindow,
  ResortLightPublic,
  ResortListPublic,
  ResortPass,
  ResortProfilePublic,
  ResortPublic,
  ResortScorePublic,
  ScoreLightPublic,
  SeasonPublic,
  Station,
  TrendMeasurement,
} from "./schema";
import { STATION_INDEX, type StationMeta } from "../stations";
import { STATION_SOURCES } from "../stations/index";

// ── Options ──────────────────────────────────────────────────

export interface ResortElevation {
  baseFt: number | null;
  summitFt?: number | null;
}

export interface SerializeOptions {
  /** The instant the document is rendered for; defaults to `new Date()`. Pass it in tests. */
  now?: Date;
  /** The resort's `resort_openings` row (migration 020), if the caller fetched it. */
  opening?: ResortOpening | null;
  /** `resort_metadata` elevations, if the caller fetched them. */
  elevation?: ResortElevation | null;
  /** Origin for canonical and API URLs. Defaults to the production www host. */
  baseUrl?: string;
  /** Station metadata override; defaults to the bundled NRCS index. */
  stations?: Record<string, StationMeta>;
  /**
   * The resort's station-layer rows (migration 026, `getResortStationsIndex`).
   * Omitted → `stations` / `measuredNow` are left off the document, which is
   * how a database without the station layer reads; an empty array → the
   * layer is live and this resort has no station within 25 km.
   */
  observationStations?: ResortStationJoined[] | null;
  /**
   * The newest operator report (migration 032, P6), read by the conditions
   * contract and, since audit #10, by the season object: `season.status` and
   * `season.operatingStatus` follow the same deriveStatus the contract uses.
   */
  operator?: OperatorStatusRow | null;
  /**
   * Rendered timelapse clips per cam (migrations 025 + 031,
   * `getResortTimelapses`). Omitted → cam objects carry no `timelapses`
   * key (the P0 contract makes it optional); an array, even empty → every
   * cam carries one, empty for cams without a clip.
   */
  timelapses?: CamTimelapses[] | null;
  /**
   * The resort's newest score row (migration 028, `getLatestScoresIndex`,
   * P7). Omitted → no `score` key (the table is not served); null → the
   * key is present and null (served, but no row at most 3 days old).
   */
  score?: ResortScoreRow | null;
  /** The whole score index by resort id, for the list and powder serializers; same omitted / null semantics. */
  scores?: Record<string, ResortScoreRow> | null;
}

export type { StationMeta };

/**
 * NRCS station names/elevations for every triplet the catalogue references,
 * trimmed from data/snotel_stations.json (17 MB, too large to ship in a
 * route). Regenerate when a resort gets a new station:
 *   node -e 'const a=require("./data/snotel_stations.json");…' — see PR #78.
 * Shared with the resort page sentence through lib/stations.ts.
 */
const STATIONS: Record<string, StationMeta> = STATION_INDEX;

// ── Helpers ──────────────────────────────────────────────────

/** Normalise a Postgres timestamptz / any date string to an ISO-8601 UTC instant, or null. */
export function toIsoInstant(value: string | null | undefined): string | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

function latestInstant(values: Array<string | null | undefined>): string | null {
  let best: number | null = null;
  for (const v of values) {
    if (!v) continue;
    const ms = Date.parse(v);
    if (!Number.isNaN(ms) && (best === null || ms > best)) best = ms;
  }
  return best === null ? null : new Date(best).toISOString();
}

const KNOWN_SOURCES = new Set<MeasurementSource>(["snotel", "open_meteo", "pipeline", "manual", "resort"]);

function reportSource(report: SnowReport | null): MeasurementSource | null {
  if (!report?.source) return null;
  return KNOWN_SOURCES.has(report.source as MeasurementSource) ? (report.source as MeasurementSource) : null;
}

export function resortCanonicalUrl(slug: string, baseUrl: string = SITE_URL): string {
  return `${baseUrl}/resorts/${slug}`;
}

export function resortApiUrl(slug: string, baseUrl: string = SITE_URL): string {
  return `${baseUrl}/api/v1/resorts/${slug}`;
}

function stationFor(resort: ResortWithData, stations: Record<string, StationMeta>): Station | undefined {
  const id = resort.snotel_station_id;
  if (!id) return undefined;
  const meta = stations[id];
  return { id, name: meta?.name ?? null, elevationFt: meta?.elevationFt ?? null };
}

/** The percent-of-normal band and SWE floor: one copy, in lib/resort-copy.ts. */
export { PCT_OF_NORMAL_MAX, PCT_OF_NORMAL_MIN, PCT_OF_NORMAL_MIN_SWE_IN } from "@/lib/resort-copy";

/**
 * Null outside the 10–300 % band or when SWE is under 2 in, and null without
 * a station (the Open-Meteo path never has normals; a stray value would be a
 * pipeline artefact). The rule itself is pctOfNormalStatus in
 * lib/resort-copy.ts; this applies it to bare station values. serializeSnow
 * calls the helper with the whole report, so it also checks the source.
 */
export function clampPctOfNormal(
  pct: number | null | undefined,
  swe: number | null | undefined,
  hasStation: boolean,
): number | null {
  return publishablePctOfNormal({ pct_of_normal: pct ?? null, swe_in: swe ?? null, source: "snotel" }, hasStation);
}

/** `"tag1,tag2||narrative"` → tags; a string with no `||` is all tags. */
export function conditionsTags(conditions: string | null | undefined): string[] {
  if (!conditions) return [];
  const head = conditions.includes("||") ? conditions.split("||")[0] : conditions;
  return head
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
}

// ── Snow ─────────────────────────────────────────────────────

function measurement(
  value: number | null | undefined,
  unit: Measurement["unit"],
  report: SnowReport | null,
  station: Station | undefined,
): Measurement {
  const source = reportSource(report);
  const m: Measurement = {
    value: value == null || !Number.isFinite(value) ? null : value,
    unit,
    source,
    measuredAt: toIsoInstant(report?.updated_at),
    // audit #4: `measuredAt` is the sync's write time. `fetchedAt` says so by name; `observedAt` is the reading's own day, when known.
    fetchedAt: toIsoInstant(report?.updated_at),
    observedAt: reportObservedAt(report, Boolean(station)),
    // audit #5: `source` names the feed (`open_meteo`); `sourceKind` is the word shared with the score and the conditions contract (`model`).
    sourceKind: sourceKindOf(source, Boolean(station)),
  };
  // Station provenance only when the value really came off the sensor.
  if (station && source === "snotel") m.station = station;
  return m;
}

/**
 * The conditions rating as the API publishes it (`snow.rating`, `rating` on a
 * list row): the report's own rating, else the resort column. One function so
 * the headline's fallback can never name a different word.
 */
export function conditionsRatingOf(resort: Pick<ResortWithData, "cond_rating" | "snow_report" | "snowReadingsStale">): ConditionRating | null {
  if (resort.snowReadingsStale) return null;
  return resort.snow_report?.auto_cond_rating ?? resort.cond_rating ?? null;
}

export function serializeSnow(resort: ResortWithData, options: SerializeOptions = {}): ResortPublic["snow"] {
  const rawReport = resort.snow_report;
  if (!rawReport) return null;
  const report = publicSnowReport(rawReport);
  const officialDepth = freshOfficialDepth(rawReport, options.now ?? new Date());
  const station = stationFor(resort, options.stations ?? STATIONS);
  const source = reportSource(report);
  const trend: TrendMeasurement = {
    value: report.trend_7d ?? null,
    source,
    measuredAt: toIsoInstant(report.updated_at),
    fetchedAt: toIsoInstant(report.updated_at),
    observedAt: reportObservedAt(report, Boolean(station)),
    sourceKind: sourceKindOf(source, Boolean(station)),
  };
  if (station && source === "snotel") trend.station = station;
  // One rule for the value and the reason it is missing (lib/resort-copy.ts).
  const pct = reportPctOfNormalStatus(report, Boolean(resort.snotel_station_id));
  const modelValidAt = reportModelValidAt(report);

  return {
    baseDepth: measurement(report.base_depth, "in", report, station),
    officialDepth,
    newSnow24h: measurement(report.new_snow_24h, "in", report, station),
    newSnow48h: measurement(report.new_snow_48h, "in", report, station),
    swe: measurement(report.swe_in, "in", report, station),
    pctOfNormal: measurement(pct.pct, "percent", report, station),
    trend7d: trend,
    outlook: report.outlook ?? null,
    rating: conditionsRatingOf(resort),
    tags: conditionsTags(report.conditions),
    narrative: conditionsNarrative(report.conditions),
    reportedAt: toIsoInstant(report.updated_at),
    observedAt: reportObservedAt(report, Boolean(station)),
    ...(modelValidAt ? { modelValidAt } : {}),
    source,
    sourceKind: sourceKindOf(source, Boolean(station)),
    // Audit #6: which rule clause the `rating` above rests on, from the stored (unclamped) numbers.
    ratingBasis: reportRatingBasis(report, conditionsRatingOf(resort)),
    // Audit #6b: why `pctOfNormal.value` is or is not there. Never `no_report`: there is a report here.
    pctOfNormalStatus: pct.status,
  };
}

// ── Season ───────────────────────────────────────────────────

export function serializeSeason(resort: ResortWithData, options: SerializeOptions = {}): SeasonPublic {
  const now = options.now ?? new Date();
  const asOf = resortLocalDay(resort, now);
  const row = options.opening ?? null;
  // One derivation for the season and the operating status (audit #10):
  // deriveStatus merges the opening row with the operator's lift feed, and
  // the three-value season status is read off its answer. A projection,
  // ahead or passed, still says nothing about whether lifts turned, so it
  // stays "unknown" unless the feed shows them running.
  const state = deriveSeasonState({
    opening: row,
    hemisphere: resort.lat < 0 ? "south" : "north",
    localDate: asOf,
    operator: operatorReportFromRow(options.operator),
    now,
    timeZone: resortTimeZone(resort),
  });

  const openDate = row?.confirmed_open ?? row?.projected_open ?? null;
  const openDateKind = row?.confirmed_open ? "confirmed" : row?.projected_open ? "projected" : null;

  return {
    status: state.season,
    operatingStatus: state.operatingStatus,
    statusBasis: state.basis,
    openedOn: state.openedOn,
    // Migration 046: an open-by day (first day unknown) is never served as the opening day.
    ...(state.openedBy ? { openedBy: state.openedBy } : {}),
    projectionPassed: state.projectionPassed,
    // Only present once migration 046 can say so; absent (not false) before it, like the other late fields.
    ...(state.openingUnverified ? { openingUnverified: true } : {}),
    openDate,
    openDateKind,
    closingDate: row?.closing_date ?? null,
    seasonLabel: row?.season ?? null,
    hemisphere: resort.lat < 0 ? "south" : "north",
    asOf,
    source: "resort_openings",
    sourceUrl: row?.source_url ?? null,
  };
}

// ── Cams ─────────────────────────────────────────────────────

// Health → `live`. The rule lives in lib/cam-health.ts so client components
// can use it without bundling this serializer; re-exported for the callers
// and tests that import it from here.
export { camLive };

function camSourceUrl(cam: Cam): string | null {
  if (cam.embed_type === "youtube" && cam.youtube_id) return `https://www.youtube.com/watch?v=${cam.youtube_id}`;
  return bigWhiteSourceUrl(cam) ?? cam.embed_url ?? null;
}

export function serializeCam(cam: Cam, resort: Pick<ResortWithData, "slug">, options: SerializeOptions = {}): CamPublic {
  const preview = cameraPreview(cam);
  return {
    id: cam.id,
    name: camDisplayName(cam),
    elevation: cam.elevation ?? null,
    live: camLive(cam),
    lastCheckedAt: toIsoInstant(cam.last_checked_at),
    stillUrl: preview?.src ?? null,
    // Only our own capture job knows when the frame was taken; a provider
    // snapshot's age is unknown and must not be dressed up as a timestamp.
    capturedAt: preview ? toIsoInstant(preview.capturedAt) : null,
    embedType: cam.embed_type,
    pageUrl: resortCanonicalUrl(resort.slug, options.baseUrl),
    sourceUrl: camSourceUrl(cam),
    // Migration 025 metadata; null until the cam audit (P8) classifies the cam.
    kind: cam.kind ?? null,
    credit: cam.credit ?? null,
    sourceTermsUrl: cam.source_terms_url ?? null,
    // Rendered clips (P8 block 2): only when the caller loaded them.
    ...(options.timelapses ? { timelapses: clipsForCam(options.timelapses, cam.id) } : {}),
  };
}

/** The flat clip list for one cam: the current 24 h clip first, then the storm reels. */
function clipsForCam(all: readonly CamTimelapses[], camId: string): CamTimelapsePublic[] {
  const own = all.find((t) => t.camId === camId);
  if (!own) return [];
  return [...(own.current ? [own.current] : []), ...own.storms];
}

/**
 * /api/v1/resorts/{slug}/timelapses: every clip per cam, links only. The
 * per-cam entries follow the resort's cam order and skip cams without a
 * clip; `available` is false when the caller could not read the clip table
 * (migration 031 not applied), which is different from "no clips yet".
 */
export function serializeTimelapses(resort: ResortWithData, options: SerializeOptions = {}): TimelapseListPublic {
  const cams = activeCams(resort);
  const all = options.timelapses ?? null;
  const webcamsUrl = resortTabUrl(resort.slug, "webcams", options.baseUrl);
  const entries: CamTimelapsesPublic[] = [];
  for (const cam of cams) {
    const own = all?.find((t) => t.camId === cam.id);
    if (!own || (!own.current && !own.storms.length)) continue;
    entries.push({
      camId: cam.id,
      camName: camDisplayName(cam),
      pageUrl: `${webcamsUrl}#cam-${cam.id}`,
      kind: cam.kind ?? null,
      credit: cam.credit ?? null,
      current: own.current,
      storms: own.storms,
    });
  }
  const clips = entries.flatMap((e) => [...(e.current ? [e.current] : []), ...e.storms]);
  const storms = entries.flatMap((e) => e.storms.map((s) => ({ ...s, camId: e.camId, camName: e.camName })));
  const lastStorm = storms.sort((a, b) => (b.stormDate ?? "").localeCompare(a.stormDate ?? "") || Date.parse(b.renderedAt) - Date.parse(a.renderedAt))[0] ?? null;
  const note = !all
    ? "Timelapse clips are not served by this deployment yet."
    : clips.length
      ? "Clips are PeakCam renders of its own archived frames of operator-permitted cams (7 fps, 720p max, at most 3 MB); rights stay with the operator. The 24 h clip is replaced every render; storm reels are kept a year. Link them, do not describe them unseen."
      : "No clips yet: the resort's cams may be player-only (no archiving permission) or the archive has fewer than a dozen frames in the last 24 hours.";
  return {
    slug: resort.slug,
    name: resort.name,
    canonicalUrl: resortCanonicalUrl(resort.slug, options.baseUrl),
    webcamsUrl,
    available: all != null,
    clipCount: clips.length,
    newestRenderedAt: latestInstant(clips.map((c) => c.renderedAt)),
    lastStorm,
    cams: entries,
    note,
    attribution: PUBLIC_API_ATTRIBUTION,
    license: PUBLIC_API_LICENSE_URL,
    updatedAt: latestInstant(clips.map((c) => c.renderedAt)),
  };
}

// ── Profile ──────────────────────────────────────────────────

const finiteOrNull = (v: number | null | undefined): number | null => (v == null || !Number.isFinite(v) ? null : v);

/**
 * Migration 025 profile columns straight off the resort row. Every field is
 * null (or an empty list) until the importer / P2 enrichment fills it; the
 * object itself is always present so "not known" is explicit, per the
 * contract rules at the top of schema.ts.
 */
export function serializeProfile(resort: Resort): ResortProfilePublic {
  return {
    runsTotal: finiteOrNull(resort.runs_total),
    liftsTotal: finiteOrNull(resort.lifts_total),
    skiableAcres: finiteOrNull(resort.skiable_acres),
    verticalFt: finiteOrNull(resort.vertical_ft),
    annualSnowfallIn: finiteOrNull(resort.annual_snowfall_in),
    longestRunMi: finiteOrNull(resort.longest_run_mi),
    description: resort.description ?? null,
    descriptionSource: resort.description ? (resort.description_source ?? null) : null,
    trailMapUrl: resort.trail_map_url ?? null,
    wikidataId: resort.wikidata_id ?? null,
    aliases: Array.isArray(resort.aliases) ? resort.aliases.filter((a): a is string => typeof a === "string" && a.length > 0) : [],
    passes: Array.isArray(resort.passes) ? resort.passes.filter((p): p is ResortPass => KNOWN_PASSES.has(p)) : [],
  };
}

const KNOWN_PASSES = new Set<ResortPass>(["ikon", "epic", "mountain-collective", "indy", "power"]);

/**
 * Base / summit elevation: the explicit option (resort_metadata, the legacy
 * home) wins when the caller passed one, else the resort row's own columns
 * (migration 025, the canonical home going forward).
 */
export function resolveElevation(resort: Resort, options: SerializeOptions = {}): { baseFt: number | null; summitFt: number | null } {
  return {
    baseFt: finiteOrNull(options.elevation?.baseFt) ?? finiteOrNull(resort.elevation_base_ft),
    summitFt: finiteOrNull(options.elevation?.summitFt) ?? finiteOrNull(resort.elevation_summit_ft),
  };
}

function activeCams(resort: ResortWithData): Cam[] {
  return resort.cams.filter((c) => c.is_active);
}

export function serializeCams(resort: ResortWithData, options: SerializeOptions = {}): CamListPublic {
  const cams = activeCams(resort).map((cam) => serializeCam(cam, resort, options));
  return {
    slug: resort.slug,
    name: resort.name,
    canonicalUrl: resortCanonicalUrl(resort.slug, options.baseUrl),
    cams,
    attribution: PUBLIC_API_ATTRIBUTION,
    license: PUBLIC_API_LICENSE_URL,
    updatedAt: latestInstant(cams.flatMap((c) => [c.lastCheckedAt, c.capturedAt])),
  };
}

// ── Stations (migration 026) ─────────────────────────────────

const KNOWN_STATION_SOURCES = new Set<StationSourcePublic>(["snotel", "ghcn", "nws", "bc_asws", "eccc"]);

export interface StationsPublic {
  stations: ObservationStationPublic[];
  measuredNow: MeasuredNowPublic[];
}

/**
 * The station layer for one resort: every linked station, and the newest
 * observation for each station that has one. Rows whose `source` is not one
 * the API documents (a future network) are listed under `stations` but carry
 * no `measuredNow` entry, so the enum stays truthful.
 */
export function serializeStations(rows: readonly ResortStationJoined[], now: Date): StationsPublic {
  const sorted = [...rows].sort((a, b) => a.rank - b.rank);
  const stations: ObservationStationPublic[] = sorted.map((r) => ({
    id: r.station.id,
    source: r.station.source,
    sourceId: r.station.source_id,
    name: r.station.name,
    kind: r.station.kind,
    role: r.role,
    lat: r.station.lat,
    lon: r.station.lng,
    elevationFt: r.station.elevation_ft,
    distanceKm: r.distance_km,
    rank: r.rank,
  }));
  const measuredNow: MeasuredNowPublic[] = [];
  for (const r of sorted) {
    const latest = r.latest;
    const source = r.station.source as StationSourcePublic;
    if (!latest || !KNOWN_STATION_SOURCES.has(source)) continue;
    const observedAt = toIsoInstant(latest.observed_at);
    if (!observedAt) continue;
    measuredNow.push({
      stationId: r.station.id,
      role: r.role,
      source,
      sourceId: r.station.source_id,
      name: r.station.name,
      elevationFt: r.station.elevation_ft,
      distanceKm: r.distance_km,
      observedAt,
      ageMinutes: Math.max(0, Math.round((now.getTime() - Date.parse(observedAt)) / 60_000)),
      snowDepthIn: finite(latest.snow_depth_in),
      sweIn: finite(latest.swe_in),
      newSnowIn: finite(latest.new_snow_in),
      tempF: finite(latest.temp_f),
      windMph: finite(latest.wind_mph),
      attribution: STATION_SOURCES[source].attribution,
    });
  }
  return { stations, measuredNow };
}

const finite = (v: number | null | undefined): number | null => (v == null || !Number.isFinite(v) ? null : v);

// ── Snow Score (migration 028, P7) ───────────────────────────

/** A stored score row as the API serves it; the rating is recomputed from the score when the row carries none. */
export function serializeScore(resort: Pick<ResortWithData, "name" | "slug">, row: ResortScoreRow): ResortScorePublic {
  const score = Math.max(0, Math.min(100, Math.round(Number(row.score))));
  const rating = row.rating ?? scoreRating(score);
  const components = parseStoredComponents(row.components);
  const cap = scoreCap(score, components);
  return {
    date: row.date,
    score,
    rating,
    tagline: scoreSentence(resort, { date: row.date, score, rating, components, cap }).text,
    // sourceKind is added on read: the stored resort_scores.components jsonb and SCORE_VERSION are untouched.
    components: Object.fromEntries(Object.entries(components).map(([id, c]) => [id, { ...c, sourceKind: sourceKindOf(c.source) }])) as ResortScorePublic["components"],
    cap,
    scoredBy: "algorithmic",
    version: SCORE_VERSION,
  };
}

export function serializeScoreLight(row: ResortScoreRow): ScoreLightPublic {
  const score = Math.max(0, Math.min(100, Math.round(Number(row.score))));
  return { date: row.date, score, rating: row.rating ?? scoreRating(score) };
}

/** The score row for a resort from the options: the single row wins, else the index; `undefined` when neither was passed. */
function scoreRowFor(resort: Pick<ResortWithData, "id" | "snowReadingsStale">, options: SerializeOptions): ResortScoreRow | null | undefined {
  if (resort.snowReadingsStale && (options.score !== undefined || options.scores !== undefined)) return null;
  if (options.score !== undefined) return options.score;
  if (options.scores !== undefined) return options.scores ? (options.scores[resort.id] ?? null) : null;
  return undefined;
}

// ── Headline rating (lib/headline-rating.ts) ─────────────────

/**
 * The rating peakcam.io leads with for a resort, as the wire object. Decided
 * by the helper every page asks (headlineRating over toHeadlineScore), so the
 * API and a card can never name different systems: a score row leads unless it
 * was scored with no snow report, else the conditions rating, else null. The
 * computed value all year; the site's off-season chip is a display rule.
 */
export function serializeHeadline(resort: Pick<ResortWithData, "cond_rating" | "snow_report">, scoreRow: ResortScoreRow | null): HeadlinePublic | null {
  const headline = headlineRating({ cond_rating: conditionsRatingOf(resort) }, scoreRow ? toHeadlineScore(scoreRow) : null);
  if (!headline) return null;
  return headline.kind === "score"
    ? { system: "snow_score", rating: headline.rating, score: headline.score, date: headline.date }
    : { system: "conditions", rating: headline.rating, score: null, date: null };
}

/**
 * The headline under the same gate as `score`: `undefined` when the caller
 * loaded no scores (the key is then left off, never a "conditions" verdict
 * invented from a read that did not happen), else the object or null.
 */
export function headlineFor(resort: Pick<ResortWithData, "id" | "cond_rating" | "snow_report">, options: SerializeOptions): HeadlinePublic | null | undefined {
  const scoreRow = scoreRowFor(resort, options);
  return scoreRow === undefined ? undefined : serializeHeadline(resort, scoreRow);
}

// ── Resort ───────────────────────────────────────────────────

export function serializeResort(resort: ResortWithData, options: SerializeOptions = {}): ResortPublic {
  const now = options.now ?? new Date();
  const opts = { ...options, now };
  const snow = serializeSnow(resort, opts);
  const cams = activeCams(resort).map((cam) => serializeCam(cam, resort, opts));
  const elevation = resolveElevation(resort, opts);
  const stationLayer = opts.observationStations ? serializeStations(opts.observationStations, now) : null;
  const scoreRow = scoreRowFor(resort, opts);
  return {
    slug: resort.slug,
    name: resort.name,
    canonicalUrl: resortCanonicalUrl(resort.slug, opts.baseUrl),
    apiUrl: resortApiUrl(resort.slug, opts.baseUrl),
    location: {
      state: resort.state,
      region: resort.region,
      country: resort.country,
      lat: resort.lat,
      lon: resort.lng,
      baseElevationFt: elevation.baseFt,
      summitElevationFt: elevation.summitFt,
    },
    profile: serializeProfile(resort),
    snow,
    season: serializeSeason(resort, opts),
    cams,
    ...(stationLayer ?? {}),
    ...(scoreRow !== undefined ? { score: scoreRow ? serializeScore(resort, scoreRow) : null, headline: serializeHeadline(resort, scoreRow) } : {}),
    websiteUrl: resort.website_url ?? null,
    attribution: PUBLIC_API_ATTRIBUTION,
    license: PUBLIC_API_LICENSE_URL,
    updatedAt: latestInstant([snow?.reportedAt, ...cams.flatMap((c) => [c.lastCheckedAt, c.capturedAt])]),
  };
}

export function serializeResortLight(resort: ResortWithData, options: SerializeOptions = {}): ResortLightPublic {
  const now = options.now ?? new Date();
  const rawReport = resort.snow_report;
  const report = rawReport ? publicSnowReport(rawReport) : null;
  const officialDepth = rawReport ? freshOfficialDepth(rawReport, now) : null;
  const cams = activeCams(resort);
  const scoreRow = scoreRowFor(resort, options);
  const season = serializeSeason(resort, { ...options, now });
  return {
    slug: resort.slug,
    name: resort.name,
    canonicalUrl: resortCanonicalUrl(resort.slug, options.baseUrl),
    apiUrl: resortApiUrl(resort.slug, options.baseUrl),
    location: {
      state: resort.state,
      region: resort.region,
      country: resort.country,
      lat: resort.lat,
      lon: resort.lng,
    },
    snow: report
      ? {
          baseDepth: report.base_depth ?? null,
          officialDepth,
          newSnow24h: report.new_snow_24h ?? null,
          newSnow48h: report.new_snow_48h ?? null,
          unit: "in",
          source: reportSource(report),
          measuredAt: toIsoInstant(report.updated_at),
          fetchedAt: toIsoInstant(report.updated_at),
          observedAt: reportObservedAt(report, Boolean(resort.snotel_station_id)),
          sourceKind: sourceKindOf(reportSource(report), Boolean(resort.snotel_station_id)),
        }
      : null,
    rating: conditionsRatingOf(resort),
    ...(scoreRow !== undefined ? { score: scoreRow ? serializeScoreLight(scoreRow) : null, headline: serializeHeadline(resort, scoreRow) } : {}),
    seasonStatus: season.status,
    // audit #10: the same derivation as the season status, so a row can say "season open, closed today".
    operatingStatus: season.operatingStatus,
    camCount: cams.length,
    liveCamCount: cams.filter((c) => camLive(c) === true).length,
  };
}

export function serializeResortList(
  resorts: readonly ResortWithData[],
  options: SerializeOptions & {
    openings?: ReadonlyMap<string, ResortOpening>;
    /** The newest operator report per resort id (the catalogue's `operatorStatus`), so list rows derive the same status as the resort document. */
    operators?: Readonly<Record<string, OperatorStatusRow>> | null;
    sort?: "name" | "score";
  } = {},
): ResortListPublic {
  const now = options.now ?? new Date();
  const rows = [...resorts]
    .sort((a, b) => a.name.localeCompare(b.name, "en"))
    .map((r) => serializeResortLight(r, { ...options, now, opening: options.openings?.get(r.id) ?? null, operator: options.operators?.[r.id] ?? null }));
  // `score` (P7): highest Snow Score first, unscored rows last in name order.
  if (options.sort === "score") {
    const n = (v: number | undefined) => (v == null ? -Infinity : v);
    rows.sort((a, b) => n(b.score?.score) - n(a.score?.score) || a.name.localeCompare(b.name, "en"));
  }
  return {
    count: rows.length,
    resorts: rows,
    attribution: PUBLIC_API_ATTRIBUTION,
    license: PUBLIC_API_LICENSE_URL,
    generatedAt: now.toISOString(),
  };
}

// ── Powder ───────────────────────────────────────────────────

export interface PowderFilters {
  /** Which measured window ranks first; the other breaks ties. Default 24h. */
  window?: PowderWindow;
  /** Case-insensitive `resorts.state` match ("CO", "bc", "Chile"). */
  state?: string | null;
  /** Keep resorts whose primary-window total is at least this many inches. */
  minInches?: number | null;
  /** Keep only reports from this source (`snotel` = measured only). */
  source?: MeasurementSource | null;
  /** Cap on results after ranking. */
  limit?: number | null;
}

/**
 * Resorts ranked by measured new snow: the primary window descending, the
 * other window as tiebreak, then base depth, then name. Resorts with no
 * report or a null primary value are left out — "0 in" is a measurement,
 * "unknown" is not a ranking.
 */
export function rankPowder(
  resorts: readonly ResortWithData[],
  filters: PowderFilters = {},
  options: SerializeOptions = {},
): PowderListPublic {
  const now = options.now ?? new Date();
  const window: PowderWindow = filters.window ?? "24h";
  const state = filters.state?.trim().toLowerCase() || null;
  const minInches = filters.minInches != null && Number.isFinite(filters.minInches) ? filters.minInches : null;
  const source = filters.source ?? null;
  const primaryOf = (r: SnowReport) => (window === "24h" ? r.new_snow_24h : r.new_snow_48h);
  const secondaryOf = (r: SnowReport) => (window === "24h" ? r.new_snow_48h : r.new_snow_24h);

  const candidates = resorts.flatMap((resort) => {
    const rawReport = resort.snow_report;
    if (!rawReport) return [];
    const report = publicSnowReport(rawReport);
    if (state && resort.state.trim().toLowerCase() !== state) return [];
    if (source && reportSource(report) !== source) return [];
    const primary = primaryOf(report);
    if (primary == null || !Number.isFinite(primary)) return [];
    if (minInches != null && primary < minInches) return [];
    return [{ resort, report }];
  });

  const num = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? -Infinity : v);
  candidates.sort((a, b) => {
    const ra = a.report;
    const rb = b.report;
    return (
      num(primaryOf(rb)) - num(primaryOf(ra)) ||
      num(secondaryOf(rb)) - num(secondaryOf(ra)) ||
      num(rb.base_depth) - num(ra.base_depth) ||
      a.resort.name.localeCompare(b.resort.name, "en")
    );
  });

  const limited = filters.limit != null && filters.limit > 0 ? candidates.slice(0, filters.limit) : candidates;
  const stations = options.stations ?? STATIONS;
  const results: PowderEntryPublic[] = limited.map(({ resort, report }, i) => {
    const station = stationFor(resort, stations);
    const scoreRow = scoreRowFor(resort, options);
    return {
      rank: i + 1,
      slug: resort.slug,
      name: resort.name,
      canonicalUrl: resortCanonicalUrl(resort.slug, options.baseUrl),
      apiUrl: resortApiUrl(resort.slug, options.baseUrl),
      state: resort.state,
      country: resort.country,
      newSnow24h: measurement(report.new_snow_24h, "in", report, station),
      newSnow48h: measurement(report.new_snow_48h, "in", report, station),
      baseDepth: measurement(report.base_depth, "in", report, station),
      ...(scoreRow !== undefined ? { score: scoreRow ? serializeScoreLight(scoreRow) : null } : {}),
    };
  });

  return {
    window,
    filters: { state: filters.state?.trim() || null, minInches, source },
    count: results.length,
    results,
    attribution: PUBLIC_API_ATTRIBUTION,
    license: PUBLIC_API_LICENSE_URL,
    generatedAt: now.toISOString(),
  };
}
