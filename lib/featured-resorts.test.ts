import { test } from "node:test";
import assert from "node:assert/strict";
import { FEATURED_LIMIT, MIN_FEATURED_CAMS, featuredCamCount, featuredLeaders, isFeaturedCandidate, pickFeatured } from "./featured-resorts";
import { headlineRating, type HeadlineScoreInput } from "./headline-rating";
import { toHeadlineScoreIndex } from "./headline-score-rows";
import { scoreLeadersSentence } from "./quotable";
import { computeScore, type ScoreInput } from "./score";
import type { Cam, ResortScoreRow, ResortWithData } from "./types";

const NOVEMBER = new Date(2026, 10, 20, 12);
const JULY = new Date(2026, 6, 20, 12);

const cam = (over: Partial<Cam> = {}): Cam => ({ id: "c", is_active: true, kind: null, ...over }) as Cam;

function resort(id: string, over: Record<string, unknown> = {}, cams: Cam[] = [cam(), cam()]): ResortWithData {
  return {
    id,
    slug: id,
    name: id,
    lat: 37.2,
    cond_rating: "good",
    snow_report: { new_snow_24h: 0 },
    cams,
    ...over,
  } as unknown as ResortWithData;
}

test("the gate is two cams and the strip holds four", () => {
  assert.equal(MIN_FEATURED_CAMS, 2);
  assert.equal(FEATURED_LIMIT, 4);
});

test("featuredCamCount counts active resort cams and leaves out road cams", () => {
  assert.equal(featuredCamCount(resort("a", {}, [cam(), cam({ is_active: false }), cam({ kind: "approach" }), cam({ kind: "base" })])), 2);
  assert.equal(featuredCamCount(resort("a", {}, [])), 0);
  assert.equal(featuredCamCount({ cams: undefined as unknown as Cam[] }), 0);
});

test("a resort with fewer than two active cams is not a candidate (China Peak with one stream left)", () => {
  assert.equal(isFeaturedCandidate(resort("one", {}, [cam()]), NOVEMBER), false);
  assert.equal(isFeaturedCandidate(resort("none", {}, []), NOVEMBER), false);
  assert.equal(isFeaturedCandidate(resort("road", {}, [cam(), cam({ kind: "approach" })]), NOVEMBER), false);
  assert.equal(isFeaturedCandidate(resort("two"), NOVEMBER), true);
});

test("the existing rules still hold: a report, a rating and the hemisphere's season", () => {
  assert.equal(isFeaturedCandidate(resort("a", { snow_report: null }), NOVEMBER), false);
  assert.equal(isFeaturedCandidate(resort("a", { cond_rating: null }), NOVEMBER), false);
  assert.equal(isFeaturedCandidate(resort("north"), JULY), false);
  assert.equal(isFeaturedCandidate(resort("south", { lat: -32.8 }), NOVEMBER), false);
  assert.equal(isFeaturedCandidate(resort("south", { lat: -32.8 }), JULY), true);
});

test("by score: the top score with one cam is passed over for the next resorts", () => {
  const resorts = [
    resort("dark", {}, [cam()]),
    resort("b"),
    resort("c"),
    resort("d"),
    resort("e"),
    resort("f"),
  ];
  const scores = {
    dark: { score: 95, rating: "great" },
    b: { score: 80, rating: "great" },
    c: { score: 70, rating: "good" },
    d: { score: 60, rating: "good" },
    e: { score: 50, rating: "fair" },
    f: { score: 40, rating: "fair" },
  };
  assert.deepEqual(pickFeatured(resorts, scores, NOVEMBER).map((r) => r.id), ["b", "c", "d", "e"]);
});

test("by score: ties break on new snow, an unscored resort sorts last, an all-poor strip is empty", () => {
  const resorts = [resort("dry"), resort("deep", { snow_report: { new_snow_24h: 12 } }), resort("unscored")];
  const scores = { dry: { score: 60, rating: "good" }, deep: { score: 60, rating: "good" } };
  assert.deepEqual(pickFeatured(resorts, scores, NOVEMBER).map((r) => r.id), ["deep", "dry", "unscored"]);
  assert.deepEqual(pickFeatured(resorts, { dry: { score: 10, rating: "poor" }, deep: { score: 9, rating: "poor" } }, NOVEMBER), []);
});

test("without scores: rating first, then new snow, and nothing unless one pick is good or better", () => {
  const resorts = [
    resort("fair", { cond_rating: "fair", snow_report: { new_snow_24h: 20 } }),
    resort("great", { cond_rating: "great" }),
    resort("good-deep", { cond_rating: "good", snow_report: { new_snow_24h: 9 } }),
    resort("good", { cond_rating: "good" }),
    resort("great-one-cam", { cond_rating: "great" }, [cam()]),
  ];
  assert.deepEqual(pickFeatured(resorts, null, NOVEMBER).map((r) => r.id), ["great", "good-deep", "good", "fair"]);
  assert.deepEqual(pickFeatured(resorts, {}, NOVEMBER).map((r) => r.id), ["great", "good-deep", "good", "fair"]);
  assert.deepEqual(pickFeatured([resort("fair", { cond_rating: "fair" }), resort("poor", { cond_rating: "poor" })], null, NOVEMBER), []);
});

test("the strip ranks on the numbers its chips print, and an index with no real entry is no index", () => {
  const resorts = [resort("dry"), resort("deep", { snow_report: { new_snow_24h: 12 } })];
  // Both chips print 60, so the new snow decides, not the hidden fraction.
  assert.deepEqual(pickFeatured(resorts, { dry: { score: 60.4, rating: "good" }, deep: { score: 60.1, rating: "good" } }, NOVEMBER).map((r) => r.id), ["deep", "dry"]);
  // headlineBasis() calls this "conditions", so the strip ranks on the conditions rating too.
  assert.deepEqual(pickFeatured([resort("great", { cond_rating: "great" })], { great: undefined }, NOVEMBER).map((r) => r.id), ["great"]);
});

test("by score: resorts without one fill the strip by conditions rating, then new snow", () => {
  const resorts = [
    resort("poor-snowing", { cond_rating: "poor", snow_report: { new_snow_24h: 9 } }),
    resort("great", { cond_rating: "great" }),
    resort("fair", { cond_rating: "fair" }),
    resort("scored"),
  ];
  assert.deepEqual(pickFeatured(resorts, { scored: light(56, "good") }, NOVEMBER).map((r) => r.id), ["scored", "great", "fair", "poor-snowing"]);
});

test("an index whose every entry is unusable ranks the strip by conditions rating", () => {
  const resorts = [resort("great", { cond_rating: "great" }), resort("fair", { cond_rating: "fair" })];
  assert.deepEqual(pickFeatured(resorts, { great: { score: Number.NaN, rating: "great" }, fair: { score: 80, rating: "epic" } }, NOVEMBER).map((r) => r.id), ["great", "fair"]);
});

test("the input array is not reordered and the limit is honoured", () => {
  const resorts = [resort("a", { cond_rating: "fair" }), resort("b", { cond_rating: "great" }), resort("c", { cond_rating: "good" })];
  const before = resorts.map((r) => r.id);
  assert.deepEqual(pickFeatured(resorts, null, NOVEMBER, 2).map((r) => r.id), ["b", "c"]);
  assert.deepEqual(resorts.map((r) => r.id), before);
});

// ── A score that counted a mountain that is not open ─────────

const light = (score: number, rating: string, over: Partial<HeadlineScoreInput> = {}): HeadlineScoreInput => ({ date: "2026-11-20", score, rating, ...over });

test("a resort whose score counted pre-season or closed for the season is not a candidate", () => {
  assert.equal(isFeaturedCandidate(resort("two"), NOVEMBER, { status: "PRE_SEASON" }), false);
  assert.equal(isFeaturedCandidate(resort("two"), NOVEMBER, { status: "OFF_SEASON" }), false);
  // No status on the score, no score at all: the other rules decide, as before.
  for (const score of [undefined, null, {}, { status: null }, light(60, "good")]) {
    assert.equal(isFeaturedCandidate(resort("two"), NOVEMBER, score), true);
    assert.equal(isFeaturedCandidate(resort("one", {}, [cam()]), NOVEMBER, score), false);
  }
});

test("by score: the top score is passed over when it counted a mountain that is not open (Shames Mountain, 2026-12-09)", () => {
  const resorts = [resort("shames"), resort("snowbird"), resort("alta"), resort("valle-nevado"), resort("solitude"), resort("park-city")];
  const scores = {
    shames: light(87, "great", { status: "PRE_SEASON" }),
    snowbird: light(81, "great"),
    alta: light(72, "good"),
    "valle-nevado": light(71, "good", { status: "OFF_SEASON" }),
    solitude: light(70, "good"),
    "park-city": light(69, "good"),
  };
  assert.deepEqual(pickFeatured(resorts, scores, NOVEMBER).map((r) => r.id), ["snowbird", "alta", "solitude", "park-city"]);
  // The same resorts with nothing on the status: the number alone decides.
  const open = Object.fromEntries(Object.entries(scores).map(([id, { status: _status, ...score }]) => [id, score]));
  assert.deepEqual(pickFeatured(resorts, open, NOVEMBER).map((r) => r.id), ["shames", "snowbird", "alta", "valle-nevado"]);
});

test("by score: when the only good scores are on mountains that are not open, the strip is empty", () => {
  const resorts = [resort("shames"), resort("dry"), resort("drier")];
  const scores = { shames: light(87, "great", { status: "PRE_SEASON" }), dry: light(20, "poor"), drier: light(12, "poor") };
  assert.deepEqual(pickFeatured(resorts, scores, NOVEMBER), []);
});

test("the gate reads the status the score index carries, built from stored rows", () => {
  // What scripts/score-sync.ts writes, through the converter every page uses.
  const input: ScoreInput = {
    date: "2026-11-20",
    depth: { baseDepthIn: 48, pctOfNormal: 110, source: "snotel" },
    recent: { newSnow7dIn: 14, newSnow24hIn: 6, newSnow48hIn: 9, daysSinceSnow: 0, source: "snotel" },
    forecast: { total7dIn: 8, modelCount: 7 },
    quality: { tempMaxF3d: 28, tempSource: "snotel", tags: ["Powder Day"] },
    status: { value: "OPEN", source: "operator" },
  };
  const stored = (id: string, status: ScoreInput["status"]): ResortScoreRow => {
    const result = computeScore({ ...input, status });
    return JSON.parse(JSON.stringify({ resort_id: id, date: result.date, score: result.score, rating: result.rating, components: result.components, scored_by: result.scoredBy })) as ResortScoreRow;
  };
  const index = toHeadlineScoreIndex({
    open: stored("open", { value: "OPEN", source: "operator" }),
    "closed-today": stored("closed-today", { value: "CLOSED_TODAY", source: "operator" }),
    unknown: stored("unknown", { value: "UNKNOWN", source: "none" }),
    "pre-season": stored("pre-season", { value: "PRE_SEASON", source: "profile" }),
    "off-season": stored("off-season", { value: "OFF_SEASON", source: "operator" }),
  });
  assert.deepEqual([index["pre-season"]?.status, index["off-season"]?.status, index.open?.status], ["PRE_SEASON", "OFF_SEASON", undefined]);
  const resorts = Object.keys(index).map((id) => resort(id));
  assert.equal(resorts.length, 5);
  // A day-scale status is not in the index, so it does not gate.
  assert.deepEqual(pickFeatured(resorts, index, NOVEMBER).map((r) => r.id).sort(), ["closed-today", "open", "unknown"]);
});

// ── The sentence above the strip ─────────────────────────────

test("the sentence names the resorts on the cards, in the cards' order, with the chips' numbers", () => {
  const resorts = [resort("dry"), resort("deep", { snow_report: { new_snow_24h: 12 } }), resort("best"), resort("unscored")];
  const scores = { dry: light(60, "good"), deep: light(60.4, "good"), best: light(81, "great", { date: "2026-11-19" }) };
  const shown = pickFeatured(resorts, scores, NOVEMBER);
  assert.deepEqual(shown.map((r) => r.id), ["best", "deep", "dry", "unscored"]);
  const leaders = featuredLeaders(resorts, scores, NOVEMBER);
  // The unscored card is on the strip under a Conditions caption; a Snow Score sentence does not name it.
  assert.deepEqual(leaders, [
    { name: "best", slug: "best", score: 81, date: "2026-11-19" },
    { name: "deep", slug: "deep", score: 60, date: "2026-11-20" },
    { name: "dry", slug: "dry", score: 60, date: "2026-11-20" },
  ]);
  for (const leader of leaders) {
    const headline = headlineRating({ cond_rating: "good" }, scores[leader.slug as keyof typeof scores]);
    assert.equal(headline?.kind === "score" ? headline.score : null, leader.score, leader.slug);
  }
  assert.equal(scoreLeadersSentence(leaders, FEATURED_LIMIT).text, "As of Nov 20, the best PeakCam Snow Scores are best (81 of 100), deep (60) and dry (60).");
});

test("the sentence never names a resort whose score counted a mountain that is not open", () => {
  const resorts = [resort("shames"), resort("snowbird"), resort("alta"), resort("valle-nevado")];
  const scores = {
    shames: light(87, "great", { status: "PRE_SEASON" }),
    snowbird: light(81, "great"),
    alta: light(72, "good"),
    "valle-nevado": light(71, "good", { status: "OFF_SEASON" }),
  };
  assert.deepEqual(featuredLeaders(resorts, scores, NOVEMBER).map((l) => l.slug), ["snowbird", "alta"]);
  // Nor when the strip shows nothing: the fallback is drawn from the same candidates.
  const poor = { shames: light(87, "great", { status: "PRE_SEASON" }), snowbird: light(30, "poor"), alta: light(30, "poor"), "valle-nevado": light(34, "poor", { status: "OFF_SEASON" }) };
  assert.deepEqual(pickFeatured(resorts, poor, NOVEMBER), []);
  assert.deepEqual(featuredLeaders(resorts, poor, NOVEMBER).map((l) => l.slug), ["alta", "snowbird"]);
});

test("with an empty strip the sentence falls back to the three top-scored candidates, ties by name", () => {
  const resorts = [resort("d"), resort("c"), resort("b"), resort("a"), resort("one-cam", {}, [cam()]), resort("summer", { lat: -32.8 })];
  const scores = { a: light(20, "poor"), b: light(31, "poor"), c: light(20, "poor"), d: light(9, "poor"), "one-cam": light(34, "poor"), summer: light(33, "poor") };
  assert.deepEqual(pickFeatured(resorts, scores, NOVEMBER), []);
  assert.deepEqual(featuredLeaders(resorts, scores, NOVEMBER).map((l) => [l.slug, l.score]), [["b", 31], ["a", 20], ["c", 20]]);
});

test("no leaders without a score index, or when no candidate is scored", () => {
  const resorts = [resort("great", { cond_rating: "great" }), resort("good")];
  for (const scores of [null, undefined, {}]) assert.deepEqual(featuredLeaders(resorts, scores, NOVEMBER), []);
  assert.deepEqual(featuredLeaders(resorts, { elsewhere: light(80, "great") }, NOVEMBER), []);
  // A score with no day cannot date the sentence.
  assert.deepEqual(featuredLeaders(resorts, { great: { score: 80, rating: "great" } }, NOVEMBER), []);
});
