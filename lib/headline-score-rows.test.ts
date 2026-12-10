import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { RESORT_STATUSES } from "./conditions-contract";
import { headlineRating } from "./headline-rating";
import { scoredStatus, toHeadlineScore, toHeadlineScoreIndex } from "./headline-score-rows";
import { serializeScoreLight } from "./public-api/serialize";
import { buildScoreInput, computeScore, statusComponent, type ScoreInput } from "./score";
import type { ResortScoreRow } from "./types";

// ── Real row shapes ──────────────────────────────────────────
// Every row below is what scripts/score-sync.ts writeScores() upserts for a
// computeScore() result, after the JSON round trip PostgREST gives it.

function input(over: Partial<ScoreInput> = {}): ScoreInput {
  return {
    date: "2026-12-09",
    depth: { baseDepthIn: 48, pctOfNormal: 110, source: "snotel" },
    recent: { newSnow7dIn: 14, newSnow24hIn: 6, newSnow48hIn: 9, daysSinceSnow: 0, source: "snotel" },
    forecast: { total7dIn: 8, modelCount: 7 },
    quality: { tempMaxF3d: 28, tempSource: "snotel", tags: ["Powder Day"] },
    status: { value: "OPEN", source: "operator" },
    ...over,
  };
}

function storedRow(scoreInput: ScoreInput, over: Partial<ResortScoreRow> = {}): ResortScoreRow {
  const result = computeScore(scoreInput);
  return JSON.parse(
    JSON.stringify({ resort_id: "id-alta", date: result.date, score: result.score, rating: result.rating, components: result.components, scored_by: result.scoredBy, ...over }),
  ) as ResortScoreRow;
}

const row = (over: Partial<ScoreInput> = {}, rowOver: Partial<ResortScoreRow> = {}) => storedRow(input(over), rowOver);

/** A resort the scorer found no snow report for (older than two days, or never synced): forecast and status points only. */
function noReportRow(status: ScoreInput["status"] = { value: "OPEN", source: "operator" }): ResortScoreRow {
  return storedRow(buildScoreInput({ date: "2026-12-09", hasStation: true, report: null, daily: [], forecast: { total7dCm: 60, modelCount: 9, tempMaxC: -4 }, status }));
}

// ── toHeadlineScore ──────────────────────────────────────────

test("a stored row becomes the light score: its day, its number, its word, and nothing else", () => {
  const stored = row();
  const light = toHeadlineScore(stored);
  assert.deepEqual(light, { date: "2026-12-09", score: stored.score, rating: stored.rating });
  assert.ok(stored.score >= 75 && stored.rating === "great", "the fixture is a great day");
  // Open is the ordinary case and gets no caption, so the key is not sent at all.
  assert.ok(light && !("status" in light));
  // The same three values the API's `score` object carries.
  assert.deepEqual(light, serializeScoreLight(stored));
});

test("the number and the word are coerced exactly as the API's score object is", () => {
  const cases: Array<Partial<ResortScoreRow>> = [
    { score: "61" as unknown as number, rating: null },
    { score: 81.4, rating: "great" },
    { score: 140, rating: "great" },
    { score: -3, rating: "poor" },
    { score: 0, rating: "poor" },
    { score: 74, rating: null },
    { score: 75, rating: null },
    { score: 34, rating: null },
  ];
  for (const over of cases) {
    const stored = row({}, over);
    assert.deepEqual(toHeadlineScore(stored), serializeScoreLight(stored), JSON.stringify(over));
  }
  assert.deepEqual(toHeadlineScore(row({}, { score: "61" as unknown as number, rating: null })), { date: "2026-12-09", score: 61, rating: "good" });
  // 0 is a score: a resort with a report and nothing going for it.
  assert.deepEqual(toHeadlineScore(row({}, { score: 0, rating: "poor" })), { date: "2026-12-09", score: 0, rating: "poor" });
});

test("a row without a number is not a verdict, and a blank is not read as zero", () => {
  for (const score of [null, undefined, Number.NaN, "", "  ", "n/a", {}, [], false] as unknown as number[]) {
    assert.equal(toHeadlineScore(row({}, { score })), null, JSON.stringify(score));
  }
});

test("a row scored with no snow report is not a verdict: the resort falls back to its conditions rating", () => {
  const stored = noReportRow();
  // The real shape of that row: both snow components rest on nothing, and the score is forecast plus status.
  assert.equal(stored.components.depthVsNormal.source, "none");
  assert.equal(stored.components.recentSnow7d.source, "none");
  assert.ok(stored.score > 0 && stored.score <= 30, `forecast and status points only, got ${stored.score}`);
  assert.equal(stored.rating, "poor");
  assert.equal(toHeadlineScore(stored), null);
  // "No data", not "poor snow": the verdict is the labelled conditions rating, or nothing.
  assert.deepEqual(headlineRating({ cond_rating: "good" }, toHeadlineScore(stored)), { kind: "conditions", rating: "good" });
  assert.equal(headlineRating({ cond_rating: null }, toHeadlineScore(stored)), null);
  // Whatever status it counted.
  assert.equal(toHeadlineScore(noReportRow({ value: "PRE_SEASON", source: "profile" })), null);

  const nothingOnFile = storedRow({
    date: "2026-10-20",
    depth: { baseDepthIn: null, pctOfNormal: null, source: "none" },
    recent: { newSnow7dIn: null, newSnow24hIn: null, newSnow48hIn: null, daysSinceSnow: null, source: "none" },
    forecast: null,
    quality: { tempMaxF3d: null, tempSource: "none", tags: [] },
    status: { value: "UNKNOWN", source: "none" },
  });
  assert.equal(nothingOnFile.score, 0);
  assert.equal(toHeadlineScore(nothingOnFile), null);
});

test("one snow component with a source is a snow report: the score stands", () => {
  // A model row with a base depth and no new-snow values.
  const depthOnly = row({ depth: { baseDepthIn: 30, pctOfNormal: null, source: "model" }, recent: { newSnow7dIn: null, newSnow24hIn: null, newSnow48hIn: null, daysSinceSnow: null, source: "model" } });
  assert.equal(depthOnly.components.depthVsNormal.source, "model");
  assert.equal(depthOnly.components.recentSnow7d.source, "none");
  assert.equal(toHeadlineScore(depthOnly)?.score, depthOnly.score);
  // New snow on file and no base depth.
  const recentOnly = row({ depth: { baseDepthIn: null, pctOfNormal: null, source: "snotel" } });
  assert.equal(recentOnly.components.depthVsNormal.source, "none");
  assert.equal(recentOnly.components.recentSnow7d.source, "snotel");
  assert.equal(toHeadlineScore(recentOnly)?.score, recentOnly.score);
  // A poor score from a real report stays a Snow Score: Killington on 2026-12-09, open, 0 in. model base, 19.
  const poor = row({ depth: { baseDepthIn: 0, pctOfNormal: null, source: "model" }, recent: { newSnow7dIn: 0, newSnow24hIn: 0, newSnow48hIn: 0, daysSinceSnow: 12, source: "model" }, forecast: { total7dIn: 1, modelCount: 9 }, quality: { tempMaxF3d: 38, tempSource: "model", tags: [] } });
  assert.equal(poor.rating, "poor");
  assert.equal(headlineRating({ cond_rating: "poor" }, toHeadlineScore(poor))?.kind, "score");
});

test("a row that does not carry its components keeps its score, as it does on the resort page and in the API", () => {
  for (const components of [{}, null, undefined, "{}", [], { depthVsNormal: null, recentSnow7d: null }, { depthVsNormal: { source: "none" } }] as unknown as Array<ResortScoreRow["components"]>) {
    const stored = row({}, { components, score: 62, rating: "good" });
    assert.deepEqual(toHeadlineScore(stored), { date: "2026-12-09", score: 62, rating: "good" }, JSON.stringify(components));
  }
});

// ── The status the score counted ─────────────────────────────

test("the status lookup follows lib/score.ts's own basis for every status and every source", () => {
  const phrases = new Set<string>();
  for (const value of RESORT_STATUSES) {
    for (const source of ["operator", "profile", "none"] as const) {
      const component = JSON.parse(JSON.stringify(statusComponent({ value, source })));
      assert.equal(scoredStatus({ components: { operatingStatus: component } }), value, component.basis);
      // And through a whole stored row.
      assert.equal(scoredStatus(row({ status: { value, source } })), value, `${value} / ${source}`);
    }
    phrases.add(statusComponent({ value, source: "none" }).basis.split(" (")[0]);
  }
  assert.equal(phrases.size, RESORT_STATUSES.length, "two statuses share a basis phrase: the lookup cannot tell them apart");
});

test("the basis phrases stored in production on 2026-12-09 read back as their statuses", () => {
  const stored: Array<[string, string]> = [
    ["open (operator feed or confirmed date)", "OPEN"],
    ["closed today (operator feed or confirmed date)", "CLOSED_TODAY"],
    ["pre-season (projected date)", "PRE_SEASON"],
    ["closed for the season (operator feed or confirmed date)", "OFF_SEASON"],
    ["status unknown (nothing on file)", "UNKNOWN"],
  ];
  for (const [basis, status] of stored) {
    assert.equal(scoredStatus({ components: { operatingStatus: { points: 0, max: 10, basis, source: "none" } } }), status, basis);
  }
});

test("a basis the scorer never writes gives no status, never a guess", () => {
  for (const basis of ["not recorded", "", "night skiing (operator feed)", "OPEN", "closed", "pre-season skiing starts soon", 42, null, undefined]) {
    assert.equal(scoredStatus({ components: { operatingStatus: { basis } } } as unknown as Pick<ResortScoreRow, "components">), null, String(basis));
  }
  for (const components of [{}, null, undefined, "x", { operatingStatus: null }] as unknown as Array<ResortScoreRow["components"]>) {
    assert.equal(scoredStatus({ components }), null, JSON.stringify(components));
  }
});

test("only pre-season and closed-for-the-season are passed on; a day-scale status is not", () => {
  // Shames Mountain on 2026-12-09: the site's top score, "pre-season (projected date)".
  const preSeason = row({ status: { value: "PRE_SEASON", source: "profile" } });
  assert.deepEqual(toHeadlineScore(preSeason), { date: "2026-12-09", score: preSeason.score, rating: preSeason.rating, status: "PRE_SEASON" });
  // Valle Nevado and Portillo the same day: "closed for the season".
  const offSeason = row({ status: { value: "OFF_SEASON", source: "operator" } });
  assert.equal(toHeadlineScore(offSeason)?.status, "OFF_SEASON");

  for (const value of ["OPEN", "CLOSED_TODAY", "UNKNOWN"] as const) {
    const light = toHeadlineScore(row({ status: { value, source: value === "UNKNOWN" ? "none" : "operator" } }));
    assert.ok(light && !("status" in light), `${value} must not reach the caption`);
  }

  // The verdict carries it to the chip's caption.
  assert.deepEqual(headlineRating({ cond_rating: "fair" }, toHeadlineScore(preSeason)), {
    kind: "score",
    rating: preSeason.rating,
    score: preSeason.score,
    date: "2026-12-09",
    status: "PRE_SEASON",
  });
});

// ── toHeadlineScoreIndex ─────────────────────────────────────

test("the light index keeps the index's keys and drops the rows that are not a verdict", () => {
  const index = {
    "id-alta": row({}, { resort_id: "id-alta" }),
    "id-shames": row({ status: { value: "PRE_SEASON", source: "profile" } }, { resort_id: "id-shames" }),
    "id-unsynced": { ...noReportRow(), resort_id: "id-unsynced" },
    "id-broken": row({}, { resort_id: "id-broken", score: null as unknown as number }),
    "id-missing": null,
  };
  const light = toHeadlineScoreIndex(index);
  assert.deepEqual(Object.keys(light), ["id-alta", "id-shames"]);
  assert.deepEqual(light["id-alta"], toHeadlineScore(index["id-alta"]));
  assert.equal(light["id-shames"].status, "PRE_SEASON");
});

test("no index, or an empty one, is an empty light index", () => {
  for (const none of [null, undefined, {}]) assert.deepEqual(toHeadlineScoreIndex(none), {});
});

test("the light index carries no component text: it is what a client component may receive", () => {
  const index = Object.fromEntries(
    Array.from({ length: 318 }, (_, at) => {
      const id = `00000000-0000-4000-8000-${String(at).padStart(12, "0")}`;
      return [id, row({ status: { value: at % 20 === 0 ? "PRE_SEASON" : "OPEN", source: "profile" } }, { resort_id: id })];
    }),
  );
  const light = toHeadlineScoreIndex(index);
  assert.equal(Object.keys(light).length, 318);
  for (const entry of Object.values(light)) {
    for (const key of Object.keys(entry)) assert.ok(["date", "score", "rating", "status"].includes(key), key);
  }
  const json = JSON.stringify(light);
  assert.doesNotMatch(json, /basis|components|points|scored_by|resort_id/);
  // About 28 KB for the catalogue; the raw rows are several times that.
  assert.ok(json.length < 32_000, `light index is ${json.length} bytes for 318 resorts`);
  assert.ok(JSON.stringify(index).length > 5 * json.length);
});

// ── Where the converters may be imported ─────────────────────

test("the converters never reach the Supabase client and read no clock", () => {
  const code = readFileSync("lib/headline-score-rows.ts", "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  // lib/public-api/serialize.ts may import this file, and a client component imports that module.
  assert.doesNotMatch(code, /supabase/i);
  assert.doesNotMatch(code, /\bimport\(/);
  assert.doesNotMatch(code, /new Date|Date\.now/);
});
