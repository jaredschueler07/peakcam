// ─────────────────────────────────────────────────────────────
// The headline rating in agent text: the markdown alternates
// (markdown-page.ts), the internal tools' text (markdown.ts, lib/mcp/tools.ts)
// and the answer endpoint (lib/ask/answer.ts).
//
// Pure functions over the wire object `headline` (schema.ts), which
// serialize.ts builds with the helper the site's chips use. Nothing here
// decides which rating leads; these are only the words around that decision,
// with both systems' names taken from lib/rating-labels.ts.
// ─────────────────────────────────────────────────────────────

import { RATING_POOR_REASON, type ConditionsContract } from "@/lib/conditions-contract";
import { formatOpeningDate } from "@/lib/openings";
import { CONDITIONS_RATING_LABEL, SNOW_SCORE_LABEL, conditionsText, conditionsTodayText, headlineStatusText } from "@/lib/rating-labels";
import type { HeadlinePublic, ResortLightPublic, ResortPublic, ResortStatusPublic } from "./schema";

type Headline = HeadlinePublic | null | undefined;

/** The Snow Score that leads for a resort, or null when the conditions rating stands in, nothing is rated or no scores were loaded. */
export function leadingScore(headline: Headline): { score: number; rating: HeadlinePublic["rating"]; date: string | null } | null {
  return headline?.system === "snow_score" && headline.score != null ? { score: headline.score, rating: headline.rating, date: headline.date } : null;
}

/** "81 of 100 (great)". */
const scoreWords = (lead: { score: number; rating: string }): string => `${lead.score} of 100 (${lead.rating})`;

/**
 * "pre-season" or "closed for the season", the words of the site's caption,
 * for a resort between seasons; null for every other status. A score can be
 * high before a lift turns, so a Snow Score never stands without them there.
 */
export function betweenSeasonsText(status: ResortStatusPublic | null | undefined): string | null {
  return status === "PRE_SEASON" || status === "OFF_SEASON" ? headlineStatusText(status).toLowerCase() : null;
}

/**
 * The opening lines of the compact tool report: the Snow Score with its day,
 * then the conditions rating under its demoted name. A resort with no usable
 * score gets the fallback line; empty when there is nothing to say (no scores
 * loaded, or no snow report behind the rating).
 */
export function headlineLines(resort: Pick<ResortPublic, "headline" | "snow" | "season">): string[] {
  const lead = leadingScore(resort.headline);
  if (!lead) {
    const fallback = conditionsLeadLine(resort);
    return fallback ? [fallback] : [];
  }
  const between = betweenSeasonsText(resort.season.operatingStatus);
  const lines = [`${SNOW_SCORE_LABEL}: ${scoreWords(lead)}${lead.date ? `, as of ${lead.date}` : ""}${between ? `; the resort is ${between}` : ""}. The rating peakcam.io leads with.`];
  if (resort.snow?.rating) lines.push(`${conditionsTodayText(resort.snow.rating)}. From today's snow report alone.`);
  return lines;
}

/**
 * The line that stands where the Snow Score line would when the conditions
 * rating is the headline. Only with a snow report: the resort column behind
 * the rating has a default value, so without a report it rates nothing.
 */
export function conditionsLeadLine(resort: Pick<ResortPublic, "headline" | "snow">): string | null {
  return resort.headline?.system === "conditions" && resort.snow?.rating ? `No usable ${SNOW_SCORE_LABEL} today, so the conditions rating leads: ${resort.snow.rating}.` : null;
}

/** The conditions rating as a clause: "Conditions today: Fair" beside a Snow Score, "Conditions rating: fair" where it stands alone. */
export function conditionsClause(rating: string, headline: Headline): string {
  return leadingScore(headline) ? conditionsTodayText(rating) : `${CONDITIONS_RATING_LABEL}: ${rating}`;
}

/** The headline on one row of a list: "Snow Score 81 (great, 2026-12-09)", with "pre-season" after it where that is so, or "Conditions: Fair"; null when the row has neither a usable score nor a snow report. */
export function headlineRowText(row: Pick<ResortLightPublic, "headline" | "snow" | "operatingStatus">): string | null {
  const lead = leadingScore(row.headline);
  if (lead) return [scoreRowText(lead), betweenSeasonsText(row.operatingStatus)].filter(Boolean).join(", ");
  return row.headline && row.snow ? conditionsText(row.headline.rating) : null;
}

/** A score in a list line: "Snow Score 82 (great, 2026-12-09)". */
export function scoreRowText(score: { score: number; rating: string; date: string | null }): string {
  return `${SNOW_SCORE_LABEL} ${score.score} (${score.rating}${score.date ? `, ${score.date}` : ""})`;
}

/**
 * The Snow Score sentence of a single-resort answer, dated by its own day:
 * "PeakCam Snow Score: 81 of 100 (great), as of Dec 9." Null when no Snow
 * Score leads: the answer then says nothing about a rating.
 */
export function snowScoreAnswerSentence(headline: Headline, status: ResortStatusPublic | null | undefined): string | null {
  const lead = leadingScore(headline);
  if (!lead) return null;
  const day = lead.date ? `, as of ${formatOpeningDate(lead.date)}` : "";
  const between = betweenSeasonsText(status);
  return `PeakCam ${SNOW_SCORE_LABEL}: ${scoreWords(lead)}${day}${between ? `; the resort is ${between}` : ""}.`;
}

/**
 * One sentence after "Recommendable today", only where that gate and the
 * headline point different ways. `recommendableToday` reads the conditions
 * rating and never the Snow Score, so the two can contradict each other on
 * one page: withheld for a poor conditions rating beside a Good or Great
 * score, or given beside a Poor one. Null everywhere else.
 */
export function recommendationNote(contract: Pick<ConditionsContract, "recommendableToday" | "reasons">, headline: Headline): string | null {
  const lead = leadingScore(headline);
  if (!lead) return null;
  const disagrees = contract.recommendableToday
    ? lead.rating === "poor"
    : contract.reasons.includes(RATING_POOR_REASON) && (lead.rating === "good" || lead.rating === "great");
  return disagrees ? `This gate reads the conditions rating, not the ${SNOW_SCORE_LABEL}, which is ${scoreWords(lead)}.` : null;
}
