import { computeSnotelRating } from "./conditions-engine";
import { computeConditionRating, RATING_RULE_COPY, RATING_RULE_SUMMARY, RATING_THRESHOLDS } from "./conditions-engine";
import { test } from "node:test";
import assert from "node:assert";
import { readFileSync } from "node:fs";
import {
  computeTrend,
  computeConditions,
  computeUserScore,
  normalizeVisibility,
  normalizeWind,
  normalizeSnowQuality,
  normalizeTrailConditions,
  VISIBILITY_SCORES,
  WIND_SCORES,
  VISIBILITY_SCORE_MAX,
  WIND_SCORE_MAX,
  type ConditionsInput,
  type UserConditionReport,
} from "./conditions-engine";

test("computeTrend uses the default 0.5in threshold when none is passed", () => {
  assert.strictEqual(computeTrend([10, 10.3, 10.6]), "rising"); // delta 0.6 > 0.5
  assert.strictEqual(computeTrend([10, 10.2, 10.3]), "stable"); // delta 0.3 <= 0.5
});

test("computeTrend accepts a custom threshold", () => {
  // A 1.5in swing is "rising" under the default 0.5in threshold...
  assert.strictEqual(computeTrend([20, 21, 21.5]), "rising");
  // ...but "stable" under a 2.0in threshold meant for depth-series data.
  assert.strictEqual(computeTrend([20, 21, 21.5], 2.0), "stable");
});

test("computeTrend still requires 3+ valid values regardless of threshold", () => {
  assert.strictEqual(computeTrend([20, 30], 2.0), "stable");
  assert.strictEqual(computeTrend([null, null], 2.0), "stable");
});

test("computeConditions threads a custom history7d.thresholdIn through to trend7d", () => {
  const input: ConditionsInput = {
    current: { snowDepthIn: 40, sweIn: null, newSnow24h: 0, newSnow48h: 0 },
    normals: { medianSweIn: null, pctile10SweIn: null, pctile90SweIn: null },
    history7d: { sweValues: [38, 39, 40], thresholdIn: 5.0 }, // 2in swing, under a 5in threshold
    forecast: { snowInchesNext48h: 0, maxHighTemp48h: 30 },
  };
  const result = computeConditions(input);
  assert.strictEqual(result.trend7d, "stable");
});


test("fresh snow cannot produce a good rating without a substantial base", () => {
  const input: ConditionsInput = {
    current: { snowDepthIn: 2, sweIn: null, newSnow24h: 2, newSnow48h: 2 },
    normals: { medianSweIn: null, pctile10SweIn: null, pctile90SweIn: null },
    history7d: { sweValues: [] },
    forecast: { snowInchesNext48h: 0, maxHighTemp48h: 74 },
  };
  assert.strictEqual(computeConditions(input).condRating, "poor");
});

test("GOOD requires recent snow and a known substantial base", () => {
  assert.equal(computeSnotelRating(2, 2, 30, null), "good");
  assert.equal(computeSnotelRating(2, 2, 24, null), "good");
  assert.equal(computeSnotelRating(2, 2, 23, null), "fair");
  assert.equal(computeSnotelRating(0, 0, 30, 100), "fair");
});
test("unknown or early-season (12-19in) depth with fresh snow remains FAIR, not POOR or GOOD", () => {
  assert.equal(computeSnotelRating(4, 4, null, null), "fair");
  assert.equal(computeSnotelRating(2, 2, 14, null), "fair");
  assert.equal(computeSnotelRating(0, 0, 14, null), "poor");
  assert.equal(computeSnotelRating(0, 0, null, null), "poor");
});
test("GREAT retains the existing depth-blind threshold", () => {
  assert.equal(computeSnotelRating(6, 6, 2, null), "great");
});

// ── The published rule against the code (audit #2) ───────────
//
// /methodology renders RATING_RULE_COPY. These tests hold the words and the
// function together: the first pins the exact sentences a reader sees, the
// ones after it walk computeSnotelRating(new24, new48, depth, pct) across every
// boundary those sentences name. If a threshold or the order of the tests
// changes, both the prose here and a row below must change with it.

test("RATING_RULE_COPY is the exact prose /methodology prints for each tier", () => {
  assert.deepStrictEqual(RATING_RULE_COPY, {
    great: "at least 6 inches of new snow in 24 hours, or at least 12 in 48 hours, whatever the base",
    good: "at least 2 inches of new snow in 24 hours on a base of 24 inches or more",
    fair:
      "at least 2 inches of new snow in 24 hours on a base of 12 inches or more (or with no depth reading); failing that, " +
      "a base of 20 inches or more, unless the station's snowpack is below 70% of normal for the date",
    poor: "everything else, including new snow short of the Great amounts on a base thinner than 12 inches",
  });
});

test("rule prose, Great: at least 6 in. in 24 h, or at least 12 in 48 h, whatever the base", () => {
  assert.equal(computeSnotelRating(6, 0, 0, null), "great");
  assert.equal(computeSnotelRating(0, 12, 0, null), "great");
  assert.equal(computeSnotelRating(6, 6, null, null), "great"); // "whatever the base" includes no reading
  // One inch short on both windows is not Great, however deep or far above normal.
  assert.equal(computeSnotelRating(5, 11, 30, 150), "good");
  assert.equal(computeSnotelRating(5, 11, null, null), "fair");
});

test("rule prose, Good: at least 2 in. in 24 h on a base of 24 in. or more", () => {
  assert.equal(computeSnotelRating(2, 2, 24, null), "good");
  assert.equal(computeSnotelRating(2, 2, 23, null), "fair");
  assert.equal(computeSnotelRating(1, 1, 24, null), "fair");
  // "Before on-mountain reports are blended in, a deep base on its own never rates above Fair, however far above normal it sits."
  assert.equal(computeSnotelRating(0, 0, 60, 200), "fair");
  assert.equal(computeSnotelRating(1, 3, 120, 300), "fair");
});

test("rule prose, Fair on new snow: at least 2 in. in 24 h on a base of 12 in. or more", () => {
  assert.equal(computeSnotelRating(2, 2, 12, null), "fair");
  assert.equal(computeSnotelRating(2, 2, 11, null), "poor");
  // The percent-of-normal veto belongs to the base-only route, not this one.
  assert.equal(computeSnotelRating(2, 2, 12, 10), "fair");
  assert.equal(computeSnotelRating(2, 2, 23, 10), "fair");
  // "(or with no depth reading)": the same 24-hour amount, never the 48-hour one.
  assert.equal(computeSnotelRating(2, 2, null, null), "fair");
  assert.equal(computeSnotelRating(1, 1, null, null), "poor");
  assert.equal(computeSnotelRating(0, 4, null, null), "poor");
  assert.equal(computeSnotelRating(2, 2, null, 10), "fair"); // no veto on this route
});

test("rule prose, Fair on base alone: 20 in. or more, unless the station is below 70% of normal", () => {
  assert.equal(computeSnotelRating(0, 0, 20, 70), "fair");
  assert.equal(computeSnotelRating(0, 0, 20, 69), "poor");
  assert.equal(computeSnotelRating(0, 0, 19, 150), "poor");
  assert.equal(computeSnotelRating(1, 1, 20, 70), "fair");
  // "Where there is no percentage to check … that base rates Fair."
  assert.equal(computeSnotelRating(0, 0, 20, null), "fair");
  assert.equal(computeSnotelRating(0, 0, 19, null), "poor");
  // The veto reaches every depth: a deep base at 69% is Poor without new snow.
  assert.equal(computeSnotelRating(0, 0, 90, 69), "poor");
});

test("rule prose, Poor: everything else, including sub-Great new snow on a base under 12 in.", () => {
  assert.equal(computeSnotelRating(5, 11, 11, null), "poor");
  assert.equal(computeSnotelRating(5, 11, 0, 150), "poor");
  assert.equal(computeSnotelRating(0, 0, null, null), "poor");
  assert.equal(computeSnotelRating(0, 0, null, 150), "poor");
  assert.equal(computeSnotelRating(0, 0, 0, null), "poor");
});

test("rule prose, the order of the tests: a Great amount on a Good-sized base is Great", () => {
  // "The tests run in this order and the first one that passes wins."
  assert.equal(computeSnotelRating(6, 6, 30, null), "great");
  assert.equal(computeSnotelRating(6, 0, 24, null), "great");
  assert.equal(computeSnotelRating(0, 12, 24, null), "great");
  // Good is tested before Fair: 2 in. on a 24 in. base passes both Fair routes too.
  assert.equal(computeSnotelRating(2, 2, 24, 100), "good");
});

test("rule prose, the percent-of-normal veto reaches the base-only Fair and nothing else", () => {
  // "Percent of normal enters the rating in that one place, as a veto."
  assert.equal(computeSnotelRating(6, 6, 30, 10), "great");
  assert.equal(computeSnotelRating(0, 12, 30, 10), "great");
  assert.equal(computeSnotelRating(2, 2, 24, 10), "good");
  assert.equal(computeSnotelRating(2, 2, null, 10), "fair");
  assert.equal(computeSnotelRating(2, 2, 20, 10), "fair"); // new snow rates it; the base-only route is never reached
  assert.equal(computeSnotelRating(1, 1, 30, 10), "poor"); // under 2 in. is no new-snow route: the veto applies
});

test("rule prose, tenths of an inch: the rating compares the values as given and rounds nothing", () => {
  // "A model resort can therefore show 6 inches of new snow and not rate Great,
  // because the model estimate was 5.5." scripts/model-sync.ts rates the
  // model's 0.1 in values and stores whole inches; the first number in each
  // comment is what the site would show.
  assert.equal(computeSnotelRating(5.5, 5.5, 30, null), "good"); // 6 in. new: not Great
  assert.equal(computeSnotelRating(5.9, 11.9, 30, null), "good"); // 6 and 12 in.: not Great
  assert.equal(computeSnotelRating(1.5, 1.5, 24, null), "fair"); // 2 in. new: not Good
  assert.equal(computeSnotelRating(2, 2, 23.5, null), "fair"); // 24 in. base: not Good
  assert.equal(computeSnotelRating(2, 2, 11.5, null), "poor"); // 12 in. base: not Fair
  assert.equal(computeSnotelRating(0, 0, 19.5, null), "poor"); // 20 in. base: not Fair
  assert.equal(computeSnotelRating(0, 0, 20, 69.5), "poor"); // 70 %: still vetoed
});

test("the rule's boundaries sit on RATING_THRESHOLDS, the numbers the prose is built from", () => {
  const t = RATING_THRESHOLDS;
  const DEEP = 999;
  // great
  assert.equal(computeSnotelRating(t.great.newSnow24h, 0, null, null), "great");
  assert.equal(computeSnotelRating(0, t.great.newSnow48h, null, null), "great");
  assert.notEqual(computeSnotelRating(t.great.newSnow24h - 1, t.great.newSnow48h - 1, DEEP, DEEP), "great");
  // good
  assert.equal(computeSnotelRating(t.good.newSnow24h, 0, t.good.minDepth, null), "good");
  assert.notEqual(computeSnotelRating(t.good.newSnow24h, 0, t.good.minDepth - 1, null), "good");
  assert.notEqual(computeSnotelRating(t.good.newSnow24h - 1, 0, DEEP, DEEP), "good");
  // fair on new snow
  assert.equal(computeSnotelRating(t.good.newSnow24h, 0, t.fair.earlySeasonMinDepth, 0), "fair");
  assert.equal(computeSnotelRating(t.good.newSnow24h, 0, t.fair.earlySeasonMinDepth - 1, null), "poor");
  // fair on base alone
  assert.equal(computeSnotelRating(0, 0, t.fair.minDepth, t.fair.pctOfNormal), "fair");
  assert.equal(computeSnotelRating(0, 0, t.fair.minDepth, t.fair.pctOfNormal - 1), "poor");
  assert.equal(computeSnotelRating(0, 0, t.fair.minDepth - 1, null), "poor");
  // good.pctOfNormal is the Snow Score's anchor, not a rating threshold (#68).
  assert.equal(computeSnotelRating(0, 0, DEEP, t.good.pctOfNormal), "fair");
});

test("every rating threshold is printed in the rule copy, and the dead 100% line is not", () => {
  const t = RATING_THRESHOLDS;
  const has = (text: string, phrase: string) => assert.ok(text.includes(phrase), `"${phrase}" missing from: ${text}`);
  has(RATING_RULE_COPY.great, `${t.great.newSnow24h} inches of new snow in 24 hours`);
  has(RATING_RULE_COPY.great, `${t.great.newSnow48h} in 48 hours`);
  has(RATING_RULE_COPY.good, `${t.good.newSnow24h} inches of new snow in 24 hours`);
  has(RATING_RULE_COPY.good, `base of ${t.good.minDepth} inches or more`);
  has(RATING_RULE_COPY.fair, `${t.good.newSnow24h} inches of new snow in 24 hours`);
  has(RATING_RULE_COPY.fair, `base of ${t.fair.earlySeasonMinDepth} inches or more (or with no depth reading)`);
  has(RATING_RULE_COPY.fair, `base of ${t.fair.minDepth} inches or more`);
  has(RATING_RULE_COPY.fair, `below ${t.fair.pctOfNormal}% of normal`);
  has(RATING_RULE_COPY.poor, `thinner than ${t.fair.earlySeasonMinDepth} inches`);
  for (const text of [...Object.values(RATING_RULE_COPY), RATING_RULE_SUMMARY]) {
    assert.doesNotMatch(text, new RegExp(`\\b${t.good.pctOfNormal}\\s?%`), "the rating no longer has a 100% of normal line");
  }
  // The API one-liner (the snow.rating schema description) carries the same seven numbers.
  has(RATING_RULE_SUMMARY, `great = new snow ≥ ${t.great.newSnow24h} in in 24 h or ≥ ${t.great.newSnow48h} in in 48 h`);
  has(RATING_RULE_SUMMARY, `good = ≥ ${t.good.newSnow24h} in in 24 h on a base ≥ ${t.good.minDepth} in`);
  has(RATING_RULE_SUMMARY, `fair = ≥ ${t.good.newSnow24h} in in 24 h on a base ≥ ${t.fair.earlySeasonMinDepth} in (or with no depth reading)`);
  has(RATING_RULE_SUMMARY, `or a base ≥ ${t.fair.minDepth} in unless the station is below ${t.fair.pctOfNormal} % of normal`);
});

test("/methodology renders the rule from RATING_RULE_COPY and has dropped the pre-#68 sentence", () => {
  const src = readFileSync(new URL("../app/methodology/page.tsx", import.meta.url), "utf8");
  assert.match(src, /import \{[^}]*\bRATING_RULE_COPY\b[^}]*\} from "@\/lib\/conditions-engine"/);
  for (const tier of Object.keys(RATING_RULE_COPY)) {
    assert.match(src, new RegExp(`\\{RATING_RULE_COPY\\.${tier}\\}`), `the ${tier} clause is not rendered from the constant`);
  }
  // The rule as it stood before #68 and #120, which no longer reproduces a badge.
  assert.doesNotMatch(src, /100% of normal or/);
  assert.doesNotMatch(src, /2 inches new, or/);
  assert.doesNotMatch(src, /Fair<\/strong> is a 20-inch base at 70% of normal;/);
});

// ── User-report blend: which moves are reachable ─────────────

test("two or more reports move the rating only poor→fair, fair→good and great→good", () => {
  const BEST: UserConditionReport = { snow_quality: "powder", visibility: "clear", wind: "calm", trail_conditions: "groomed" };
  const WORST: UserConditionReport = { snow_quality: "ice", visibility: "whiteout", wind: "high", trail_conditions: "variable" };
  // One sensor/model input per tier: [new24, new48, depth, pct].
  const TIERS = {
    poor: [0, 0, 0, null],
    fair: [0, 0, 20, null],
    good: [2, 2, 24, null],
    great: [6, 6, 0, null],
  } as const;
  const blend = (tier: keyof typeof TIERS, reports?: UserConditionReport[]) => {
    const [new24, new48, depth, pct] = TIERS[tier];
    return computeConditionRating(new24, new48, depth, pct, reports);
  };
  for (const tier of Object.keys(TIERS) as (keyof typeof TIERS)[]) {
    assert.equal(blend(tier), tier, `fixture for ${tier}`);
    // "A lone report never moves the number."
    assert.equal(blend(tier, [BEST]), tier);
    assert.equal(blend(tier, [WORST]), tier);
  }
  // The best two reports a resort can get.
  assert.equal(blend("poor", [BEST, BEST]), "fair");
  // A base-only Fair reaches Good with no new snow: why /methodology#conditions
  // says "Good and Great both need new snow" of the rule before reports only.
  assert.equal(blend("fair", [BEST, BEST]), "good");
  assert.equal(blend("good", [BEST, BEST]), "good"); // never raised to great
  assert.equal(blend("great", [BEST, BEST]), "great");
  // The worst two.
  assert.equal(blend("great", [WORST, WORST]), "good");
  assert.equal(blend("good", [WORST, WORST]), "good"); // never lowered
  assert.equal(blend("fair", [WORST, WORST]), "fair"); // never lowered
  assert.equal(blend("poor", [WORST, WORST]), "poor");
});

// ── User-report score maps (single source of truth) ──────────

test("normalizeVisibility / normalizeWind derive 0-1 from the canonical maps", () => {
  for (const [k, v] of Object.entries(VISIBILITY_SCORES)) {
    assert.strictEqual(normalizeVisibility(k), v / VISIBILITY_SCORE_MAX);
  }
  for (const [k, v] of Object.entries(WIND_SCORES)) {
    assert.strictEqual(normalizeWind(k), v / WIND_SCORE_MAX);
  }
  // Spot-check the endpoints so a map edit is visible here.
  assert.strictEqual(normalizeVisibility("clear"), 1);
  assert.strictEqual(normalizeWind("calm"), 1);
  assert.strictEqual(normalizeWind("high"), 0);
});

test("normalizers fall back to the scale midpoint for off-vocabulary values", () => {
  assert.strictEqual(normalizeVisibility("smoky"), 0.5);
  assert.strictEqual(normalizeWind(null), 0.5);
  assert.strictEqual(normalizeSnowQuality(undefined), 0.5);
  assert.strictEqual(normalizeTrailConditions("closed"), 0.5);
});

test("computeUserScore agrees with the normalizers it is built from", () => {
  const r: UserConditionReport = {
    snow_quality: "powder", visibility: "foggy", wind: "gusty", trail_conditions: "groomed",
  };
  const expected =
    normalizeSnowQuality(r.snow_quality) * 0.4 +
    normalizeVisibility(r.visibility) * 0.2 +
    normalizeWind(r.wind) * 0.2 +
    normalizeTrailConditions(r.trail_conditions) * 0.2;
  assert.strictEqual(computeUserScore([r]), expected);
});

test("computeUserScore survives an off-vocabulary value instead of returning NaN", () => {
  const score = computeUserScore([
    { snow_quality: "slush" as never, visibility: "clear", wind: "calm", trail_conditions: "groomed" },
  ]);
  assert.ok(score != null && Number.isFinite(score), `expected a finite score, got ${score}`);
});

test("the user-reports fetcher holds no second literal score table", () => {
  // Drift guard: lib/pipeline/fetchers/user-reports.ts once carried its own
  // visibility/wind maps on a 0/0.5/1.0 scale that disagreed with the
  // conditions-engine maps above. It must import the normalizers instead.
  const src = readFileSync(
    new URL("./pipeline/fetchers/user-reports.ts", import.meta.url),
    "utf8",
  );
  assert.match(src, /normalizeVisibility/);
  assert.match(src, /normalizeWind/);
  assert.doesNotMatch(src, /whiteout\s*:/, "fetcher redeclares a visibility score map");
  assert.doesNotMatch(src, /breezy\s*:/, "fetcher redeclares a wind score map");
});
