import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  compareHeadline,
  conditionsOutranks,
  headlineBasis,
  headlineRating,
  matchesHeadlineFilter,
  type HeadlineFilter,
  type HeadlineRating,
  type HeadlineScoreInput,
} from "./headline-rating";
import { scoreRating } from "./score";
import type { ConditionRating } from "./types";

const TIERS: ConditionRating[] = ["great", "good", "fair", "poor"];

const scored = (score: number, rating: ConditionRating = scoreRating(score)): HeadlineRating => ({ kind: "score", rating, score, date: "2026-12-09", status: null });
const unscored = (rating: ConditionRating): HeadlineRating => ({ kind: "conditions", rating });

// ── headlineRating ───────────────────────────────────────────

test("a scored resort's verdict is its Snow Score, whatever the conditions rating says", () => {
  // Snowbird on 2026-12-09: conditions Fair, Snow Score 81 Great.
  assert.deepEqual(headlineRating({ cond_rating: "fair" }, { score: 81, rating: "great", date: "2026-12-09" }), {
    kind: "score",
    rating: "great",
    score: 81,
    date: "2026-12-09",
    status: null,
  });
  // Apex the same day: conditions Great on 7 in. overnight, Snow Score 44 Fair. The score still leads.
  assert.deepEqual(headlineRating({ cond_rating: "great" }, { score: 44, rating: "fair", date: "2026-12-09" }), {
    kind: "score",
    rating: "fair",
    score: 44,
    date: "2026-12-09",
    status: null,
  });
  // The score needs nothing from the resort row.
  assert.equal(headlineRating({}, { score: 61, rating: "good" })?.kind, "score");
  assert.equal(headlineRating({ cond_rating: null }, { score: 61, rating: "good" })?.kind, "score");
});

test("a resort with no score falls back to its conditions rating, and the verdict says which system it is", () => {
  for (const none of [null, undefined]) {
    const headline = headlineRating({ cond_rating: "fair" }, none);
    assert.deepEqual(headline, { kind: "conditions", rating: "fair" });
    assert.ok(headline && !("score" in headline));
  }
  assert.deepEqual(headlineRating({ cond_rating: "great" }), { kind: "conditions", rating: "great" });
});

test("neither a usable score nor a conditions word gives null", () => {
  for (const cond_rating of [null, undefined, "", "epic", "Great", "toString"]) {
    assert.equal(headlineRating({ cond_rating }), null, String(cond_rating));
    assert.equal(headlineRating({ cond_rating }, null), null, String(cond_rating));
  }
  assert.equal(headlineRating({}), null);
});

test("the score is a whole number from 0 to 100, and 0 is a score, not a missing one", () => {
  assert.deepEqual(headlineRating({ cond_rating: "good" }, { score: 0, rating: "poor", date: "2026-12-09" }), { kind: "score", rating: "poor", score: 0, date: "2026-12-09", status: null });
  assert.equal((headlineRating({}, { score: 81.4, rating: "great" }) as { score: number }).score, 81);
  assert.equal((headlineRating({}, { score: 140, rating: "great" }) as { score: number }).score, 100);
  assert.equal((headlineRating({}, { score: -3, rating: "poor" }) as { score: number }).score, 0);
});

test("a score that is not a number, or whose word is not one of the four tiers, is not usable", () => {
  const unusable = [
    { score: Number.NaN, rating: "great" },
    { score: Number.POSITIVE_INFINITY, rating: "great" },
    { score: "81", rating: "great" },
    { score: null, rating: "great" },
    { score: 81, rating: "epic" },
    { score: 81, rating: "GREAT" },
    { score: 81, rating: null },
    { score: 81 },
    {},
  ] as unknown as HeadlineScoreInput[];
  for (const score of unusable) {
    // The fallback, never a wrong word.
    assert.deepEqual(headlineRating({ cond_rating: "fair" }, score), { kind: "conditions", rating: "fair" }, JSON.stringify(score));
    assert.equal(headlineRating({ cond_rating: null }, score), null, JSON.stringify(score));
  }
});

test("the date and the status the score counted ride along; anything else is null", () => {
  assert.equal((headlineRating({}, { score: 61, rating: "good" }) as { date: string | null }).date, null);
  assert.equal((headlineRating({}, { score: 61, rating: "good", date: null }) as { date: string | null }).date, null);
  assert.equal((headlineRating({}, { score: 61, rating: "good", date: "" }) as { date: string | null }).date, null);

  // Shames Mountain on 2026-12-09: the site's top score, counted as pre-season.
  const shames = headlineRating({ cond_rating: "good" }, { score: 87, rating: "great", date: "2026-12-09", status: "PRE_SEASON" });
  assert.deepEqual(shames, { kind: "score", rating: "great", score: 87, date: "2026-12-09", status: "PRE_SEASON" });
  assert.equal((headlineRating({}, { score: 37, rating: "fair", status: "OFF_SEASON" }) as { status: unknown }).status, "OFF_SEASON");

  // Only the two season-scale statuses get a caption: a day-scale one can be stale by the next morning's page.
  for (const status of [null, undefined, "OPEN", "CLOSED_TODAY", "UNKNOWN", "pre-season", ""]) {
    const headline = headlineRating({}, { score: 61, rating: "good", status } as unknown as HeadlineScoreInput);
    assert.equal((headline as { status: unknown }).status, null, String(status));
  }
});

test("headlineRating reads its inputs and changes neither", () => {
  const resort = Object.freeze({ cond_rating: "fair" });
  const score = Object.freeze({ score: 81.4, rating: "great", date: "2026-12-09" });
  assert.equal(headlineRating(resort, score)?.kind, "score");
  assert.deepEqual(score, { score: 81.4, rating: "great", date: "2026-12-09" });
});

// ── matchesHeadlineFilter ────────────────────────────────────

test("a rating filter matches on the verdict's word, whichever system supplied it", () => {
  for (const rating of TIERS) {
    for (const headline of [scored(50, rating), unscored(rating)]) {
      assert.equal(matchesHeadlineFilter(headline, "all"), true);
      assert.equal(matchesHeadlineFilter(headline, "goods"), rating === "great" || rating === "good", `goods / ${rating}`);
      for (const filter of TIERS) assert.equal(matchesHeadlineFilter(headline, filter), filter === rating, `${filter} / ${rating}`);
    }
  }
});

test("a resort with no verdict passes only the open filter", () => {
  for (const none of [null, undefined]) {
    assert.equal(matchesHeadlineFilter(none, "all"), true);
    for (const filter of ["goods", ...TIERS] as HeadlineFilter[]) assert.equal(matchesHeadlineFilter(none, filter), false, filter);
  }
});

test("the filters stay literal about a score that counted a closed mountain", () => {
  // A pre-season resort with a Good score stays in "The Goods", with its caption (the surface prints it).
  const preSeason = headlineRating({}, { score: 57, rating: "good", status: "PRE_SEASON" });
  assert.equal(matchesHeadlineFilter(preSeason, "goods"), true);
  assert.equal(matchesHeadlineFilter(preSeason, "good"), true);
});

// ── compareHeadline ──────────────────────────────────────────

test("best first: tier, then a scored resort by its number, an unscored one after, no verdict last", () => {
  assert.ok(compareHeadline(scored(80), scored(20)) < 0, "great before poor");
  assert.ok(compareHeadline(scored(72), scored(61)) < 0, "72 before 61 inside good");
  assert.ok(compareHeadline(scored(61), unscored("good")) < 0, "scored before unscored inside a tier");
  assert.ok(compareHeadline(unscored("great"), scored(72)) < 0, "an unscored great sorts with the greats");
  assert.ok(compareHeadline(scored(0), null) < 0, "a score of 0 is still a verdict");
  assert.ok(compareHeadline(unscored("poor"), null) < 0);
  assert.ok(compareHeadline(unscored("poor"), undefined) < 0);
  // Ties are the caller's to break (new snow, then name).
  assert.equal(compareHeadline(scored(72), scored(72)), 0);
  assert.equal(compareHeadline(unscored("fair"), unscored("fair")), 0);
  assert.equal(compareHeadline(null, null), 0);
  assert.equal(compareHeadline(null, undefined), 0);
});

test("compareHeadline is a consistent order", () => {
  const all: Array<HeadlineRating | null> = [scored(90), scored(75), unscored("great"), scored(74), scored(55), unscored("good"), scored(54), scored(35), unscored("fair"), scored(34), scored(0), unscored("poor"), null];
  for (const a of all) {
    assert.equal(compareHeadline(a, a), 0);
    for (const b of all) {
      assert.equal(Math.sign(compareHeadline(a, b)), -Math.sign(compareHeadline(b, a)) + 0, `${JSON.stringify(a)} / ${JSON.stringify(b)}`);
    }
  }
  // The list above is already best first; any shuffle sorts back to it.
  const shuffled = [all[7], all[12], all[2], all[10], all[0], all[5], all[9], all[1], all[11], all[4], all[8], all[3], all[6]];
  assert.deepEqual([...shuffled].sort(compareHeadline), all);
});

test("compareHeadline keeps its order for a verdict headlineRating would not have built", () => {
  const broken = (rating: string, score: number) => ({ kind: "score", rating, score, date: null, status: null }) as unknown as HeadlineRating;
  for (const bad of [broken("epic", 50), broken("toString", 99)]) {
    for (const good of [scored(90), unscored("great"), scored(0), unscored("poor")]) {
      assert.ok(compareHeadline(bad, good) > 0, "an unknown word sorts with the resorts that have no verdict");
      assert.ok(compareHeadline(good, bad) < 0);
    }
  }
  // A number that is not one sorts after every real one in its tier.
  assert.ok(compareHeadline(broken("good", Number.NaN), scored(55)) > 0);
  assert.ok(compareHeadline(scored(55), broken("good", Number.NaN)) < 0);
});

test("with no scores the order is the conditions-rating order the Best sort had before", () => {
  // components/browse/BrowsePage.tsx before the Snow Score led: CONDITION_ORDER, unknown 99.
  const CONDITION_ORDER: Record<string, number> = { great: 0, good: 1, fair: 2, poor: 3 };
  const before = (a: string | null, b: string | null) => (CONDITION_ORDER[a ?? ""] ?? 99) - (CONDITION_ORDER[b ?? ""] ?? 99);
  const words = ["poor", "great", null, "fair", "good", "epic", "poor", "good", "great", "fair"];
  for (const a of words) {
    for (const b of words) {
      assert.equal(Math.sign(compareHeadline(headlineRating({ cond_rating: a }), headlineRating({ cond_rating: b }))), Math.sign(before(a, b)), `${a} / ${b}`);
    }
  }
});

test("with every resort scored the order is plain score-descending, because the word is the ladder of the number", () => {
  const scores = [87, 81, 75, 74, 72, 72, 61, 55, 54, 44, 35, 34, 19, 6, 0, 100];
  const headlines = scores.map((score) => headlineRating({ cond_rating: "poor" }, { score, rating: scoreRating(score) }));
  const sorted = [...headlines].sort(compareHeadline).map((h) => (h as { score: number }).score);
  assert.deepEqual(sorted, [...scores].sort((a, b) => b - a));
});

// ── headlineBasis ────────────────────────────────────────────

test("a page is on the score basis once any resort has a score, and on conditions without one", () => {
  for (const none of [null, undefined, {}, { a: null }, { a: undefined }]) assert.equal(headlineBasis(none), "conditions", JSON.stringify(none));
  assert.equal(headlineBasis({ "id-alta": { score: 72, rating: "good" } }), "score");
  assert.equal(headlineBasis({ a: null, b: { score: 0, rating: "poor" } }), "score");
  // An entry headlineRating() would not lead with does not name the page's filters after the Snow Score.
  for (const bad of [{ score: Number.NaN, rating: "great" }, { score: 80, rating: "epic" }, { score: 80, rating: null }, {}]) {
    assert.equal(headlineBasis({ a: bad }), "conditions", JSON.stringify(bad));
    assert.equal(headlineBasis({ a: bad, b: { score: 40, rating: "fair" } }), "score");
  }
});

// ── conditionsOutranks ───────────────────────────────────────

test("the conditions word is offered only when it is great or good and ranks above the score's word", () => {
  // The three resorts of 2026-12-09: Apex (great over 44 fair), Manning Park (great over 51 fair), Schweitzer (great over 61 good).
  assert.equal(conditionsOutranks(scored(44), "great"), "great");
  assert.equal(conditionsOutranks(scored(51), "great"), "great");
  assert.equal(conditionsOutranks(scored(61), "great"), "great");
  assert.equal(conditionsOutranks(scored(44), "good"), "good");
  assert.equal(conditionsOutranks(scored(20), "good"), "good");
  assert.equal(conditionsOutranks(scored(20), "great"), "great");
});

test("no line when the two agree, when the score is the higher one, or when the conditions rating is fair or poor", () => {
  for (const rating of TIERS) assert.equal(conditionsOutranks(scored(50, rating), rating), null, `agree on ${rating}`);
  // Snowbird: 81 Great over conditions Fair. Shames: 87 Great over conditions Good.
  assert.equal(conditionsOutranks(scored(81), "fair"), null);
  assert.equal(conditionsOutranks(scored(87), "good"), null);
  assert.equal(conditionsOutranks(scored(61), "poor"), null);
  // Mt. Shasta Ski Park: conditions Fair over 33 Poor. Fair needs no new snow, so it earns no line.
  assert.equal(conditionsOutranks(scored(33), "fair"), null);
  for (const missing of [null, undefined, "", "epic", "Great"]) assert.equal(conditionsOutranks(scored(20), missing), null, String(missing));
});

test("no line beside a conditions chip, or with no verdict at all: the chip already says it", () => {
  assert.equal(conditionsOutranks(unscored("fair"), "great"), null);
  assert.equal(conditionsOutranks(unscored("great"), "great"), null);
  assert.equal(conditionsOutranks(null, "great"), null);
  assert.equal(conditionsOutranks(undefined, "great"), null);
});

test("every pair of words: a line exactly when conditions is great or good and the better of the two", () => {
  const rank: Record<ConditionRating, number> = { great: 0, good: 1, fair: 2, poor: 3 };
  for (const score of TIERS) {
    for (const conditions of TIERS) {
      const expected = (conditions === "great" || conditions === "good") && rank[conditions] < rank[score] ? conditions : null;
      assert.equal(conditionsOutranks(scored(50, score), conditions), expected, `conditions ${conditions} / score ${score}`);
    }
  }
});

// ── Client safety ────────────────────────────────────────────

test("the module reads no clock and imports nothing but a type", () => {
  const source = readFileSync("lib/headline-rating.ts", "utf8");
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(code, /new Date|Date\.now|performance\.now/);
  const imports = [...code.matchAll(/^\s*import\s[^;]*;/gm)].map((match) => match[0].trim());
  assert.deepEqual(imports, ['import type { ConditionRating } from "@/lib/types";']);
  assert.doesNotMatch(code, /\brequire\(|\bimport\(/);
});
