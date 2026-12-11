/**
 * Which resorts may head the homepage "Best right now" strip.
 *
 * Pure: the strip (components/browse/BrowsePage.tsx FeaturedRow) and the dated
 * leaders sentence above it (app/page.tsx, through featuredLeaders) both come
 * from here, so the names in the sentence are the names on the cards.
 *
 * The gate exists because the strip sends the most traffic to four pages. A
 * resort is a candidate only when
 *   - it has a snow report and a condition rating,
 *   - it is in season for its hemisphere (lib/map-utils isOffSeason),
 *   - it has at least MIN_FEATURED_CAMS active resort cams. `ResortWithData.cams`
 *     holds active rows only (lib/supabase getAllResorts), so a cam the health
 *     check auto-disabled is already absent; DOT road cams (kind "approach")
 *     do not count, they show the highway, not the mountain, and
 *   - its Snow Score did not count a mountain that is not open: pre-season, or
 *     closed for the season. The light score index carries that status
 *     (lib/headline-score-rows.ts), so the strip and its sentence never lead
 *     with a resort nobody can ski today. Same idea as the powder ticker.
 *
 * No other operating status is part of the gate: a day-scale one (closed
 * today) can be stale by the next morning's page, and this module adds no query.
 */

import { headlineBasis, headlineRating, type HeadlineScoreInput } from "@/lib/headline-rating";
import { isOffSeason } from "@/lib/map-utils";
import type { ScoreLeader } from "@/lib/quotable";
import type { ResortWithData } from "@/lib/types";

export const MIN_FEATURED_CAMS = 2;
export const FEATURED_LIMIT = 4;
/** How many resorts the sentence names when the strip itself shows none. */
const FALLBACK_LEADERS = 3;

const CONDITION_ORDER: Record<string, number> = { great: 0, good: 1, fair: 2, poor: 3 };

type FeaturedResort = Pick<ResortWithData, "id" | "lat" | "cond_rating" | "snow_report" | "cams">;

/**
 * Today's score per resort id. The ranking reads the number and the word, the
 * gate reads the status the score counted, the sentence reads the day. The
 * light index a page loads (HeadlineScoreIndex) fits.
 */
export type FeaturedScoreIndex = Readonly<Record<string, Pick<HeadlineScoreInput, "score" | "rating" | "status" | "date"> | undefined>>;

/** Active resort cams, road cams excluded. */
export function featuredCamCount(resort: Pick<ResortWithData, "cams">): number {
  return (resort.cams ?? []).filter((c) => c.is_active && c.kind !== "approach").length;
}

/**
 * Whether a resort may be on the strip. `score` is the resort's entry in the
 * score index, when there is one: a score that counted pre-season or closed
 * for the season (the only two statuses the index carries) rules it out.
 */
export function isFeaturedCandidate(resort: FeaturedResort, now: Date, score?: Pick<HeadlineScoreInput, "status"> | null): boolean {
  if (!resort.snow_report || !resort.cond_rating) return false;
  // In-season only: a stale "great" on a summer-closed resort shouldn't
  // headline the strip (matches the map's off-season treatment).
  if (isOffSeason(resort.lat, now)) return false;
  // Not open by the score's own count, whatever its number says.
  if (score?.status != null) return false;
  return featuredCamCount(resort) >= MIN_FEATURED_CAMS;
}

/**
 * The strip's resorts, best first, at most `limit`. Once any resort has a
 * score the order is today's Snow Score, as the chip prints it (a resort
 * without one sorts last), otherwise the condition rating; new snow in 24 h
 * breaks ties either way.
 * Returns [] when none of the picks is better than "poor" (by score) or at
 * least "good" (by rating): an all-poor strip says nothing.
 */
export function pickFeatured<T extends FeaturedResort>(
  resorts: readonly T[],
  scores: FeaturedScoreIndex | null | undefined,
  now: Date,
  limit: number = FEATURED_LIMIT,
): T[] {
  const candidates = resorts.filter((r) => isFeaturedCandidate(r, now, scores?.[r.id]));
  const newSnow = (r: T) => r.snow_report?.new_snow_24h ?? 0;
  if (headlineBasis(scores) === "score") {
    const scored = (r: T) => {
      const headline = headlineRating(r, scores?.[r.id]);
      return headline?.kind === "score" ? headline : null;
    };
    const points = (r: T) => scored(r)?.score ?? -1;
    const sorted = [...candidates].sort((a, b) => points(b) - points(a) || newSnow(b) - newSnow(a)).slice(0, limit);
    return sorted.some((r) => (scored(r)?.rating ?? "poor") !== "poor") ? sorted : [];
  }
  const sorted = [...candidates]
    .sort((a, b) => (CONDITION_ORDER[a.cond_rating] ?? 99) - (CONDITION_ORDER[b.cond_rating] ?? 99) || newSnow(b) - newSnow(a))
    .slice(0, limit);
  return sorted.some((r) => r.cond_rating === "great" || r.cond_rating === "good") ? sorted : [];
}

/**
 * The resorts the strip's dated sentence names, best first: the scored resorts
 * on the cards, in the cards' order, each with the number its chip prints
 * (both go through headlineRating). When the strip shows nothing (every pick
 * rated poor) it is the top-scored candidates instead, ties by name, so the
 * sentence still never names a resort the gate keeps off the strip.
 */
export function featuredLeaders<T extends FeaturedResort & Pick<ResortWithData, "name" | "slug">>(
  resorts: readonly T[],
  scores: FeaturedScoreIndex | null | undefined,
  now: Date,
  limit: number = FEATURED_LIMIT,
): ScoreLeader[] {
  const leader = (resort: T): ScoreLeader[] => {
    const headline = headlineRating(resort, scores?.[resort.id]);
    return headline?.kind === "score" && headline.date ? [{ name: resort.name, slug: resort.slug, score: headline.score, date: headline.date }] : [];
  };
  const shown = pickFeatured(resorts, scores, now, limit);
  if (shown.length) return shown.flatMap(leader);
  return resorts
    .filter((r) => isFeaturedCandidate(r, now, scores?.[r.id]))
    .flatMap(leader)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, "en"))
    .slice(0, FALLBACK_LEADERS);
}
