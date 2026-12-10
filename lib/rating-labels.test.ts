import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { headlineRating, type HeadlineKind, type HeadlineRating } from "./headline-rating";
import {
  CONDITIONS_LABEL,
  CONDITIONS_RATING_LABEL,
  CONDITIONS_TODAY_LABEL,
  GOODS_FILTER_ACTIVE,
  GOODS_FILTER_DESCRIPTION,
  GOODS_FILTER_HINT,
  GOODS_FILTER_TITLE,
  SNOW_SCORE_GOOD_MIN,
  SNOW_SCORE_LABEL,
  SNOW_SCORES_UNAVAILABLE_NOTICE,
  anyRatingFilterLabel,
  bestSortTitle,
  conditionFilterTitle,
  conditionsText,
  conditionsTitle,
  conditionsTodayText,
  goodsFilterActive,
  goodsFilterDescription,
  goodsFilterHint,
  goodsFilterTitle,
  headlineCaption,
  headlineCaptionWithStatus,
  headlineStatusText,
  headlineTitle,
  ratingFilterTitle,
  ratingWord,
  scoreVsConditionsNote,
  snowScoreTitle,
} from "./rating-labels";
import { SCORE_RATING_LADDER, scoreRating } from "./score";

test("the two systems have exactly these names", () => {
  assert.equal(CONDITIONS_LABEL, "Conditions");
  assert.equal(SNOW_SCORE_LABEL, "Snow Score");
  assert.equal(CONDITIONS_RATING_LABEL, "Conditions rating");
});

test("ratingWord capitalises the four tiers and never throws on anything else", () => {
  assert.equal(ratingWord("great"), "Great");
  assert.equal(ratingWord("good"), "Good");
  assert.equal(ratingWord("fair"), "Fair");
  assert.equal(ratingWord("poor"), "Poor");
  assert.equal(ratingWord("epic"), "Epic");
  assert.equal(ratingWord(""), "");
});

test("the inline form puts the system name in front of the word", () => {
  assert.equal(conditionsText("fair"), "Conditions: Fair");
  assert.equal(conditionsText("great"), "Conditions: Great");
});

test("a conditions tooltip names its own system and says it is not the Snow Score", () => {
  const title = conditionsTitle("fair");
  assert.ok(title.startsWith("Conditions rating: Fair."), title);
  assert.match(title, /Separate from the 0–100 Snow Score\.$/);
  // The tooltip must not print the other system's four words.
  assert.doesNotMatch(title, /great|good|poor/i);
});

test("a Snow Score tooltip carries the number, the word and the day, and says it is not the conditions rating", () => {
  const title = snowScoreTitle(78, "great", "2026-12-08");
  assert.ok(title.startsWith("PeakCam Snow Score 78 of 100 (great), as of 2026-12-08."), title);
  assert.match(title, /Separate from the conditions rating\.$/);
  for (const noDate of [snowScoreTitle(41, "fair"), snowScoreTitle(41, "fair", null)]) {
    assert.ok(noDate.startsWith("PeakCam Snow Score 41 of 100 (fair). "), noDate);
    assert.doesNotMatch(noDate, /as of/);
  }
});

test("the filter tooltips say the chips filter on the conditions rating", () => {
  assert.equal(GOODS_FILTER_TITLE, "Conditions rating Great or Good only");
  assert.equal(conditionFilterTitle("fair"), "Show resorts whose conditions rating is Fair");
});

test("\"The Goods\" is defined in words a tooltip is not needed for, and names the conditions rating", () => {
  assert.equal(GOODS_FILTER_DESCRIPTION, "Resorts whose conditions rating is Great or Good.");
  assert.equal(GOODS_FILTER_HINT, "The Goods: resorts whose conditions rating is Great or Good.");
  assert.equal(GOODS_FILTER_ACTIVE, "Conditions: Great or Good only");
  for (const copy of [GOODS_FILTER_DESCRIPTION, GOODS_FILTER_HINT, GOODS_FILTER_ACTIVE]) {
    assert.match(copy, /conditions/i);
    assert.doesNotMatch(copy, /score|live|real-time|right now/i);
  }
});

test("the score card's note names both systems and says what the score adds", () => {
  const note = scoreVsConditionsNote("fair");
  assert.ok(note.startsWith("The conditions rating is Fair today. "), note);
  assert.match(note, /the Snow Score also counts the last 7 days of snow, the 7-day forecast and whether the lifts are turning, so the two can differ\.$/);
});

// ── The headline verdict's words ─────────────────────────────

const SCORE: HeadlineRating = { kind: "score", rating: "great", score: 81, date: "2026-12-09", status: null };
const FALLBACK: HeadlineRating = { kind: "conditions", rating: "fair" };

test("a verdict's caption is its system's name", () => {
  assert.equal(headlineCaption("score"), "Snow Score");
  assert.equal(headlineCaption("conditions"), "Conditions");
  assert.equal(headlineCaption("score"), SNOW_SCORE_LABEL);
  assert.equal(headlineCaption("conditions"), CONDITIONS_LABEL);
  assert.equal(headlineCaptionWithStatus(SCORE), "Snow Score");
  assert.equal(headlineCaptionWithStatus(FALLBACK), "Conditions");
});

test("the caption says so when the score counted a mountain that is not open", () => {
  assert.equal(headlineStatusText("PRE_SEASON"), "Pre-season");
  assert.equal(headlineStatusText("OFF_SEASON"), "Closed for the season");
  assert.equal(headlineCaptionWithStatus({ ...SCORE, status: "PRE_SEASON" }), "Snow Score · Pre-season");
  assert.equal(headlineCaptionWithStatus({ ...SCORE, status: "OFF_SEASON" }), "Snow Score · Closed for the season");
  // Straight from the helper: Shames Mountain on 2026-12-09.
  const shames = headlineRating({ cond_rating: "good" }, { score: 87, rating: "great", date: "2026-12-09", status: "PRE_SEASON" });
  assert.equal(headlineCaptionWithStatus(shames!), "Snow Score · Pre-season");
});

test("the demoted conditions rating has one wording: Conditions today", () => {
  assert.equal(CONDITIONS_TODAY_LABEL, "Conditions today");
  assert.equal(conditionsTodayText("fair"), "Conditions today: Fair");
  assert.equal(conditionsTodayText("great"), "Conditions today: Great");
  // It names its system, and never borrows the score's name.
  for (const rating of ["great", "good", "fair", "poor"]) {
    assert.ok(conditionsTodayText(rating).startsWith(`${CONDITIONS_LABEL} today: `));
    assert.doesNotMatch(conditionsTodayText(rating), /score|live|real-time|right now/i);
  }
});

test("a verdict's tooltip is its own system's tooltip", () => {
  assert.equal(headlineTitle(SCORE), snowScoreTitle(81, "great", "2026-12-09"));
  assert.equal(headlineTitle({ ...SCORE, date: null }), snowScoreTitle(81, "great"));
  assert.equal(headlineTitle(FALLBACK), conditionsTitle("fair"));
  // The fallback's tooltip is the conditions tooltip whatever else is passed.
  assert.equal(headlineTitle(FALLBACK, "fair"), conditionsTitle("fair"));
});

test("a score tooltip can carry the conditions rating as the secondary fact, named as such", () => {
  const title = headlineTitle(SCORE, "fair");
  assert.ok(title.startsWith("PeakCam Snow Score 81 of 100 (great), as of 2026-12-09. "), title);
  assert.ok(title.endsWith(" Separate from the conditions rating. Conditions rating from today's snow report: Fair."), title);
  for (const none of [null, undefined, ""]) assert.equal(headlineTitle(SCORE, none), snowScoreTitle(81, "great", "2026-12-09"));
});

// ── Filter and sort copy, by basis ───────────────────────────

const BASES: HeadlineKind[] = ["score", "conditions"];

test("on the score basis the filter copy names the Snow Score and its cut", () => {
  assert.equal(goodsFilterTitle("score"), "Snow Score Great or Good only");
  assert.equal(goodsFilterDescription("score"), "Resorts whose Snow Score is Great or Good (55 or higher).");
  assert.equal(goodsFilterHint("score"), "The Goods: resorts whose Snow Score is Great or Good (55 or higher).");
  assert.equal(goodsFilterActive("score"), "Snow Score: Great or Good only");
  assert.equal(ratingFilterTitle("fair", "score"), "Show resorts whose Snow Score is Fair");
  assert.equal(anyRatingFilterLabel("score"), "Any Score");
  assert.equal(bestSortTitle("score"), "Highest Snow Score first");
  for (const copy of [goodsFilterTitle("score"), goodsFilterDescription("score"), goodsFilterHint("score"), goodsFilterActive("score"), ratingFilterTitle("fair", "score"), anyRatingFilterLabel("score"), bestSortTitle("score")]) {
    assert.match(copy, /score/i);
    assert.doesNotMatch(copy, /live|real-time|right now|condition/i, copy);
  }
});

test("on the conditions basis the filter copy is the text it had before the score led", () => {
  assert.equal(goodsFilterTitle("conditions"), "Conditions rating Great or Good only");
  assert.equal(goodsFilterDescription("conditions"), "Resorts whose conditions rating is Great or Good.");
  assert.equal(goodsFilterHint("conditions"), "The Goods: resorts whose conditions rating is Great or Good.");
  assert.equal(goodsFilterActive("conditions"), "Conditions: Great or Good only");
  assert.equal(ratingFilterTitle("fair", "conditions"), "Show resorts whose conditions rating is Fair");
  assert.equal(anyRatingFilterLabel("conditions"), "Any Condition");
  assert.equal(bestSortTitle("conditions"), "Best conditions rating first");
  for (const copy of [goodsFilterTitle("conditions"), goodsFilterDescription("conditions"), goodsFilterHint("conditions"), goodsFilterActive("conditions"), ratingFilterTitle("fair", "conditions"), anyRatingFilterLabel("conditions"), bestSortTitle("conditions")]) {
    assert.match(copy, /condition/i);
    assert.doesNotMatch(copy, /score|live|real-time|right now/i, copy);
  }
});

test("the first names of the filter copy are the conditions-basis values, for callers that have not moved", () => {
  assert.equal(GOODS_FILTER_TITLE, goodsFilterTitle("conditions"));
  assert.equal(GOODS_FILTER_DESCRIPTION, goodsFilterDescription("conditions"));
  assert.equal(GOODS_FILTER_HINT, goodsFilterHint("conditions"));
  assert.equal(GOODS_FILTER_ACTIVE, goodsFilterActive("conditions"));
  for (const rating of ["great", "good", "fair", "poor"]) assert.equal(conditionFilterTitle(rating), ratingFilterTitle(rating, "conditions"));
});

test("the hint is the description after the filter's name, on either basis", () => {
  for (const kind of BASES) {
    const description = goodsFilterDescription(kind);
    assert.equal(goodsFilterHint(kind), `The Goods: r${description.slice(1)}`);
    assert.ok(goodsFilterActive(kind).startsWith(`${headlineCaption(kind)}: `));
  }
});

test("the cut the copy prints is the score ladder's Good", () => {
  // A literal in lib/rating-labels.ts, which must not import lib/score.ts: this is what binds them.
  assert.equal(SNOW_SCORE_GOOD_MIN, SCORE_RATING_LADDER.good);
  assert.equal(scoreRating(SNOW_SCORE_GOOD_MIN), "good");
  assert.equal(scoreRating(SNOW_SCORE_GOOD_MIN - 1), "fair");
  assert.match(goodsFilterDescription("score"), new RegExp(`\\(${SCORE_RATING_LADDER.good} or higher\\)`));
});

test("the notice for an unreadable or empty score index names both systems", () => {
  assert.equal(SNOW_SCORES_UNAVAILABLE_NOTICE, "Snow Scores are unavailable right now; showing today's conditions rating.");
});

// ── Client safety ────────────────────────────────────────────

test("the labels stay pure strings: types are the only imports, and lib/score.ts is not one of them", () => {
  const code = readFileSync("lib/rating-labels.ts", "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const imports = [...code.matchAll(/^\s*import\s[^;]*;/gm)].map((match) => match[0].trim());
  assert.deepEqual(imports, [
    'import type { HeadlineKind, HeadlineRating, HeadlineStatus } from "@/lib/headline-rating";',
    'import type { ConditionRating } from "@/lib/types";',
  ]);
  assert.doesNotMatch(code, /new Date|Date\.now|\brequire\(|\bimport\(/);
});
