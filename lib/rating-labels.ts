// ─────────────────────────────────────────────────────────────
// The words for PeakCam's two snow-quality systems.
//
// "Conditions" is the conditions rating: resorts.cond_rating, written by the
// sync scripts from lib/conditions-engine.ts. "Snow Score" is the 0–100 score
// in resort_scores from lib/score.ts, whose word is cut at SCORE_RATING_LADDER.
// Both use great / good / fair / poor and the same chip colours, and they
// disagree on purpose on a given day (87 of 318 resorts on 2026-12-09). So a
// rating word never renders without its system's name beside it: inline
// ("Conditions: Fair"), as a caption on the chip, or under a column header or
// <dt> that says so. tests/rating-badges.test.ts scans for chips that skip this.
//
// Pure strings: no React, no clock, no data access.
// ─────────────────────────────────────────────────────────────

import type { ConditionRating } from "@/lib/types";

/** The conditions rating's name on chips, captions and column headers. */
export const CONDITIONS_LABEL = "Conditions";
/** The Snow Score's name on chips and captions. */
export const SNOW_SCORE_LABEL = "Snow Score";
/** Long form of the conditions rating, for headings and the start of a sentence. */
export const CONDITIONS_RATING_LABEL = "Conditions rating";

const WORD: Record<ConditionRating, string> = { great: "Great", good: "Good", fair: "Fair", poor: "Poor" };

/** "fair" → "Fair". A value outside the four tiers is capitalised, never thrown on. */
export function ratingWord(rating: string): string {
  return WORD[rating as ConditionRating] ?? rating.charAt(0).toUpperCase() + rating.slice(1);
}

/** The inline form: "Conditions: Fair". */
export function conditionsText(rating: string): string {
  return `${CONDITIONS_LABEL}: ${ratingWord(rating)}`;
}

/** Tooltip for a conditions chip: what the rating reads and what it is not. */
export function conditionsTitle(rating: string): string {
  return `${CONDITIONS_RATING_LABEL}: ${ratingWord(rating)}. From today's snow report (new snow, base depth, percent of normal). Separate from the 0–100 ${SNOW_SCORE_LABEL}.`;
}

/**
 * The note on the Snow Score card when the resort's conditions rating is a
 * different word from the score's: why two labels on one page can differ.
 */
export function scoreVsConditionsNote(conditionsRating: string): string {
  return `The conditions rating is ${ratingWord(conditionsRating)} today. That rating comes from today's snow report (new snow, base depth, percent of normal); the ${SNOW_SCORE_LABEL} also counts the last 7 days of snow, the 7-day forecast and whether the lifts are turning, so the two can differ.`;
}

/** Tooltip for the homepage's "The Goods" filter, which keeps great and good on the conditions rating. */
export const GOODS_FILTER_TITLE = `${CONDITIONS_RATING_LABEL} Great or Good only`;

/**
 * What "The Goods" keeps, as a sentence. A tooltip needs a hover, so this is
 * also the chip's accessible description and, after "The Goods: ", the visible
 * hint in the phone filter sheet (`GOODS_FILTER_HINT`).
 */
export const GOODS_FILTER_DESCRIPTION = "Resorts whose conditions rating is Great or Good.";

/** The filter sheet's visible line under its Conditions heading. */
export const GOODS_FILTER_HINT = `The Goods: ${GOODS_FILTER_DESCRIPTION.charAt(0).toLowerCase()}${GOODS_FILTER_DESCRIPTION.slice(1)}`;

/** Added to the homepage's result count while "The Goods" is on, so the active filter is visible at every width. */
export const GOODS_FILTER_ACTIVE = `${CONDITIONS_LABEL}: Great or Good only`;

/** Tooltip for a homepage filter chip that keeps one tier of the conditions rating. */
export function conditionFilterTitle(rating: string): string {
  return `Show resorts whose conditions rating is ${ratingWord(rating)}`;
}

/** Tooltip for a Snow Score chip: the number, its word, its day and what it is not. */
export function snowScoreTitle(score: number, rating: string, date?: string | null): string {
  return `PeakCam ${SNOW_SCORE_LABEL} ${score} of 100 (${ratingWord(rating).toLowerCase()})${date ? `, as of ${date}` : ""}. Also counts the last 7 days of snow, the 7-day forecast and lift status. Separate from the conditions rating.`;
}
