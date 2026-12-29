// ─────────────────────────────────────────────────────────────
// PeakCam — Map Utility Functions
// Pure functions for GeoJSON conversion, condition colors,
// bounding box computation, and default view state.
// ─────────────────────────────────────────────────────────────

import { resortDepthDisplay } from "@/lib/depth-display";
import type { ResortWithData, ConditionRating } from "@/lib/types";
import { conditionsOutranks, headlineRating, type HeadlineKind, type HeadlineScoreIndex } from "@/lib/headline-rating";
import { conditionsTodayText, headlineCaption, headlineStatusText, ratingWord } from "@/lib/rating-labels";
import { isModelEstimate } from "@/lib/snow-source";

// ── Types ────────────────────────────────────────────────────

export interface ResortFeatureProperties {
  slug: string;
  name: string;
  state: string;
  region: string;
  condRating: ConditionRating;
  /**
   * The headline verdict's word (lib/headline-rating.ts): the Snow Score's for
   * a resort with a usable score, else its conditions rating. Pins in the
   * verdict mode and clusters in every mode are painted by it.
   */
  headlineRating: ConditionRating;
  /** The Snow Score, 0–100; null when the verdict is the conditions-rating fallback. A null property is left out of the tile, like baseDepth. */
  snowScore: number | null;
  offSeason: boolean;
  /** Lower bound for depth-based color, with the full range for the text layer. */
  baseDepth: number | null;
  baseText: string;
  baseEstimated: boolean;
  snow24h: number | null;
  snow48h: number | null;
  trailsOpen: number | null;
  trailsTotal: number | null;
  liftsOpen: number | null;
  liftsTotal: number | null;
  camCount: number;
  conditions: string | null;
  /** The snow numbers are an Open-Meteo weather-model estimate, not a station reading (lib/snow-source.ts). */
  modelEstimate: boolean;
}

/** Printed before a model-estimated number on a map marker ("~68") and explained in the map legend. */
export const MODEL_MARKER_PREFIX = "~";

// ── Off-season heuristic ─────────────────────────────────────
//
// A resort is "off-season" when the current month falls in the local warm half
// of the year. This is a DISPLAY heuristic only (no schema/data change): it lets
// summer resorts render as a neutral "Off-season" marker instead of a false red
// "Poor" dot — the rating engine still scores base depth as usual.
//
// Hemisphere comes from latitude. Northern ski season is treated as Nov–Apr,
// Southern (Andes) as May–Oct — a clean symmetric split. Deliberately crude at
// the shoulders (an early-Nov opening or summer glacier skiing may misclassify);
// the tradeoff is zero new data and full reversibility.
export function isOffSeason(lat: number, date: Date): boolean {
  const month = date.getUTCMonth() + 1; // 1–12
  const northern = lat >= 0;
  const inSeason = northern
    ? month >= 11 || month <= 4 // Nov–Apr
    : month >= 5 && month <= 10; // May–Oct
  return !inSeason;
}

export interface ResortFeature {
  type: "Feature";
  geometry: {
    type: "Point";
    coordinates: [longitude: number, latitude: number];
  };
  properties: ResortFeatureProperties;
}

export interface ResortFeatureCollection {
  type: "FeatureCollection";
  features: ResortFeature[];
}

/** What a pin shows. "headline" is the verdict: the Snow Score, or the conditions rating for a resort without one. */
export type MapMetric = "baseDepth" | "snow24h" | "headline";

// ── GeoJSON Conversion ───────────────────────────────────────

/**
 * `headlineScores` is the page's light Snow Score index (lib/headline-scores.ts
 * loadHeadlineScores). Without it every verdict is the conditions rating, so
 * `headlineRating` equals `condRating` and the map paints what it always did.
 * Off-season is not applied to the verdict here: the paint expressions and the
 * cluster counts check `offSeason` first.
 */
export function resortsToGeoJSON(
  resorts: ResortWithData[],
  now: Date = new Date(),
  headlineScores?: HeadlineScoreIndex | null,
): ResortFeatureCollection {
  return {
    type: "FeatureCollection",
    features: resorts.map((resort) => {
      const snow = resort.snow_report;
      const depth = resortDepthDisplay(snow, now);
      const headline = headlineRating(resort, headlineScores?.[resort.id]);
      return {
        type: "Feature" as const,
        geometry: {
          type: "Point" as const,
          coordinates: [resort.lng, resort.lat] as [number, number],
        },
        properties: {
          slug: resort.slug,
          name: resort.name,
          state: resort.state,
          region: resort.region,
          condRating: resort.cond_rating,
          headlineRating: headline?.rating ?? resort.cond_rating,
          snowScore: headline?.kind === "score" ? headline.score : null,
          offSeason: isOffSeason(resort.lat, now),
          baseDepth: depth.value,
          baseText: depth.formatted,
          baseEstimated: depth.isEstimated,
          snow24h: snow?.new_snow_24h ?? null,
          snow48h: snow?.new_snow_48h ?? null,
          trailsOpen: snow?.trails_open ?? null,
          trailsTotal: snow?.trails_total ?? null,
          liftsOpen: snow?.lifts_open ?? null,
          liftsTotal: snow?.lifts_total ?? null,
          camCount: resort.cams.length,
          conditions: snow?.conditions 
            ? (snow.conditions.includes("||") ? snow.conditions.split("||")[1] : snow.conditions)
            : null,
          modelEstimate: isModelEstimate(snow?.source),
        },
      };
    }),
  };
}

// ── Condition Colors ─────────────────────────────────────────

// Earth palette — matches MapView markers and ConditionBadge
const CONDITION_COLORS: Record<ConditionRating, string> = {
  great: "#3c5a3a",   // pc-forest
  good:  "#5a753c",   // pc-good (moss)
  fair:  "#e2a740",   // pc-mustard
  poor:  "#a93f20",   // pc-alpen-dk
};

export function conditionColor(rating: ConditionRating): string {
  return CONDITION_COLORS[rating];
}

/** Neutral fill for off-season / closed markers and chips (hue-neutral bark). */
export const OFF_SEASON_COLOR = "#b59b74";

/** "3h ago" / "just now" from an ISO timestamp; null if absent/unparseable. */
export function timeAgo(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return null;
  const mins = Math.floor((Date.now() - then) / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

// ── Metric Display ───────────────────────────────────────────

export function metricValue(
  props: ResortFeatureProperties,
  metric: MapMetric
): string {
  switch (metric) {
    case "baseDepth":
      return props.baseText;
    case "snow24h":
      return props.snow24h != null ? `${props.snow24h}"` : "—";
    case "headline":
      return props.snowScore != null ? `${props.snowScore}` : ratingWord(props.headlineRating);
  }
}

/**
 * A metric pill's name. The verdict pill is named for the system the map's
 * verdicts come from (headlineBasis of the page's scores): "Snow Score", or
 * "Conditions" when no resort has a score.
 */
export function metricLabel(metric: MapMetric, basis: HeadlineKind): string {
  switch (metric) {
    case "baseDepth":
      return "Base Depth";
    case "snow24h":
      return "24h Snow";
    case "headline":
      return headlineCaption(basis);
  }
}

// ── Text equivalent of the map ───────────────────────────────

/**
 * What /map's screen-reader list says after a resort's name: what its pin and
 * popup show, in words. The verdict comes first ("Snow Score 72 of 100,
 * good."), with the same two additions as HeadlineBadge: the status the score
 * counted, and the conditions rating when it is ahead of the score. A resort
 * with no usable score keeps its conditions rating ("fair conditions, …").
 */
export function mapListText(resort: ResortWithData, now: Date, headlineScores?: HeadlineScoreIndex | null): string {
  if (isOffSeason(resort.lat, now)) return "Off-season.";
  const snow = resort.snow_report;
  const depth = resortDepthDisplay(snow, now);
  const base = depth.value == null ? null : depth.formatted.replace("″", " inch base") +
    (depth.isEstimated ? " (model estimate)" : depth.label === "Resort" ? " (resort-reported)" : "");
  const headline = headlineRating(resort, headlineScores?.[resort.id]);
  if (headline?.kind !== "score") return `${resort.cond_rating} conditions${base ? `, ${base}` : ""}.`;
  const status = headline.status ? `, ${headlineStatusText(headline.status).toLowerCase()}` : "";
  const outranks = conditionsOutranks(headline, resort.cond_rating);
  return [
    `${headlineCaption(headline.kind)} ${headline.score} of 100, ${headline.rating}${status}.`,
    outranks ? `${conditionsTodayText(outranks)}.` : null,
    base ? `${base}.` : null,
  ].filter(Boolean).join(" ");
}

// ── Bounding Box ─────────────────────────────────────────────

/**
 * Computes a [west, south, east, north] bounding box for an array of resorts.
 * Adds 10% padding on each side. Returns null if the array is empty.
 */
export function resortBounds(
  resorts: ResortWithData[]
): [west: number, south: number, east: number, north: number] | null {
  if (resorts.length === 0) return null;

  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;

  for (const r of resorts) {
    if (r.lng < west) west = r.lng;
    if (r.lng > east) east = r.lng;
    if (r.lat < south) south = r.lat;
    if (r.lat > north) north = r.lat;
  }

  const lngPad = (east - west) * 0.1 || 1;
  const latPad = (north - south) * 0.1 || 1;

  return [west - lngPad, south - latPad, east + lngPad, north + latPad];
}

// ── Default View State ───────────────────────────────────────

export const DEFAULT_VIEW_STATE = {
  longitude: -108,
  latitude: 41.5,
  zoom: 4,
  pitch: 0,
  bearing: 0,
} as const;

// Andes corridor (Santiago → Bariloche; Cerro Castor is a short pan south).
export const ANDES_VIEW_STATE = {
  longitude: -70.5,
  latitude: -39.5,
  zoom: 3.8,
  pitch: 0,
  bearing: 0,
} as const;

/**
 * Season-aware default view: the map opens on whichever hemisphere is in ski
 * season (same month split as isOffSeason). Deliberately NOT geolocation- or
 * IP-based — both map pages are ISR-cached (one HTML for everyone), and the
 * explicit GeolocateControl already covers "near me".
 */
export function seasonalDefaultViewState(date: Date) {
  const month = date.getUTCMonth() + 1;
  const southernSeason = month >= 5 && month <= 10; // NH summer = Andes winter
  return southernSeason ? ANDES_VIEW_STATE : DEFAULT_VIEW_STATE;
}

/**
 * Split a raw `snow_report.conditions` string stored as `"tag1,tag2||narrative"`
 * without ever leaking raw `"||"` or empty trailing tags to the UI.
 */
export function parseConditionsString(
  raw: string | null | undefined,
): { tags: string[]; narrative: string } {
  if (!raw) return { tags: [], narrative: "" };
  if (!raw.includes("||")) return { tags: [], narrative: raw.trim() };
  const [tagsPart, ...rest] = raw.split("||");
  const tags = tagsPart
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  const narrative = rest.join("||").trim();
  return { tags, narrative };
}
