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
// The Snow Score is the headline: where a surface gives a resort one verdict
// it is the score, captioned "Snow Score" (lib/headline-rating.ts decides,
// and falls back to the conditions rating, captioned "Conditions", for a
// resort with no usable score). Beside a Snow Score the conditions rating is
// a named secondary fact with one wording, "Conditions today: Fair": plain
// text or a column headed "Conditions today", never a second chip.
//
// Pure strings: no React, no clock, no data access, and no import of
// lib/score.ts (client components import this file).
// ─────────────────────────────────────────────────────────────

import type { HeadlineKind, HeadlineRating, HeadlineStatus } from "@/lib/headline-rating";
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
 * True when a limit held the score on a day the conditions rating calls great:
 * the limit, not the score's other inputs, is the difference. Great is the one
 * tier new snow reaches on any base (RATING_RULE_COPY); good needs a deep one.
 */
export function limitExplainsGap<T>(conditionsRating: string, cap: T | null | undefined): cap is T {
  return cap != null && conditionsRating === "great";
}

/**
 * The Snow Score card's line about the other rating, on the card whenever the
 * resort is in season: what today's snow report rates on its own. When that
 * word is not the score's, the line goes on to name the rating and say why
 * two labels on one page can differ. `cap` is the limit that held the score
 * (lib/score.ts scoreCap): beside a great conditions rating it is the reason.
 */
export function scoreVsConditionsNote(conditionsRating: string, scoreRating: string, cap?: { max: number; reason: string } | null): string {
  const word = ratingWord(conditionsRating);
  if (conditionsRating === scoreRating) return `Today's snow report on its own also rates ${word}.`;
  if (limitExplainsGap(conditionsRating, cap)) {
    return `Today's snow report on its own rates ${word}. That is the conditions rating, which new snow can lift on a thin base; the ${SNOW_SCORE_LABEL} stops at ${cap.max} because ${cap.reason}`;
  }
  return `Today's snow report on its own rates ${word}. That is the conditions rating (new snow, base depth, percent of normal); the ${SNOW_SCORE_LABEL} also counts the last 7 days of snow, the 7-day forecast and whether the lifts are turning, so the two can differ.`;
}

// ── The demoted conditions rating ────────────────────────────

/** The conditions rating's name where it sits beside a Snow Score: a column header, or the start of its one line. */
export const CONDITIONS_TODAY_LABEL = "Conditions today";

/**
 * The one wording for the conditions rating as a secondary fact beside a Snow
 * Score: "Conditions today: Fair". Plain text, never a chip next to a score
 * chip. Under a column headed CONDITIONS_TODAY_LABEL the cell prints the bare
 * word (ratingWord).
 */
export function conditionsTodayText(rating: string): string {
  return `${CONDITIONS_TODAY_LABEL}: ${ratingWord(rating)}`;
}

// ── The headline verdict (lib/headline-rating.ts) ────────────

/** The caption beside a verdict chip, and the name of the system a page's filters read: "Snow Score" or "Conditions". */
export function headlineCaption(kind: HeadlineKind): string {
  return kind === "score" ? SNOW_SCORE_LABEL : CONDITIONS_LABEL;
}

const HEADLINE_STATUS_TEXT: Record<HeadlineStatus, string> = {
  PRE_SEASON: "Pre-season",
  OFF_SEASON: "Closed for the season",
};

/** The operating status a score counted, as the caption prints it: "Pre-season", "Closed for the season". */
export function headlineStatusText(status: HeadlineStatus): string {
  return HEADLINE_STATUS_TEXT[status];
}

/**
 * The whole caption for one verdict as one string: "Snow Score", "Conditions",
 * or "Snow Score · Pre-season" when the score counted a mountain that is not
 * open. HeadlineBadge prints the same words (the status on its own line); a
 * surface that cannot use the badge (an image, a table) calls this so the
 * status is never left off.
 */
export function headlineCaptionWithStatus(headline: HeadlineRating): string {
  const caption = headlineCaption(headline.kind);
  return headline.kind === "score" && headline.status ? `${caption} · ${headlineStatusText(headline.status)}` : caption;
}

// ── Rating filters and the "best" sort ───────────────────────
// A page's rating filters read the headline verdict: the Snow Score once any
// resort has one, the conditions rating when the score index is missing or
// empty (headlineBasis). The copy takes that basis so it stays true in the
// fallback state. The conditions-basis strings are the pre-headline text.

/**
 * The Snow Score at which "Good" starts: lib/score.ts SCORE_RATING_LADDER.good.
 * A literal because this file must not import lib/score.ts;
 * lib/rating-labels.test.ts fails if the two drift apart.
 */
export const SNOW_SCORE_GOOD_MIN = 55;

/** Tooltip for "The Goods", which keeps great and good on the page's headline rating. */
export function goodsFilterTitle(kind: HeadlineKind): string {
  return `${kind === "score" ? SNOW_SCORE_LABEL : CONDITIONS_RATING_LABEL} Great or Good only`;
}

/**
 * What "The Goods" keeps, as a sentence. A tooltip needs a hover, so this is
 * also the chip's accessible description and, after "The Goods: ", the visible
 * hint in the phone filter sheet (goodsFilterHint).
 */
export function goodsFilterDescription(kind: HeadlineKind): string {
  return kind === "score"
    ? `Resorts whose ${SNOW_SCORE_LABEL} is Great or Good (${SNOW_SCORE_GOOD_MIN} or higher).`
    : "Resorts whose conditions rating is Great or Good.";
}

/** The filter sheet's visible line under its rating heading. */
export function goodsFilterHint(kind: HeadlineKind): string {
  const description = goodsFilterDescription(kind);
  return `The Goods: ${description.charAt(0).toLowerCase()}${description.slice(1)}`;
}

/** Added to the homepage's result count while "The Goods" is on, so the active filter is visible at every width. */
export function goodsFilterActive(kind: HeadlineKind): string {
  return `${headlineCaption(kind)}: Great or Good only`;
}

/** Tooltip for a filter chip that keeps one tier of the page's headline rating. */
export function ratingFilterTitle(rating: string, kind: HeadlineKind): string {
  return `Show resorts whose ${kind === "score" ? SNOW_SCORE_LABEL : "conditions rating"} is ${ratingWord(rating)}`;
}

/** The chip that clears the rating filter: "Condition" is the other system's name once the filters read the score. */
export function anyRatingFilterLabel(kind: HeadlineKind): string {
  return kind === "score" ? "Any Score" : "Any Condition";
}

/** Tooltip for the "Best" sort: what it puts first. */
export function bestSortTitle(kind: HeadlineKind): string {
  return kind === "score" ? `Highest ${SNOW_SCORE_LABEL} first` : "Best conditions rating first";
}

/** The one line a page shows near its filters when the score index is unreadable or empty and every verdict is the fallback. */
export const SNOW_SCORES_UNAVAILABLE_NOTICE = `${SNOW_SCORE_LABEL}s are unavailable right now; showing today's conditions rating.`;

/** Tooltip for a Snow Score chip: the number, its word, its day and what it is not. */
export function snowScoreTitle(score: number, rating: string, date?: string | null): string {
  return `PeakCam ${SNOW_SCORE_LABEL} ${score} of 100 (${ratingWord(rating).toLowerCase()})${date ? `, as of ${date}` : ""}. Also counts the last 7 days of snow, the 7-day forecast and lift status. Separate from the conditions rating.`;
}

/**
 * Tooltip for a verdict chip: the Snow Score's tooltip, or the conditions
 * rating's for the fallback. `conditionsRating` adds the secondary fact to a
 * score tooltip, which is where a card with one chip keeps the other word.
 */
export function headlineTitle(headline: HeadlineRating, conditionsRating?: string | null): string {
  if (headline.kind === "conditions") return conditionsTitle(headline.rating);
  const title = snowScoreTitle(headline.score, headline.rating, headline.date);
  return conditionsRating ? `${title} Conditions rating from today's snow report: ${ratingWord(conditionsRating)}.` : title;
}
