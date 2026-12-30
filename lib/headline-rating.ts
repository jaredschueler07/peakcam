// ─────────────────────────────────────────────────────────────
// The headline verdict: the one rating a surface shows for a resort.
//
// PeakCam has two ratings on the same four words (lib/rating-labels.ts). The
// Snow Score leads: wherever a surface gives a mountain ONE verdict (a card
// chip, a marker colour, a rating filter, a "best" sort) it is the resort's
// Snow Score, and the conditions rating is the labelled fallback for a resort
// with no usable score. Every surface asks this module, so they all agree.
//
// "Usable" means "came out of the score index": getLatestScoresIndex() cuts
// at 3 days on the server and lib/headline-scores.ts drops a row scored with
// no snow report. There is no clock here (a client component that worked out
// an age from `new Date()` could disagree with the server's HTML), and
// off-season is not decided here: every surface keeps its own off-season
// branch, which wins over any verdict.
//
// Client-safe: a type from lib/types and nothing else. lib/score.ts must not
// be imported here; it pulls the conditions engine and the snow-history
// tables into the browser bundle, and the score's word is already on the row.
// ─────────────────────────────────────────────────────────────

import type { ConditionRating } from "@/lib/types";

/** The operating statuses a score can have counted that get a caption beside the verdict. */
export type HeadlineStatus = "PRE_SEASON" | "OFF_SEASON";

/**
 * What a verdict needs from a score. The entries of a HeadlineScoreIndex, the
 * API's `score` object (ScoreLightPublic) and a `{ score, rating }` pair all fit.
 */
export interface HeadlineScoreInput {
  score: number;
  rating: string;
  date?: string | null;
  status?: HeadlineStatus | null;
}

export type HeadlineRating =
  | { kind: "score"; rating: ConditionRating; score: number; date: string | null; status: HeadlineStatus | null }
  | { kind: "conditions"; rating: ConditionRating };

/** Which system a verdict came from. */
export type HeadlineKind = HeadlineRating["kind"];

/** Light scores keyed by resort id: what a page hands its client component (built by lib/headline-scores.ts). */
export type HeadlineScoreIndex = Readonly<Record<string, HeadlineScoreInput>>;

const TIER_RANK: Record<ConditionRating, number> = { great: 0, good: 1, fair: 2, poor: 3 };

const isTier = (value: unknown): value is ConditionRating => typeof value === "string" && Object.hasOwn(TIER_RANK, value);
const isHeadlineStatus = (value: unknown): value is HeadlineStatus => value === "PRE_SEASON" || value === "OFF_SEASON";

/** Whether a light score is a verdict: a finite number with one of the four words. */
const isUsable = (score: unknown): score is HeadlineScoreInput & { rating: ConditionRating } => {
  const light = score as Partial<HeadlineScoreInput> | null | undefined;
  return light != null && typeof light.score === "number" && Number.isFinite(light.score) && isTier(light.rating);
};

/**
 * True when a stored score was computed with no snow report: its depth and its
 * recent-snow components both name "none" as their source. Such a score can
 * earn forecast and status points only (30 at most), so it would read "poor
 * snow" when it means "no data". One rule for the server pages
 * (lib/headline-score-rows.ts) and the dashboard's own read
 * (hooks/useDashboard.ts). Missing sources prove nothing: the score stands.
 */
export function scoredWithoutSnowReport(depthSource: unknown, recentSnowSource: unknown): boolean {
  return depthSource === "none" && recentSnowSource === "none";
}

/**
 * The one verdict for a resort: its Snow Score when it has a usable one, else
 * its conditions rating, else null (nothing to show: the surface prints its
 * own dash). A score that is not a finite number, or whose word is not one of
 * the four tiers, is not usable.
 */
export function headlineRating(resort: { cond_rating?: string | null; snowReadingsStale?: true }, score?: HeadlineScoreInput | null): HeadlineRating | null {
  // A stored score and its fallback rating can both use an old observation.
  if (resort.snowReadingsStale) return null;
  if (isUsable(score)) {
    return {
      kind: "score",
      rating: score.rating,
      score: Math.max(0, Math.min(100, Math.round(score.score))),
      date: typeof score.date === "string" && score.date ? score.date : null,
      status: isHeadlineStatus(score.status) ? score.status : null,
    };
  }
  return isTier(resort.cond_rating) ? { kind: "conditions", rating: resort.cond_rating } : null;
}

/** A rating filter's values; "goods" is great or good. The strings are also the homepage's analytics values. */
export type HeadlineFilter = "all" | "goods" | ConditionRating;

/** Whether a resort passes a rating filter: the verdict's word, whichever system supplied it. No verdict passes only "all". */
export function matchesHeadlineFilter(headline: HeadlineRating | null | undefined, filter: HeadlineFilter): boolean {
  if (filter === "all") return true;
  if (!headline) return false;
  return filter === "goods" ? headline.rating === "great" || headline.rating === "good" : headline.rating === filter;
}

/**
 * Sort order, best first: by tier, then inside a tier a scored resort by its
 * number ahead of an unscored one; no verdict last. Tier comes first so an
 * unscored resort sorts where the tier filters put it. 0 leaves the caller's
 * own tiebreak (new snow, name) to decide.
 */
export function compareHeadline(a: HeadlineRating | null | undefined, b: HeadlineRating | null | undefined): number {
  // Both guards keep the order total for a verdict somebody built by hand: an unknown word would make the difference NaN, which reads as "equal".
  const tier = (h: HeadlineRating | null | undefined) => (h && isTier(h.rating) ? TIER_RANK[h.rating] : 99);
  const points = (h: HeadlineRating | null | undefined) => (h?.kind === "score" && Number.isFinite(h.score) ? h.score : -1);
  return tier(a) - tier(b) || points(b) - points(a);
}

/**
 * Which system a page's rating filters, "best" sort and their copy name: the
 * Snow Score once any resort has a usable one, the conditions rating when the
 * index is missing, empty or holds nothing headlineRating() would lead with.
 */
export function headlineBasis(scores: Readonly<Record<string, unknown>> | null | undefined): HeadlineKind {
  if (!scores) return "conditions";
  for (const id in scores) {
    if (Object.hasOwn(scores, id) && isUsable(scores[id])) return "score";
  }
  return "conditions";
}

/**
 * The conditions rating's word when it is worth a line under a Snow Score
 * chip: only when the verdict is a score, the conditions rating is great or
 * good (both need new snow in the engine) and it ranks above the score's
 * word. The storm-morning case: the week-scale score has not caught up with
 * today's snow. Null otherwise, and always when the score is the higher one.
 */
export function conditionsOutranks(headline: HeadlineRating | null | undefined, condRating: string | null | undefined): ConditionRating | null {
  if (headline?.kind !== "score" || !isTier(condRating)) return null;
  if (condRating !== "great" && condRating !== "good") return null;
  return TIER_RANK[condRating] < TIER_RANK[headline.rating] ? condRating : null;
}
