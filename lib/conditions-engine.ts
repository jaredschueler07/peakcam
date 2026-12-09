// ─────────────────────────────────────────────────────────────
// PeakCam — Conditions Engine
// Pure functions that compute condition rating, trend, outlook
// from SNOTEL data, 30-year normals, and NWS forecast.
// ─────────────────────────────────────────────────────────────

import type { ConditionRating, UserSnowQuality, UserVisibility, UserWind, UserTrailConditions } from "./types";

// ── User Conditions Summary ─────────────────────────────────

export interface UserConditionReport {
  snow_quality: UserSnowQuality;
  visibility: UserVisibility;
  wind: UserWind;
  trail_conditions: UserTrailConditions;
}

// ── Inputs ───────────────────────────────────────────────────

export interface ConditionsInput {
  current: {
    snowDepthIn: number | null;
    sweIn: number | null;
    newSnow24h: number;
    newSnow48h: number;
  };
  normals: {
    medianSweIn: number | null;
    pctile10SweIn: number | null;
    pctile90SweIn: number | null;
  };
  history7d: {
    /** Last 7 days of SWE values, oldest first. May contain nulls. */
    sweValues: (number | null)[];
    /** Optional override for the rising/falling threshold (inches). Defaults to 0.5in, tuned for SWE. Pass a larger value (e.g. 2.0) when sweValues actually holds snow-depth data. */
    thresholdIn?: number;
  };
  forecast: {
    /** Sum of estimated snow (inches) over the next 48 hours. */
    snowInchesNext48h: number;
    /** Highest forecast high temperature (°F) in the next 48 hours. */
    maxHighTemp48h: number;
  };
  nwsGrid?: {
    skyCoverAvg: number;        // %
    windGustMax: number;        // mph
    windChillAvg: number;       // °F
    snowLevelAvg: number;       // ft
    resortElevBase: number;     // ft
    iceAccumulationMax: number; // inches
    probOfPrecipMax: number;    // %
  } | null;
  /** Recent user-submitted conditions reports (last 24h, unflagged). */
  userReports?: UserConditionReport[];
}

// ── Outputs ──────────────────────────────────────────────────

export type SnowTrend = "rising" | "falling" | "stable";
export type SnowOutlook = "more_snow" | "stable" | "warming" | "melt_risk";

export interface ConditionsOutput {
  condRating: ConditionRating;
  pctOfNormal: number | null;
  trend7d: SnowTrend;
  outlook: SnowOutlook;
  outlookLabel: string;
  tags: string[];
  narrative: string;
}

// ── Thresholds (tunable) ─────────────────────────────────────

export const RATING_THRESHOLDS = {
  great: { newSnow24h: 6, newSnow48h: 12 },
  // `good.pctOfNormal` has not been read by the rating since #68 (GOOD needs
  // new snow on a `good.minDepth` base). It stays as the Snow Score's 100 %
  // anchor (lib/score.ts DEPTH_PCT_ANCHORS): changing it moves scores, not
  // ratings.
  good:  { newSnow24h: 2, pctOfNormal: 100, minDepth: 24 },
  // An early-season pack this deep rates FAIR on 2in+ of fresh snow alone,
  // below `fair.minDepth` (the no-fresh-snow FAIR floor) but deep enough that
  // a warm spike on a dusting cannot read as skiable.
  fair:  { pctOfNormal: 70, minDepth: 20, earlySeasonMinDepth: 12 },
} as const;

/**
 * The rating rule in words: one clause per tier, in the order
 * computeSnotelRating runs its tests (first match wins). Built from
 * RATING_THRESHOLDS so /methodology cannot drift from the code again; it
 * renders these four clauses, and lib/conditions-engine.test.ts pins each one
 * against computeSnotelRating at its boundaries. A change to the rule's shape
 * (not just a number) must change the wording here in the same commit.
 */
export const RATING_RULE_COPY = {
  great:
    `at least ${RATING_THRESHOLDS.great.newSnow24h} inches of new snow in 24 hours, ` +
    `or at least ${RATING_THRESHOLDS.great.newSnow48h} in 48 hours, whatever the base`,
  good:
    `at least ${RATING_THRESHOLDS.good.newSnow24h} inches of new snow in 24 hours ` +
    `on a base of ${RATING_THRESHOLDS.good.minDepth} inches or more`,
  fair:
    `at least ${RATING_THRESHOLDS.good.newSnow24h} inches of new snow in 24 hours ` +
    `on a base of ${RATING_THRESHOLDS.fair.earlySeasonMinDepth} inches or more (or with no depth reading); failing that, ` +
    `a base of ${RATING_THRESHOLDS.fair.minDepth} inches or more, unless the station's snowpack ` +
    `is below ${RATING_THRESHOLDS.fair.pctOfNormal}% of normal for the date`,
  poor:
    `everything else, including new snow short of the Great amounts ` +
    `on a base thinner than ${RATING_THRESHOLDS.fair.earlySeasonMinDepth} inches`,
} as const;

/**
 * The same rule as one compact sentence for API documentation (the
 * `snow.rating` schema description), built from the same constants.
 */
export const RATING_RULE_SUMMARY =
  `first match wins: great = new snow ≥ ${RATING_THRESHOLDS.great.newSnow24h} in in 24 h ` +
  `or ≥ ${RATING_THRESHOLDS.great.newSnow48h} in in 48 h; ` +
  `good = ≥ ${RATING_THRESHOLDS.good.newSnow24h} in in 24 h on a base ≥ ${RATING_THRESHOLDS.good.minDepth} in; ` +
  `fair = ≥ ${RATING_THRESHOLDS.good.newSnow24h} in in 24 h on a base ≥ ${RATING_THRESHOLDS.fair.earlySeasonMinDepth} in ` +
  `(or with no depth reading), or a base ≥ ${RATING_THRESHOLDS.fair.minDepth} in unless the station is below ` +
  `${RATING_THRESHOLDS.fair.pctOfNormal} % of normal (no percentage to check: depth alone); else poor`;

const TREND_THRESHOLD_IN = 0.5;  // SWE change in inches
const SNOW_FORECAST_THRESHOLD = 3; // inches for "more_snow"
const WARM_TEMP_THRESHOLD = 40;    // °F for warming/melt

// ── Percent of Normal ────────────────────────────────────────

export function computePctOfNormal(
  currentSweIn: number | null,
  medianSweIn: number | null,
): number | null {
  if (currentSweIn == null || medianSweIn == null || medianSweIn <= 0) {
    return null;
  }
  return Math.round((currentSweIn / medianSweIn) * 100);
}

// ── Trend ────────────────────────────────────────────────────

export function computeTrend(
  sweValues: (number | null)[],
  thresholdIn: number = TREND_THRESHOLD_IN,
): SnowTrend {
  // Need at least 3 days of data to determine a trend
  const valid = sweValues.filter((v): v is number => v != null);
  if (valid.length < 3) return "stable";

  const oldest = valid[0];
  const newest = valid[valid.length - 1];
  const delta = newest - oldest;

  if (delta > thresholdIn) return "rising";
  if (delta < -thresholdIn) return "falling";
  return "stable";
}

// ── Outlook ──────────────────────────────────────────────────

export function computeOutlook(
  trend: SnowTrend,
  snowInchesNext48h: number,
  maxHighTemp48h: number,
): { outlook: SnowOutlook; outlookLabel: string } {
  // Evaluated top-to-bottom, first match wins
  if (snowInchesNext48h >= SNOW_FORECAST_THRESHOLD) {
    return {
      outlook: "more_snow",
      outlookLabel: `More snow expected — ${snowInchesNext48h}" in the forecast`,
    };
  }

  if (trend === "falling" && maxHighTemp48h >= WARM_TEMP_THRESHOLD) {
    return {
      outlook: "melt_risk",
      outlookLabel: `Warming trend — highs near ${maxHighTemp48h}°F, base may soften`,
    };
  }

  if (maxHighTemp48h >= WARM_TEMP_THRESHOLD) {
    return {
      outlook: "warming",
      outlookLabel: `Mild temps ahead — highs near ${maxHighTemp48h}°F`,
    };
  }

  return {
    outlook: "stable",
    outlookLabel: "Steady conditions expected",
  };
}

// ── User Conditions Score ────────────────────────────────────

// These four maps are the single source of truth for how a user-submitted
// vocabulary value scores. Anything that needs a per-dimension number — the
// blend below, or the pipeline's user-reports fetcher — must derive it from
// these rather than restating the numbers. Each map has its own scale, so
// divide by the matching *_SCORE_MAX to normalize to 0–1.
export const SNOW_QUALITY_SCORES: Record<UserSnowQuality, number> = {
  powder: 4, packed: 3, crud: 2, ice: 1, spring: 2,
};
export const VISIBILITY_SCORES: Record<UserVisibility, number> = {
  clear: 3, foggy: 2, whiteout: 1,
};
export const WIND_SCORES: Record<UserWind, number> = {
  calm: 3, breezy: 2, gusty: 1, high: 0,
};
export const TRAIL_SCORES: Record<UserTrailConditions, number> = {
  groomed: 3, ungroomed: 2, moguls: 2, variable: 1,
};

export const SNOW_QUALITY_SCORE_MAX = 4;
export const VISIBILITY_SCORE_MAX = 3;
export const WIND_SCORE_MAX = 3;
export const TRAIL_SCORE_MAX = 3;

/** Midpoint of a 0–1 normalized scale, used when a value is off-vocabulary. */
const NORMALIZED_FALLBACK = 0.5;

function normalize<K extends string>(
  scores: Record<K, number>,
  max: number,
  value: K | string | null | undefined,
): number {
  const raw = (scores as Record<string, number | undefined>)[value as string];
  return raw == null ? NORMALIZED_FALLBACK : raw / max;
}

/** Visibility as a 0–1 score derived from VISIBILITY_SCORES. */
export function normalizeVisibility(v: UserVisibility | string | null | undefined): number {
  return normalize(VISIBILITY_SCORES, VISIBILITY_SCORE_MAX, v);
}

/** Wind as a 0–1 score derived from WIND_SCORES. */
export function normalizeWind(w: UserWind | string | null | undefined): number {
  return normalize(WIND_SCORES, WIND_SCORE_MAX, w);
}

/** Snow quality as a 0–1 score derived from SNOW_QUALITY_SCORES. */
export function normalizeSnowQuality(q: UserSnowQuality | string | null | undefined): number {
  return normalize(SNOW_QUALITY_SCORES, SNOW_QUALITY_SCORE_MAX, q);
}

/** Trail conditions as a 0–1 score derived from TRAIL_SCORES. */
export function normalizeTrailConditions(t: UserTrailConditions | string | null | undefined): number {
  return normalize(TRAIL_SCORES, TRAIL_SCORE_MAX, t);
}

/**
 * Aggregate user reports into a normalized 0–1 quality score.
 * Snow quality is weighted most heavily (40%), with visibility (20%),
 * wind (20%), and trail conditions (20%) splitting the remainder.
 * Returns null if no reports are available. Off-vocabulary values fall back
 * to the midpoint of their scale rather than poisoning the average with NaN.
 */
export function computeUserScore(reports: UserConditionReport[]): number | null {
  if (reports.length === 0) return null;

  let totalScore = 0;
  for (const r of reports) {
    const snowNorm = normalizeSnowQuality(r.snow_quality);       // 0–1
    const visNorm = normalizeVisibility(r.visibility);           // 0–1
    const windNorm = normalizeWind(r.wind);                      // 0–1
    const trailNorm = normalizeTrailConditions(r.trail_conditions); // 0–1
    totalScore += snowNorm * 0.4 + visNorm * 0.2 + windNorm * 0.2 + trailNorm * 0.2;
  }
  return totalScore / reports.length;
}

// ── Condition Rating ─────────────────────────────────────────

// Rating order for numeric blending
const RATING_ORDER: ConditionRating[] = ["poor", "fair", "good", "great"];

function ratingToIndex(r: ConditionRating): number {
  return RATING_ORDER.indexOf(r);
}

function indexToRating(i: number): ConditionRating {
  return RATING_ORDER[Math.max(0, Math.min(3, Math.round(i)))];
}

/**
 * Sensor/model rating from new snow, snow depth and % of normal: called by
 * snotel-sync with station values and by model-sync with model estimates
 * (always a null % of normal). RATING_RULE_COPY states it in words.
 */
export function computeSnotelRating(
  newSnow24h: number,
  newSnow48h: number,
  snowDepthIn: number | null,
  pctOfNormal: number | null,
): ConditionRating {
  const t = RATING_THRESHOLDS;

  if (newSnow24h >= t.great.newSnow24h || newSnow48h >= t.great.newSnow48h) return "great";
  // A fresh-snow spike is not a usable base: GOOD requires at least 24in
  // of settled base depth as well as 2in of recent snow. This keeps warm,
  // thin conditions (for example 74°F with a 2in base) from reading as GOOD.
  if (newSnow24h >= t.good.newSnow24h && snowDepthIn != null && snowDepthIn >= t.good.minDepth) return "good";
  // Unknown depth or an early-season pack (fair.earlySeasonMinDepth up to the
  // fair.minDepth base floor) cannot qualify for GOOD, but 2in+ of fresh snow
  // is still evidence for FAIR. Thinner bases stay POOR to guard against
  // warm spikes.
  if ((snowDepthIn == null || snowDepthIn >= t.fair.earlySeasonMinDepth) && newSnow24h >= t.good.newSnow24h) return "fair";
  if (snowDepthIn != null && snowDepthIn >= t.fair.minDepth && (pctOfNormal == null || pctOfNormal >= t.fair.pctOfNormal)) return "fair";

  return "poor";
}

/**
 * Compute the final condition rating by blending SNOTEL data with user reports.
 * SNOTEL provides the base rating (always present). If user reports exist
 * (minimum 2 for signal quality), they can shift the rating by up to ±1 tier.
 *
 * Weights: SNOTEL 70%, user reports 30% (when available).
 */
export function computeConditionRating(
  newSnow24h: number,
  newSnow48h: number,
  snowDepthIn: number | null,
  pctOfNormal: number | null,
  userReports?: UserConditionReport[],
): ConditionRating {
  const snotelRating = computeSnotelRating(newSnow24h, newSnow48h, snowDepthIn, pctOfNormal);

  // Need at least 2 user reports to incorporate user signal
  const userScore = (userReports && userReports.length >= 2)
    ? computeUserScore(userReports)
    : null;

  if (userScore == null) return snotelRating;

  // Convert user score (0–1) to rating index (0–3)
  const userRatingIdx = userScore * 3;
  const snotelIdx = ratingToIndex(snotelRating);

  // Blend: 70% SNOTEL + 30% user, clamped to ±1 tier from SNOTEL
  const blended = snotelIdx * 0.7 + userRatingIdx * 0.3;
  const clamped = Math.max(snotelIdx - 1, Math.min(snotelIdx + 1, blended));

  return indexToRating(clamped);
}

// ── Which clause fired ───────────────────────────────────────

/**
 * The clause of computeSnotelRating behind a stored rating, published as
 * `snow.ratingBasis` so a reader can tell a Fair earned on new snow from a
 * Fair that rests on base depth with no percent of normal to check
 * (`base_no_normal`: every weather-model resort, and a station with no SWE
 * reading or no median for the date). The names are a public API enum:
 * additive only.
 */
export const RATING_BASES = [
  "new_snow",               // great: the 24 h or 48 h new-snow line
  "new_snow_on_base",       // good: new snow on a base of good.minDepth or more
  "new_snow_on_thin_base",  // fair: new snow on a thinner base, or with no depth reading
  "base_above_normal_line", // fair: base of fair.minDepth or more, station at or above fair.pctOfNormal
  "base_no_normal",         // fair: base of fair.minDepth or more, no percent of normal to check
  "base_below_normal_line", // poor: base of fair.minDepth or more, vetoed by a station below fair.pctOfNormal
  "thin_base",              // poor: everything else
  "adjusted",               // the stored rating is not what the rule gives on the stored numbers
] as const;

export type RatingBasis = (typeof RATING_BASES)[number];

export interface RatingBasisInput {
  newSnow24h: number | null;
  newSnow48h: number | null;
  snowDepthIn: number | null;
  /** The stored percent of normal the rating read, not the publishable one (lib/resort-copy.ts). */
  pctOfNormal: number | null;
  /** The rating being explained; null when the resort has none. */
  rating: ConditionRating | null;
}

/**
 * Name the clause that produced `rating` from the stored numbers. Pure and
 * read-only: it re-runs computeSnotelRating and never changes a rating.
 * `adjusted` means the rule gives a different tier on these numbers, which
 * happens when on-mountain reports moved the rating a tier, or when a model
 * report was rated on tenth-of-an-inch values and stored as whole inches.
 * Null when there is no rating to explain.
 */
export function explainRating(input: RatingBasisInput): RatingBasis | null {
  if (input.rating == null) return null;
  const t = RATING_THRESHOLDS;
  const new24 = input.newSnow24h ?? 0;
  const new48 = input.newSnow48h ?? 0;
  const depth = input.snowDepthIn;
  const pct = input.pctOfNormal;

  const ruled = computeSnotelRating(new24, new48, depth, pct);
  if (ruled !== input.rating) return "adjusted";

  switch (ruled) {
    case "great":
      return "new_snow";
    case "good":
      return "new_snow_on_base";
    case "fair":
      // With new snow the fresh-snow clause fired first; without it only the base-only clause can have.
      if (new24 >= t.good.newSnow24h) return "new_snow_on_thin_base";
      return pct == null ? "base_no_normal" : "base_above_normal_line";
    default:
      // A base this deep is only Poor when the percent-of-normal veto applied.
      return depth != null && depth >= t.fair.minDepth && pct != null && pct < t.fair.pctOfNormal
        ? "base_below_normal_line"
        : "thin_base";
  }
}

/**
 * One phrase per basis for API documentation (the RatingBasis schema
 * description), built from RATING_THRESHOLDS like RATING_RULE_SUMMARY so the
 * published enum cannot drift from the rule.
 */
export const RATING_BASIS_COPY: Record<RatingBasis, string> = {
  new_snow:
    `great, on the ${RATING_THRESHOLDS.great.newSnow24h} in in 24 h or ${RATING_THRESHOLDS.great.newSnow48h} in in 48 h new-snow line`,
  new_snow_on_base:
    `good, new snow on a base of ${RATING_THRESHOLDS.good.minDepth} in or more`,
  new_snow_on_thin_base:
    `fair, new snow on a base of ${RATING_THRESHOLDS.fair.earlySeasonMinDepth} in or more but under ${RATING_THRESHOLDS.good.minDepth} in, or with no depth reading`,
  base_above_normal_line:
    `fair, a base of ${RATING_THRESHOLDS.fair.minDepth} in or more at a station at or above ${RATING_THRESHOLDS.fair.pctOfNormal} % of normal`,
  base_no_normal:
    `fair, a base of ${RATING_THRESHOLDS.fair.minDepth} in or more with no percent of normal to check`,
  base_below_normal_line:
    `poor, a base of ${RATING_THRESHOLDS.fair.minDepth} in or more at a station below ${RATING_THRESHOLDS.fair.pctOfNormal} % of normal`,
  thin_base:
    "poor, everything else",
  adjusted:
    "the rating is not what the rule gives on the published numbers, for example because on-mountain reports moved it a tier " +
    "or an `open_meteo` report was rated before its values were rounded to whole inches",
};

/**
 * The one line the resort overview prints under its snow strip for the two
 * bases a reader could not guess from the numbers on the page. Every other
 * basis prints nothing.
 */
export const RATING_BASIS_NOTE: Partial<Record<RatingBasis, string>> = {
  base_no_normal:
    "Conditions rating: Fair on base depth alone, with no percent of normal to check it against.",
  base_below_normal_line:
    `Conditions rating: Poor despite the base, because the station is under ${RATING_THRESHOLDS.fair.pctOfNormal}% of normal.`,
};

// ── Tags & Narrative Synthesis ───────────────────────────────

export function synthesizeGridData(input: ConditionsInput): { tags: string[], narrative: string } {
  const tags: string[] = [];
  const narrativeParts: string[] = [];

  const { current, nwsGrid } = input;

  if (current.newSnow24h >= 4) {
    tags.push("Powder Day");
    narrativeParts.push(`Fresh powder (${current.newSnow24h}")`);
  }

  if (nwsGrid) {
    if (nwsGrid.skyCoverAvg < 30 && nwsGrid.probOfPrecipMax < 20) {
      tags.push("Bluebird");
      narrativeParts.push("clear bluebird skies");
    } else if (nwsGrid.skyCoverAvg > 80) {
      tags.push("Flat Light");
      narrativeParts.push("heavy overcast and flat light");
    }

    if (nwsGrid.windGustMax > 35) {
      tags.push("Wind Hold Risk");
      narrativeParts.push(`high winds up to ${Math.round(nwsGrid.windGustMax)}mph posing a lift hold risk`);
    } else if (nwsGrid.windGustMax > 20) {
      narrativeParts.push("breezy conditions");
    }

    if (nwsGrid.windChillAvg < 5) {
      tags.push("Bundle Up");
      narrativeParts.push("bitterly cold wind chills");
    } else if (nwsGrid.windChillAvg > 45 && (current.snowDepthIn ?? 0) > 10) {
      tags.push("Spring Skiing");
      narrativeParts.push("warm spring-like temperatures");
    }

    if (nwsGrid.iceAccumulationMax > 0.05) {
      tags.push("Icy");
      narrativeParts.push("potential for icy surface conditions");
    }

    // Rain vs Snow check based on elevation
    if (nwsGrid.probOfPrecipMax > 40 && nwsGrid.snowLevelAvg > (nwsGrid.resortElevBase + 500)) {
      tags.push("Rain at Base");
      narrativeParts.push(`rain mixed in at the base (snow level around ${Math.round(nwsGrid.snowLevelAvg)}ft)`);
    }
  }

  if (tags.length === 0) tags.push("Standard Conditions");

  let narrative = "";
  if (narrativeParts.length > 0) {
    // Join the first two or three parts into a flowing sentence
    if (narrativeParts.length === 1) {
      narrative = `Expect ${narrativeParts[0]} today.`;
    } else if (narrativeParts.length === 2) {
      narrative = `Expect ${narrativeParts[0]} alongside ${narrativeParts[1]}.`;
    } else {
      narrative = `Expect ${narrativeParts[0]}, ${narrativeParts[1]}, and ${narrativeParts[2]}.`;
    }
    // Capitalize first letter
    narrative = narrative.charAt(0).toUpperCase() + narrative.slice(1);
  } else {
    narrative = "Standard mountain conditions expected today.";
  }

  return { tags, narrative };
}

// ── Main Entry Point ─────────────────────────────────────────

export function computeConditions(input: ConditionsInput): ConditionsOutput {
  const pctOfNormal = computePctOfNormal(
    input.current.sweIn,
    input.normals.medianSweIn,
  );

  const trend7d = computeTrend(input.history7d.sweValues, input.history7d.thresholdIn);

  const { outlook, outlookLabel } = computeOutlook(
    trend7d,
    input.forecast.snowInchesNext48h,
    input.forecast.maxHighTemp48h,
  );

  const condRating = computeConditionRating(
    input.current.newSnow24h,
    input.current.newSnow48h,
    input.current.snowDepthIn,
    pctOfNormal,
    input.userReports,
  );

  const { tags, narrative } = synthesizeGridData(input);

  return { condRating, pctOfNormal, trend7d, outlook, outlookLabel, tags, narrative };
}
