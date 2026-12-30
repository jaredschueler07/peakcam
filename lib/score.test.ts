import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEPTH_NO_NORMAL_CAP,
  NO_DEPTH_BASIS,
  PCT_WITHHELD_RULE,
  SCORE_COMPONENT_IDS,
  SCORE_RATING_LADDER,
  SCORE_VERSION,
  SCORE_WEIGHTS,
  STATUS_POINTS,
  THIN_BASE_IN,
  THIN_BASE_MAX_SCORE,
  THIN_BASE_MODEL_REASON,
  THIN_BASE_REASON,
  buildScoreInput,
  componentClauses,
  computeScore,
  daysSinceSnowDay,
  depthComponent,
  forecastComponent,
  interpolate,
  isThinBase,
  parseStoredComponents,
  recordedStatus,
  recentSnowComponent,
  reportScoreSource,
  scoreCap,
  scoreRating,
  snowQualityComponent,
  statusComponent,
  sumNewSnow,
  tempMax3d,
  type ScoreInput,
} from "./score";
import { readFileSync } from "node:fs";
import { RATING_THRESHOLDS } from "./conditions-engine";
import { PCT_OF_NORMAL_MAX, PCT_OF_NORMAL_MIN, PCT_OF_NORMAL_MIN_SWE_IN } from "./resort-copy";
import { scoreLeadersSentence, scoreSentence } from "./quotable";

function input(over: Partial<ScoreInput> = {}): ScoreInput {
  return {
    date: "2026-12-20",
    depth: { baseDepthIn: 48, pctOfNormal: 110, source: "snotel" },
    recent: { newSnow7dIn: 14, newSnow24hIn: 6, newSnow48hIn: 9, daysSinceSnow: 0, source: "snotel" },
    forecast: { total7dIn: 8, modelCount: 7 },
    quality: { tempMaxF3d: 28, tempSource: "snotel", tags: ["Powder Day"] },
    status: { value: "OPEN", source: "operator" },
    ...over,
  };
}

// ── Weights and ladder ───────────────────────────────────────

test("the five weights are 30/25/20/15/10 and add to 100", () => {
  assert.deepEqual(SCORE_WEIGHTS, { depthVsNormal: 30, recentSnow7d: 25, forecast7d: 20, snowQuality: 15, operatingStatus: 10 });
  assert.equal(SCORE_COMPONENT_IDS.reduce((s, id) => s + SCORE_WEIGHTS[id], 0), 100);
  assert.equal(SCORE_VERSION, "score-v2");
});

test("the rating ladder is great ≥ 75, good ≥ 55, fair ≥ 35, else poor, on the cond_rating labels", () => {
  assert.deepEqual(SCORE_RATING_LADDER, { great: 75, good: 55, fair: 35 });
  assert.equal(scoreRating(100), "great");
  assert.equal(scoreRating(75), "great");
  assert.equal(scoreRating(74), "good");
  assert.equal(scoreRating(55), "good");
  assert.equal(scoreRating(54), "fair");
  assert.equal(scoreRating(35), "fair");
  assert.equal(scoreRating(34), "poor");
  assert.equal(scoreRating(0), "poor");
});

test("every component's max is its weight and a full house scores 100 / great", () => {
  const r = computeScore(input({ depth: { baseDepthIn: 80, pctOfNormal: 140, source: "snotel" }, recent: { newSnow7dIn: 30, newSnow24hIn: 10, newSnow48hIn: 18, daysSinceSnow: 0, source: "snotel" }, forecast: { total7dIn: 24, modelCount: 9 } }));
  for (const id of SCORE_COMPONENT_IDS) assert.equal(r.components[id].max, SCORE_WEIGHTS[id], id);
  assert.equal(r.score, 100);
  assert.equal(r.rating, "great");
  assert.equal(r.scoredBy, "algorithmic");
  assert.equal(r.version, "score-v2");
  assert.equal(r.date, "2026-12-20");
});

test("nothing on file scores 0 / poor with every component sourced none", () => {
  const r = computeScore({
    date: "2026-10-20",
    depth: { baseDepthIn: null, pctOfNormal: null, source: "none" },
    recent: { newSnow7dIn: null, newSnow24hIn: null, newSnow48hIn: null, daysSinceSnow: null, source: "none" },
    forecast: null,
    quality: { tempMaxF3d: null, tempSource: "none", tags: [] },
    status: { value: "UNKNOWN", source: "none" },
  });
  assert.equal(r.score, 0);
  assert.equal(r.rating, "poor");
  for (const id of SCORE_COMPONENT_IDS) assert.equal(r.components[id].source, "none", id);
  assert.deepEqual(componentClauses(r.components), []);
});

// ── Scales anchored on RATING_THRESHOLDS ─────────────────────

test("interpolate is piecewise linear and clamped", () => {
  const a = [[0, 0], [10, 5], [20, 20]] as const;
  assert.equal(interpolate(-5, a), 0);
  assert.equal(interpolate(5, a), 2.5);
  assert.equal(interpolate(10, a), 5);
  assert.equal(interpolate(15, a), 12.5);
  assert.equal(interpolate(99, a), 20);
  assert.equal(interpolate(NaN, a), 0);
});

test("depth: 70 % (the rating's fair line) is half, 100 % (the median) is 80 % of the points, 125 % is full", () => {
  assert.equal(depthComponent({ baseDepthIn: 40, pctOfNormal: RATING_THRESHOLDS.fair.pctOfNormal, source: "snotel" }).points, 15);
  assert.equal(depthComponent({ baseDepthIn: 40, pctOfNormal: RATING_THRESHOLDS.good.pctOfNormal, source: "snotel" }).points, 24);
  assert.equal(depthComponent({ baseDepthIn: 40, pctOfNormal: 125, source: "snotel" }).points, 30);
  assert.equal(depthComponent({ baseDepthIn: 40, pctOfNormal: 300, source: "snotel" }).points, 30);
  const c = depthComponent({ baseDepthIn: 40, pctOfNormal: 110, source: "snotel" });
  assert.equal(c.source, "snotel");
  assert.match(c.basis, /110% of the station's 1991–2020 median/);
  assert.match(c.basis, /base 40 in\./);
});

test("depth without a normal: the fair / good minimum depths anchor the scale and 60 in caps at 27", () => {
  assert.equal(depthComponent({ baseDepthIn: RATING_THRESHOLDS.fair.minDepth, pctOfNormal: null, source: "model" }).points, 12);
  assert.equal(depthComponent({ baseDepthIn: RATING_THRESHOLDS.good.minDepth, pctOfNormal: null, source: "snotel" }).points, 15);
  const deep = depthComponent({ baseDepthIn: 90, pctOfNormal: null, source: "model" });
  assert.equal(deep.points, DEPTH_NO_NORMAL_CAP);
  assert.equal(deep.source, "model");
  assert.match(deep.basis, /no station normal/);
  // A model resort never gets the normal branch even if a stray pct arrives.
  assert.equal(depthComponent({ baseDepthIn: 30, pctOfNormal: 150, source: "model" }).source, "model");
  assert.equal(depthComponent({ baseDepthIn: null, pctOfNormal: null, source: "none" }).points, 0);
});

test("depth with a withheld percentage: same points, and the basis says withheld, not \"no station normal\" (audit #6c)", () => {
  // Copper Mountain on the capture day: a 10 in base, and a stored 41% the publishable rule withholds on 1.8 in of SWE.
  const plain = depthComponent({ baseDepthIn: 10, pctOfNormal: null, source: "snotel" });
  const withheld = depthComponent({ baseDepthIn: 10, pctOfNormal: null, source: "snotel", pctWithheld: true });
  assert.equal(withheld.points, plain.points);
  assert.equal(withheld.max, plain.max);
  assert.equal(withheld.source, "snotel");
  assert.equal(
    withheld.basis,
    "base 10 in. (SNOTEL); the station's percent of normal is withheld (under 2 in. of water equivalent, or outside 10–300%), so depth is scored instead and 60 in. earns 27 of 30",
  );
  assert.doesNotMatch(withheld.basis, /no station normal/);
  // A station with no stored percentage, and every model resort, keep the original sentence.
  assert.equal(plain.basis, "base 10 in. (SNOTEL); no station normal to compare with, so 60 in. earns 27 of 30");
  assert.match(depthComponent({ baseDepthIn: 10, pctOfNormal: null, source: "snotel", pctWithheld: false }).basis, /no station normal to compare with/);
  assert.match(depthComponent({ baseDepthIn: 30, pctOfNormal: null, source: "model" }).basis, /no station normal to compare with/);
  // The flag words one branch only: a publishable percentage is scored and described as before, and no depth is still no depth.
  assert.deepEqual(depthComponent({ baseDepthIn: 40, pctOfNormal: 110, source: "snotel", pctWithheld: true }), depthComponent({ baseDepthIn: 40, pctOfNormal: 110, source: "snotel" }));
  assert.equal(depthComponent({ baseDepthIn: null, pctOfNormal: null, source: "snotel", pctWithheld: true }).basis, NO_DEPTH_BASIS);
  // The whole score is unchanged, and so is the version: wording is not a formula change.
  // On a 20 in base, so the thin-base limit cannot hide a change in the points.
  const base = input({ depth: { baseDepthIn: 20, pctOfNormal: null, source: "snotel" } });
  assert.equal(scoreCap(computeScore(base).score, computeScore(base).components), null);
  assert.equal(computeScore({ ...base, depth: { ...base.depth, pctWithheld: true } }).score, computeScore(base).score);
  assert.equal(SCORE_VERSION, "score-v2");
});

test("the withheld wording quotes the publishable rule's own numbers", () => {
  // lib/score.ts restates them so it need not import lib/resort-copy.ts; this is the tie.
  assert.equal(PCT_WITHHELD_RULE, `under ${PCT_OF_NORMAL_MIN_SWE_IN} in. of water equivalent, or outside ${PCT_OF_NORMAL_MIN}–${PCT_OF_NORMAL_MAX}%`);
});

test("buildScoreInput carries pct_withheld from the report row to the depth input", () => {
  const row = { source: "snotel", updated_at: "2026-12-20T13:00:00Z", base_depth: 10, new_snow_24h: 0, new_snow_48h: 0, pct_of_normal: null, tags: [] };
  const build = (report: Parameters<typeof buildScoreInput>[0]["report"]) =>
    buildScoreInput({ date: "2026-12-20", hasStation: true, report, daily: [], forecast: null, status: { value: "UNKNOWN", source: "none" } });
  const withheld = build({ ...row, pct_withheld: true });
  assert.equal(withheld.depth.pctWithheld, true);
  assert.equal(withheld.depth.pctOfNormal, null);
  assert.match(computeScore(withheld).components.depthVsNormal.basis, /percent of normal is withheld/);
  // Absent or false: the input is exactly what it was before the flag existed.
  assert.deepEqual(build(row).depth, { baseDepthIn: 10, pctOfNormal: null, source: "snotel" });
  assert.deepEqual(build({ ...row, pct_withheld: false }).depth, { baseDepthIn: 10, pctOfNormal: null, source: "snotel" });
  assert.match(computeScore(build(row)).components.depthVsNormal.basis, /no station normal to compare with/);
  assert.equal(computeScore(withheld).score, computeScore(build(row)).score);
});

test("score-sync takes the percentage and the withheld flag from the one rule in lib/resort-copy.ts", () => {
  // Read, never imported: the script connects to the database when it loads.
  const src = readFileSync(new URL("../scripts/score-sync.ts", import.meta.url), "utf8");
  assert.match(src, /import \{ storedPctOfNormal \} from "\.\.\/lib\/resort-copy\.js"/);
  assert.match(src, /const pct = storedPctOfNormal\(pick, hasStation\);/);
  assert.match(src, /pct_of_normal: pct\.pct,/);
  assert.match(src, /pct_withheld: pct\.withheld,/);
  // Its own copy of the clamp is gone.
  assert.doesNotMatch(src, /PCT_OF_NORMAL_MIN|PCT_OF_NORMAL_MAX|function publishablePct/);
});

test("recent snow: 6 in (the 24 h great line) is 10, 12 in (the 48 h great line) is 17, 24 in is full", () => {
  const at = (n: number) => recentSnowComponent({ newSnow7dIn: n, newSnow24hIn: null, newSnow48hIn: null, daysSinceSnow: 0, source: "snotel" }).points;
  assert.equal(at(0), 0);
  assert.equal(at(RATING_THRESHOLDS.great.newSnow24h), 10);
  assert.equal(at(RATING_THRESHOLDS.great.newSnow48h), 17);
  assert.equal(at(24), 25);
  assert.equal(at(60), 25);
  // Without daily rows the report's 48 h value stands in and the basis says so.
  const fallback = recentSnowComponent({ newSnow7dIn: null, newSnow24hIn: 3, newSnow48hIn: 6, daysSinceSnow: null, source: "model" });
  assert.equal(fallback.points, 10);
  assert.match(fallback.basis, /48 h \(no daily rows yet\)/);
  assert.match(fallback.basis, /model estimate/);
  assert.equal(recentSnowComponent({ newSnow7dIn: null, newSnow24hIn: null, newSnow48hIn: null, daysSinceSnow: null, source: "snotel" }).points, 0);
});

test("forecast: 6 in is half, 20 in is full, no run is zero with source none", () => {
  assert.equal(forecastComponent({ total7dIn: 6, modelCount: 5 }).points, 10);
  assert.equal(forecastComponent({ total7dIn: 20, modelCount: 9 }).points, 20);
  assert.equal(forecastComponent({ total7dIn: 0, modelCount: 9 }).points, 0);
  const none = forecastComponent(null);
  assert.equal(none.points, 0);
  assert.equal(none.source, "none");
  assert.match(forecastComponent({ total7dIn: 3, modelCount: 1 }).basis, /median of 1 model,/);
});

test("snow quality: fresh and cold is full; warmth, age and the engine's surface tags discount it", () => {
  const recent = { newSnow7dIn: 10, newSnow24hIn: 4, newSnow48hIn: 6, daysSinceSnow: 0, source: "snotel" as const };
  const depth = { baseDepthIn: 40, pctOfNormal: null, source: "snotel" as const };
  assert.equal(snowQualityComponent({ tempMaxF3d: 20, tempSource: "snotel", tags: [] }, recent, depth).points, 15);
  // 7 days old, 45°F: 0.65 × 0.725 × 15.
  const stale = snowQualityComponent({ tempMaxF3d: 45, tempSource: "snotel", tags: [] }, { ...recent, daysSinceSnow: 7 }, depth);
  assert.equal(stale.points, 7.1);
  assert.match(stale.basis, /7 days since the last snow day/);
  assert.match(stale.basis, /3-day high 45°F \(SNOTEL\)/);
  // Rain at base halves it; icy 0.6; the stronger discount wins.
  assert.equal(snowQualityComponent({ tempMaxF3d: 20, tempSource: "snotel", tags: ["Icy", "Rain at Base"] }, recent, depth).points, 7.5);
  // A powder-day tag floors freshness at 0.9 even when the daily rows say it has been a while.
  assert.equal(snowQualityComponent({ tempMaxF3d: 20, tempSource: "snotel", tags: ["Powder Day"] }, { ...recent, daysSinceSnow: 14 }, depth).points, 13.5);
  // Unknown freshness and temperature: 0.5 × 0.9.
  assert.equal(snowQualityComponent({ tempMaxF3d: null, tempSource: "none", tags: [] }, { ...recent, daysSinceSnow: null, newSnow24hIn: 0 }, depth).points, 6.8);
  assert.equal(snowQualityComponent({ tempMaxF3d: null, tempSource: "none", tags: [] }, { ...recent, source: "none" }, { ...depth, source: "none" }).source, "none");
});

test("operating status: OPEN full, PRE_SEASON and CLOSED_TODAY half, OFF_SEASON and UNKNOWN none", () => {
  assert.deepEqual(STATUS_POINTS, { OPEN: 10, CLOSED_TODAY: 5, PRE_SEASON: 5, OFF_SEASON: 0, UNKNOWN: 0 });
  const open = statusComponent({ value: "OPEN", source: "operator" });
  assert.equal(open.points, 10);
  assert.equal(open.source, "operator");
  assert.match(open.basis, /^open \(operator feed or confirmed date\)/);
  const pre = statusComponent({ value: "PRE_SEASON", source: "profile" });
  assert.equal(pre.points, 5);
  assert.match(pre.basis, /projected date/);
  assert.equal(statusComponent({ value: "UNKNOWN", source: "none" }).points, 0);
});

// ── Inputs from rows ─────────────────────────────────────────

const DAILY = [
  { date: "2026-12-14", snowDepthIn: 40, sweIn: null, newSnowIn: 0, qcFlag: "valid", tempMaxF: 30 },
  { date: "2026-12-15", snowDepthIn: 44, sweIn: null, newSnowIn: 4, qcFlag: "valid", tempMaxF: 28 },
  { date: "2026-12-16", snowDepthIn: 44, sweIn: null, newSnowIn: 0, qcFlag: "valid", tempMaxF: 31 },
  { date: "2026-12-17", snowDepthIn: 43, sweIn: null, newSnowIn: 0, qcFlag: "valid", tempMaxF: 36 },
  { date: "2026-12-18", snowDepthIn: 49, sweIn: null, newSnowIn: 6, qcFlag: "valid", tempMaxF: 25 },
  { date: "2026-12-19", snowDepthIn: 50, sweIn: null, newSnowIn: 1, qcFlag: "valid", tempMaxF: 27 },
  { date: "2026-12-20", snowDepthIn: 50, sweIn: null, newSnowIn: 0, qcFlag: "valid", tempMaxF: 29 },
  { date: "2026-12-21", snowDepthIn: 58, sweIn: null, newSnowIn: 8, qcFlag: "valid", tempMaxF: 20 },
];

test("a dry spell scores the same in a 30-day backfill and a single nightly run", () => {
  const date = "2026-12-30";
  const rows = Array.from({ length: 30 }, (_, i) => ({
    ...DAILY[0], date: `2026-12-${String(i + 1).padStart(2, "0")}`, newSnowIn: i === 1 ? 4 : 0,
  }));
  const build = (daily: typeof rows) => buildScoreInput({
    date, hasStation: true, report: null, daily, forecast: null, status: { value: "UNKNOWN", source: "none" },
  });
  const nightly = build(rows.slice(-15)); // the scored date plus 14 preceding dates
  assert.equal(nightly.recent.daysSinceSnow, 14);
  assert.deepEqual(build(rows), nightly);
  assert.deepEqual(computeScore(build(rows)), computeScore(nightly));
});

test("row helpers: 7-day sum, days since a snow day and the 3-day high respect the scored date", () => {
  assert.equal(sumNewSnow(DAILY, "2026-12-14", "2026-12-20"), 11);
  assert.equal(daysSinceSnowDay(DAILY, "2026-12-20"), 1);
  assert.equal(daysSinceSnowDay(DAILY, "2026-12-17"), 2);
  assert.equal(daysSinceSnowDay(DAILY, "2026-12-13"), null);
  assert.equal(tempMax3d(DAILY, "2026-12-20"), 29);
  assert.equal(tempMax3d(DAILY, "2026-12-17"), 36);
  // Rows without a stored new_snow_in get it derived from the depth deltas.
  const derived = DAILY.map((r) => ({ ...r, newSnowIn: null }));
  assert.equal(sumNewSnow(derived, "2026-12-14", "2026-12-20"), null, "sumNewSnow reads what it is given");
  const built = buildScoreInput({ date: "2026-12-20", hasStation: true, report: null, daily: derived, forecast: null, status: { value: "UNKNOWN", source: "none" } });
  assert.equal(built.recent.newSnow7dIn, 11);
});

test("buildScoreInput: a SNOTEL report with a stored blend, and a model resort falling back to the blend's high", () => {
  const snotel = buildScoreInput({
    date: "2026-12-20",
    hasStation: true,
    report: { source: "snotel", updated_at: "2026-12-20T13:00:00Z", base_depth: "50", new_snow_24h: 0, new_snow_48h: 1, pct_of_normal: 112, tags: ["Bluebird"] },
    daily: DAILY,
    forecast: { total7dCm: 25.4, modelCount: 8, tempMaxC: -4 },
    status: { value: "OPEN", source: "operator" },
  });
  assert.equal(snotel.depth.source, "snotel");
  assert.equal(snotel.depth.baseDepthIn, 50);
  assert.equal(snotel.depth.pctOfNormal, 112);
  assert.equal(snotel.recent.newSnow7dIn, 11);
  assert.equal(snotel.recent.daysSinceSnow, 1);
  assert.deepEqual(snotel.forecast, { total7dIn: 10, modelCount: 8 });
  assert.equal(snotel.quality.tempMaxF3d, 29);
  assert.equal(snotel.quality.tempSource, "snotel");
  const r = computeScore(snotel);
  assert.equal(r.components.depthVsNormal.points, 26.9);
  assert.equal(r.components.recentSnow7d.points, 15.8);
  assert.equal(r.components.forecast7d.points, 14);
  assert.equal(r.components.operatingStatus.points, 10);
  assert.equal(r.score, 82);
  assert.equal(r.rating, "great");

  const model = buildScoreInput({
    date: "2026-12-20",
    hasStation: false,
    report: { source: "open_meteo", updated_at: "2026-12-20T13:00:00Z", base_depth: 30, new_snow_24h: 2, new_snow_48h: 5, pct_of_normal: null, tags: [] },
    daily: DAILY.map((r) => ({ ...r, tempMaxF: null })),
    forecast: { total7dCm: 10, modelCount: 7, tempMaxC: 2 },
    status: { value: "PRE_SEASON", source: "profile" },
  });
  assert.equal(model.depth.source, "model");
  assert.equal(model.quality.tempMaxF3d, 36);
  assert.equal(model.quality.tempSource, "model");
  assert.equal(computeScore(model).components.depthVsNormal.source, "model");
  assert.equal(reportScoreSource("manual", false), "operator");
  assert.equal(reportScoreSource("pipeline", true), "derived");
  assert.equal(reportScoreSource("snotel", false), "derived");
  assert.equal(reportScoreSource(null, true), "none");
});

test("buildScoreInput suppresses nonpositive Open-Meteo depths so they cannot cap the score while preserving station zero and string depths", () => {
  const baseArgs = {
    date: "2026-12-20",
    daily: [],
    forecast: { total7dCm: 50, modelCount: 9, tempMaxC: -4 },
    status: { value: "OPEN" as const, source: "operator" as const },
  };
  for (const rawDepth of [0, "0", -2, "-2"] as const) {
    const built = buildScoreInput({
      ...baseArgs,
      hasStation: false,
      report: { source: "open_meteo", updated_at: "2026-12-20T13:00:00Z", base_depth: rawDepth, new_snow_24h: 4, new_snow_48h: 10, pct_of_normal: null, tags: ["Powder Day"] },
    });
    assert.equal(built.depth.baseDepthIn, null, `rawDepth=${String(rawDepth)}`);
    const scored = computeScore(built);
    assert.equal(scored.components.depthVsNormal.source, "none");
    assert.ok(scored.score > THIN_BASE_MAX_SCORE, `expected uncapped score, got ${scored.score}`);
    assert.equal(scoreCap(scored.score, scored.components), null);
  }
  const positiveModel = buildScoreInput({
    ...baseArgs,
    hasStation: false,
    report: { source: "open_meteo", updated_at: "2026-12-20T13:00:00Z", base_depth: "2", new_snow_24h: 4, new_snow_48h: 10, pct_of_normal: null, tags: ["Powder Day"] },
  });
  assert.equal(positiveModel.depth.baseDepthIn, 2);
  const cappedModel = computeScore(positiveModel);
  assert.equal(cappedModel.score, THIN_BASE_MAX_SCORE);
  assert.equal(scoreCap(cappedModel.score, cappedModel.components)?.reason, THIN_BASE_MODEL_REASON);

  for (const rawDepth of [0, -0, "0"] as const) {
    const built = buildScoreInput({
      ...baseArgs,
      hasStation: true,
      report: { source: "snotel", updated_at: "2026-12-20T13:00:00Z", base_depth: rawDepth, new_snow_24h: 4, new_snow_48h: 10, pct_of_normal: 137, tags: ["Powder Day"] },
    });
    assert.equal(Object.is(built.depth.baseDepthIn, 0), true, `rawDepth=${String(rawDepth)}`);
    const scored = computeScore(built);
    assert.equal(scored.score, THIN_BASE_MAX_SCORE);
    assert.equal(scoreCap(scored.score, scored.components)?.reason, THIN_BASE_REASON);
  }
  const stringSnotel = buildScoreInput({
    ...baseArgs,
    hasStation: true,
    report: { source: "snotel", updated_at: "2026-12-20T13:00:00Z", base_depth: "50", new_snow_24h: 4, new_snow_48h: 10, pct_of_normal: 112, tags: [] },
  });
  assert.equal(stringSnotel.depth.baseDepthIn, 50);
});

// ── The thin-base limit (score-v2) ───────────────────────────

const snotelBase = (baseDepthIn: number | null, pctOfNormal: number | null = 137): ScoreInput["depth"] => ({ baseDepthIn, pctOfNormal, source: "snotel" });

test("the thin-base line is the engine's early-season minimum, and the limit is the top of fair", () => {
  assert.equal(THIN_BASE_IN, RATING_THRESHOLDS.fair.earlySeasonMinDepth);
  assert.equal(THIN_BASE_IN, 12);
  assert.equal(THIN_BASE_MAX_SCORE, 54);
  assert.equal(scoreRating(THIN_BASE_MAX_SCORE), "fair");
  assert.equal(scoreRating(THIN_BASE_MAX_SCORE + 1), "good");
  assert.equal(THIN_BASE_REASON, "the base is under 12 in.");
});

test("a base under 12 in cannot score better than fair: the two resorts that prompted it", () => {
  // Aspen Mountain, 2026-12-10: 137 % of normal on 11 in of snow summed to 61, "good".
  const aspen = computeScore(input({ depth: snotelBase(11), recent: { newSnow7dIn: 2, newSnow24hIn: 0, newSnow48hIn: 0, daysSinceSnow: 4, source: "snotel" }, forecast: { total7dIn: 3.7, modelCount: 7 }, quality: { tempMaxF3d: 30, tempSource: "snotel", tags: [] } }));
  assert.equal(aspen.score, 54);
  assert.equal(aspen.rating, "fair");
  // Whistler Blackcomb the same day: 2 in of modelled base under a big forecast.
  const whistler = computeScore(input({ depth: { baseDepthIn: 2, pctOfNormal: null, source: "model" }, recent: { newSnow7dIn: 5, newSnow24hIn: 1, newSnow48hIn: 2, daysSinceSnow: 0, source: "model" }, forecast: { total7dIn: 24, modelCount: 7 }, quality: { tempMaxF3d: 28, tempSource: "model", tags: [] } }));
  assert.equal(whistler.score, 54);
  assert.equal(whistler.rating, "fair");
  // The components keep every point they earned, so "why" still adds up to the larger number.
  assert.equal(aspen.components.depthVsNormal.points, 30);
  assert.equal(whistler.components.forecast7d.points, 20);
});

test("the limit reads the base as it is printed, and only a known one", () => {
  const at = (depth: ScoreInput["depth"]) => computeScore(input({ depth })).score;
  assert.ok(at(snotelBase(12)) > 54, "12 in is not thin");
  assert.equal(at(snotelBase(11.9)), 54);
  assert.ok(at(snotelBase(11.96)) > 54, "11.96 in prints as 12 in., so it is not called under 12");
  assert.equal(at(snotelBase(0)), 54, "bare ground is a known base");
  assert.ok(at(snotelBase(null)) > 54, "no depth on file is not a thin base");
  assert.equal(isThinBase({ baseDepthIn: 5, pctOfNormal: null, source: "none" }), false, "no report, no base to judge");
});

test("a storm on a thin base is held too, and a score under the limit is left alone", () => {
  const storm = computeScore(input({ depth: snotelBase(11), recent: { newSnow7dIn: 30, newSnow24hIn: 10, newSnow48hIn: 18, daysSinceSnow: 0, source: "snotel" } }));
  assert.equal(storm.score, 54);
  const quiet = (baseDepthIn: number) => input({ depth: { baseDepthIn, pctOfNormal: 40, source: "snotel" }, recent: { newSnow7dIn: 0, newSnow24hIn: 0, newSnow48hIn: 0, daysSinceSnow: 12, source: "snotel" }, forecast: null });
  const thin = computeScore(quiet(8));
  assert.ok(thin.score < 54);
  assert.equal(thin.score, computeScore(quiet(40)).score, "the limit is a ceiling, not a penalty");
  assert.equal(scoreCap(thin.score, thin.components), null);
});

test("scoreCap says what held a stored score, and stays quiet when nothing did", () => {
  const held = computeScore(input({ depth: snotelBase(11) }));
  const stored = parseStoredComponents(JSON.parse(JSON.stringify(held.components)));
  const cap = scoreCap(held.score, stored);
  assert.deepEqual(cap, { max: 54, uncapped: computeScore(input({ depth: snotelBase(40) })).score, reason: THIN_BASE_REASON });
  const free = computeScore(input());
  assert.equal(scoreCap(free.score, free.components), null);
  // A v1 row scored on the same thin base is its own plain sum.
  assert.equal(scoreCap(cap!.uncapped, stored), null);
  // A row that lost its components proves nothing, and neither does a gap the limit cannot have made.
  assert.equal(scoreCap(54, parseStoredComponents(null)), null);
  assert.equal(scoreCap(50, stored), null);
});

test("an exact 54 that nothing held is a plain sum", () => {
  const components = parseStoredComponents({
    depthVsNormal: { points: 20, max: 30, basis: "x", source: "snotel" },
    recentSnow7d: { points: 10, max: 25, basis: "x", source: "snotel" },
    forecast7d: { points: 4.4, max: 20, basis: "x", source: "model" },
    snowQuality: { points: 10, max: 15, basis: "x", source: "derived" },
    operatingStatus: { points: 10, max: 10, basis: "x", source: "operator" },
  });
  assert.equal(scoreCap(54, components), null);
});

// ── Stored rows and copy ─────────────────────────────────────

test("a limit on a modelled depth names the weather model, never the resort's own base", () => {
  // Whistler Blackcomb on 2026-12-10: open, no station, the model's grid cell at 2 in.
  for (const baseDepthIn of [0, 2]) {
    const held = computeScore(input({ depth: { baseDepthIn, pctOfNormal: null, source: "model" } }));
    const cap = scoreCap(held.score, held.components);
    assert.equal(cap?.reason, THIN_BASE_MODEL_REASON);
    assert.match(scoreSentence({ name: "Whistler Blackcomb", slug: "whistler-blackcomb" }, { ...held, cap }).text, /is 54 of 100 \(fair\), held there because the weather model puts the base under 12 in\.: /);
  }
});

test("a past day scored again keeps the status it was recorded with; a day with none is scored from the dates", () => {
  // Big White, 2026-12-06: the lift feed showed it open and it has no opening date, so the dates alone say unknown.
  const live = computeScore(input({ status: { value: "OPEN", source: "operator" } }));
  const recorded = recordedStatus(JSON.parse(JSON.stringify(live.components)));
  assert.deepEqual(recorded, live.components.operatingStatus);
  const again = computeScore(input({ status: { value: "UNKNOWN", source: "none", recorded } }));
  assert.deepEqual(again, live);
  for (const recordedNone of [null, undefined]) {
    assert.equal(computeScore(input({ status: { value: "UNKNOWN", source: "none", recorded: recordedNone } })).components.operatingStatus.points, 0);
  }
  // A status recorded as unknown is a record too; a row without the component is not.
  const unknown = computeScore(input({ status: { value: "UNKNOWN", source: "none" } }));
  assert.equal(recordedStatus(unknown.components)?.points, 0);
  const open = live.components.operatingStatus;
  for (const raw of [null, undefined, "x", {}, { operatingStatus: {} }, { operatingStatus: { points: 10 } }]) assert.equal(recordedStatus(raw), null);
  // Nor is one the scorer could not have written: it falls back to the dates rather than score on it.
  for (const bad of [{ points: 25 }, { points: -5 }, { points: Number.NaN }, { points: 5 }, { source: undefined }, { source: "snotel" }, { basis: "not recorded" }]) {
    assert.equal(recordedStatus({ operatingStatus: { ...open, ...bad } }), null, JSON.stringify(bad));
  }
  for (const value of ["OPEN", "CLOSED_TODAY", "PRE_SEASON", "OFF_SEASON", "UNKNOWN"] as const) {
    for (const source of ["operator", "profile", "none"] as const) {
      const { components } = computeScore(input({ status: { value, source } }));
      assert.deepEqual(recordedStatus(JSON.parse(JSON.stringify(components))), components.operatingStatus);
    }
  }
});

test("parseStoredComponents rebuilds every id from jsonb and fills gaps as empty", () => {
  const r = computeScore(input());
  const back = parseStoredComponents(JSON.parse(JSON.stringify(r.components)));
  assert.deepEqual(back, r.components);
  const partial = parseStoredComponents({ depthVsNormal: { points: 12, max: 30, basis: "x", source: "snotel" }, junk: 1 });
  assert.equal(partial.depthVsNormal.points, 12);
  assert.equal(partial.forecast7d.points, 0);
  assert.equal(partial.forecast7d.source, "none");
  assert.equal(partial.forecast7d.max, 20);
  assert.equal(parseStoredComponents(null).operatingStatus.basis, "not recorded");
});

test("depthComponent explains missing station or model depth without hiding genuine station zeros", () => {
  const expected = "No station or model depth was available for this score. Resort reports are shown separately.";
  assert.equal(NO_DEPTH_BASIS, expected);
  assert.deepEqual(depthComponent({ baseDepthIn: null, pctOfNormal: null, source: "none" }), {
    points: 0,
    max: 30,
    basis: expected,
    source: "none",
  });
  const suppressed = computeScore(buildScoreInput({
    date: "2026-12-20",
    hasStation: false,
    report: { source: "open_meteo", updated_at: "2026-12-20T13:00:00Z", base_depth: 0, new_snow_24h: 0, new_snow_48h: 0, pct_of_normal: null, tags: [] },
    daily: [],
    forecast: null,
    status: { value: "OPEN", source: "operator" },
  }));
  assert.deepEqual(suppressed.components.depthVsNormal, { points: 0, max: 30, basis: expected, source: "none" });
  const stationZero = depthComponent({ baseDepthIn: 0, pctOfNormal: null, source: "snotel" });
  assert.equal(stationZero.source, "snotel");
  assert.equal(stationZero.points, 0);
  assert.equal(stationZero.basis, "base 0 in. (SNOTEL); no station normal to compare with, so 60 in. earns 27 of 30");
});

test("parseStoredComponents normalizes only the exact historical no-depth row", () => {
  const legacy = { points: 0, max: 30, basis: "no base depth on file", source: "none" };
  const raw = { depthVsNormal: { ...legacy } };
  const normalized = parseStoredComponents(raw);
  assert.deepEqual(normalized.depthVsNormal, { points: 0, max: 30, basis: NO_DEPTH_BASIS, source: "none" });
  assert.equal(raw.depthVsNormal.basis, "no base depth on file");

  for (const patch of [{ source: "snotel" }, { source: "model" }, { points: 5 }, { points: NaN }, { source: undefined }, { basis: "not recorded" }]) {
    const original = { ...legacy, ...patch };
    assert.equal(parseStoredComponents({ depthVsNormal: original }).depthVsNormal.basis, original.basis);
  }
  assert.equal(parseStoredComponents({ recentSnow7d: legacy }).recentSnow7d.basis, legacy.basis);
});

test("the tagline is dated by the score day, names the resort with a link and lists the components strongest first", () => {
  const r = computeScore(input());
  const q = scoreSentence({ name: "Alta Ski Area", slug: "alta" }, r);
  assert.equal(q.asOf, null);
  assert.equal(q.href, "/resorts/alta");
  assert.match(q.text, /^As of Dec 20, Alta Ski Area's PeakCam Snow Score is \d+ of 100 \((great|good|fair|poor)\): /);
  assert.match(q.text, /operating status 10 of 10/);
  assert.ok(q.text.endsWith("."));
  assert.ok(!q.text.endsWith(".."));
  assert.doesNotMatch(q.text, /held there/);
  const held = computeScore(input({ depth: snotelBase(11) }));
  const heldText = scoreSentence({ name: "Aspen Mountain", slug: "aspen-mountain" }, { ...held, cap: scoreCap(held.score, held.components) }).text;
  assert.match(heldText, /^As of Dec 20, Aspen Mountain's PeakCam Snow Score is 54 of 100 \(fair\), held there because the base is under 12 in\.: .*depth vs normal 30 of 30/);
  const empty = scoreSentence({ name: "Nowhere", slug: "nowhere" }, { date: "2026-10-20", score: 0, rating: "poor", components: { depthVsNormal: { points: 0, max: 30, source: "none" } } });
  assert.match(empty.text, /no component has data behind it yet\.$/);
});

test("the leaders sentence names up to three resorts with the first score spelled out and says so when there are none", () => {
  const q = scoreLeadersSentence([
    { name: "Alta", slug: "alta", score: 82, date: "2026-12-20" },
    { name: "Snowbird", slug: "snowbird", score: 79, date: "2026-12-20" },
    { name: "Brighton", slug: "brighton", score: 76, date: "2026-12-19" },
    { name: "Solitude", slug: "solitude", score: 70, date: "2026-12-20" },
  ]);
  assert.equal(q.text, "As of Dec 20, the best PeakCam Snow Scores are Alta (82 of 100), Snowbird (79) and Brighton (76).");
  assert.equal(q.segments.filter((s) => s.href).length, 3);
  assert.equal(scoreLeadersSentence([{ name: "Alta", slug: "alta", score: 82, date: "2026-12-20" }]).text, "As of Dec 20, the best PeakCam Snow Score is Alta (82 of 100).");
  assert.match(scoreLeadersSentence([]).text, /No PeakCam Snow Scores yet/);
});
