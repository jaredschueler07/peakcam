import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { ResortWithData, SnowReport } from "./types";
import { LEADERBOARD_COPY, LEADERBOARD_KINDS, buildLeaderboard, coverageNote, isLeaderboardKind, rankedHeading, type SeasonAggregateRow } from "./leaderboards";
import { POWDER_DAY_IN } from "./season-stats";

// 2027-01-12 15:00 UTC = 8:00 a.m. MST.
const NOW = new Date("2027-01-12T15:00:00Z");

function report(over: Partial<SnowReport>): SnowReport {
  return {
    id: "s",
    resort_id: "r",
    base_depth: 40,
    new_snow_24h: 3,
    new_snow_48h: 5,
    trails_open: null,
    trails_total: null,
    lifts_open: null,
    lifts_total: null,
    conditions: null,
    source: "snotel",
    updated_at: "2027-01-12T12:00:00Z",
    swe_in: 10,
    pct_of_normal: 100,
    trend_7d: null,
    outlook: null,
    auto_cond_rating: null,
    ...over,
  } as SnowReport;
}

function resort(slug: string, name: string, over: Partial<ResortWithData> = {}): ResortWithData {
  return {
    id: `id-${slug}`,
    slug,
    name,
    state: "CO",
    country: "US",
    region: "Rockies",
    lat: 39.5,
    lng: -106,
    website_url: null,
    cam_page_url: null,
    cond_rating: "good",
    snotel_station_id: "842:CO:SNTL",
    x_url: null,
    facebook_url: null,
    instagram_url: null,
    is_active: true,
    created_at: "2026-01-01T00:00:00Z",
    snow_report: report({ resort_id: `id-${slug}` }),
    cams: [],
    ...over,
  } as ResortWithData;
}

function agg(resortId: string, over: Partial<SeasonAggregateRow> = {}): SeasonAggregateRow {
  return {
    resortId,
    stationId: "842:CO:SNTL",
    seasonTotalIn: 100,
    snowDays: 20,
    powderDays: 3,
    daysMeasured: 100,
    deepestBaseIn: 60,
    deepestBaseDate: "2027-01-10",
    weekTotalIn: 10,
    lastDate: "2027-01-12",
    latestDepthIn: 55,
    ...over,
  };
}

const RESORTS: ResortWithData[] = [
  resort("alta", "Alta", { state: "UT", snow_report: report({ base_depth: 120, new_snow_24h: 12 }) }),
  resort("breckenridge", "Breckenridge", { snow_report: report({ base_depth: 50 }) }),
  resort("vail", "Vail", { snow_report: report({ base_depth: 50 }) }),
  resort("portillo", "Ski Portillo", { state: "Chile", country: "CL", lat: -32.8, snotel_station_id: null, snow_report: report({ base_depth: 10, source: "open_meteo" }) }),
  resort("big-sky", "Big Sky", { state: "MT", snow_report: null }),
];

const AGGS: SeasonAggregateRow[] = [
  agg("id-alta", { seasonTotalIn: 210, powderDays: 9, weekTotalIn: 31 }),
  agg("id-breckenridge", { seasonTotalIn: 150, powderDays: 4, weekTotalIn: 28 }),
  agg("id-vail", { seasonTotalIn: 150, powderDays: 4, weekTotalIn: 0, lastDate: "2027-01-01" }),
  agg("id-portillo", { stationId: "open-meteo", seasonTotalIn: 5, powderDays: 0, weekTotalIn: 2 }),
];

test("kinds and copy", () => {
  assert.deepEqual([...LEADERBOARD_KINDS], ["best-powder-this-week", "season-powder-days", "deepest-base", "season-snowfall"]);
  assert.ok(isLeaderboardKind("deepest-base"));
  assert.ok(!isLeaderboardKind("deepest-bass"));
  for (const kind of LEADERBOARD_KINDS) {
    assert.ok(LEADERBOARD_COPY[kind].title.length > 10);
    assert.ok(LEADERBOARD_COPY[kind].rule.length > 40);
  }
  assert.match(LEADERBOARD_COPY["season-powder-days"].rule, new RegExp(`${POWDER_DAY_IN} in\\.`));
});

test("best-powder-this-week ranks the 7-day total, drops rows older than the window, keeps the Andes", () => {
  const board = buildLeaderboard("best-powder-this-week", RESORTS, AGGS, NOW);
  assert.equal(board.weekStart, "2027-01-06");
  assert.deepEqual(board.ranked.map((e) => [e.rank, e.slug, e.value, e.source]), [
    [1, "alta", 31, "snotel"],
    [2, "breckenridge", 28, "snotel"],
    [3, "portillo", 2, "open_meteo"],
  ]);
  assert.equal(board.totalMatching, 3, "vail's last row is before the window; big-sky has no rows");
  assert.equal(board.ranked[0].stationId, "842:CO:SNTL");
  assert.equal(board.ranked[2].stationId, null);
  assert.deepEqual(board.ranked[0].detail, { label: "base", value: "55 in." });
  assert.equal(board.sentence.text, "As of 11:00 a.m. MT Jan 12, the most new snow in the last 7 days is 31 in. at Alta (SNOTEL), then 28 in. at Breckenridge (SNOTEL).");
  assert.equal(board.sentence.href, "/resorts/alta");
  assert.equal(board.asOf, "2027-01-12T18:00:00.000Z");
  assert.equal(board.unavailable, false);
});

test("season boards are Northern-hemisphere only and tie-break by name", () => {
  const days = buildLeaderboard("season-powder-days", RESORTS, AGGS, NOW);
  assert.deepEqual(days.ranked.map((e) => [e.slug, e.value, e.unit]), [["alta", 9, "days"], ["breckenridge", 4, "days"], ["vail", 4, "days"]]);
  assert.ok(!days.ranked.some((e) => e.slug === "portillo"), "Andes are not on a season-bound board");
  assert.equal(days.pool, 4, "big-sky is in the pool but has no rows");
  assert.equal(days.season.label, "2026-27");
  assert.equal(days.sentence.text, "As of 11:00 a.m. MT Jan 12, the most powder days (8 in. or more in a day) since Oct 1 is 9 days at Alta (SNOTEL), then 4 days at Breckenridge (SNOTEL).");

  const snowfall = buildLeaderboard("season-snowfall", RESORTS, AGGS, NOW, { limit: 2 });
  assert.deepEqual(snowfall.ranked.map((e) => e.slug), ["alta", "breckenridge"]);
  assert.equal(snowfall.totalMatching, 3);
  assert.deepEqual(snowfall.ranked[0].detail, { label: "powder days", value: "9" });
});

test("deepest-base reads the catalogue's latest report and needs no aggregates", () => {
  const board = buildLeaderboard("deepest-base", RESORTS, null, NOW);
  assert.deepEqual(board.ranked.map((e) => [e.slug, e.value, e.source]), [["alta", 120, "snotel"], ["breckenridge", 50, "snotel"], ["vail", 50, "snotel"], ["portillo", 10, "open_meteo"]]);
  assert.equal(board.ranked[0].measuredAt, "2027-01-12T12:00:00.000Z");
  assert.deepEqual(board.ranked[0].detail, { label: "24 h", value: "12 in." });
  assert.equal(board.unavailable, false);
  assert.equal(board.sentence.text, "As of 5:00 a.m. MT Jan 12, the deepest base is 120 in. at Alta (SNOTEL), then 50 in. at Breckenridge (SNOTEL).");
});

test("filters: state and measured-only; an empty board says why", () => {
  const ut = buildLeaderboard("season-snowfall", RESORTS, AGGS, NOW, { state: "ut" });
  assert.deepEqual(ut.ranked.map((e) => e.slug), ["alta"]);
  const measured = buildLeaderboard("best-powder-this-week", RESORTS, AGGS, NOW, { source: "snotel" });
  assert.ok(!measured.ranked.some((e) => e.source !== "snotel"));
  const none = buildLeaderboard("season-snowfall", RESORTS, AGGS.map((a) => ({ ...a, seasonTotalIn: 0 })), NOW);
  assert.equal(none.ranked.length, 3, "zero is a measurement, still listed; the Andes and the resort with no rows are not");
  assert.match(none.sentence.text, /none of the 4 Northern-hemisphere resorts has recorded snow since Oct 1\.$/);
});

test("without the season_stats function the season boards are empty and say so", () => {
  const board = buildLeaderboard("season-snowfall", RESORTS, null, NOW);
  assert.equal(board.unavailable, true);
  assert.equal(board.ranked.length, 0);
  assert.match(board.sentence.text, /not available right now/);
});

// The board pages show 25 rows. On 2026-12-09 /snow-report/deepest-base said
// "Every resort with a value is listed" over "25 resorts ranked" while 318
// resorts had a value.
test("a board cut by the limit says how many of the ranked resorts it shows", () => {
  const cut = buildLeaderboard("deepest-base", RESORTS, null, NOW, { limit: 2 });
  assert.equal(cut.ranked.length, 2);
  assert.equal(cut.totalMatching, 4);
  assert.equal(rankedHeading(cut), "Top 2 of 4 resorts");
  assert.equal(coverageNote(cut), "The top 2 of the 4 resorts with a value are shown, station-measured and model-estimated alike; the source column says which.");

  const one = buildLeaderboard("deepest-base", RESORTS, null, NOW, { limit: 1 });
  assert.equal(rankedHeading(one), "Top 1 of 4 resorts");
  assert.equal(coverageNote(one), "Only the top resort of the 4 with a value is shown, station-measured and model-estimated alike; the source column says which.");
});

test("a complete board keeps the plain count and may say every resort is listed", () => {
  const all = buildLeaderboard("deepest-base", RESORTS, null, NOW);
  assert.equal(all.totalMatching, all.ranked.length);
  assert.equal(rankedHeading(all), "4 resorts ranked");
  assert.equal(coverageNote(all), "Every resort with a value is listed, station-measured and model-estimated alike; the source column says which.");

  const single = buildLeaderboard("season-snowfall", RESORTS, AGGS, NOW, { state: "ut" });
  assert.equal(rankedHeading(single), "1 resort ranked");

  const empty = buildLeaderboard("season-snowfall", RESORTS, null, NOW);
  assert.equal(rankedHeading(empty), "Nothing to rank yet");
  assert.equal(coverageNote(empty), "Every resort with a value is listed, station-measured and model-estimated alike; the source column says which.");
});

// A limit below 1 leaves no rows while resorts still have a value. The page asks
// for 25 and the API for 1 to 200, so only a direct caller gets here; it read
// "The top 0 of the 4 resorts with a value are shown".
test("a board with values to rank and no rows shown does not describe a top 0", () => {
  const none = buildLeaderboard("deepest-base", RESORTS, null, NOW, { limit: 0 });
  assert.equal(none.ranked.length, 0);
  assert.equal(none.totalMatching, 4);
  assert.equal(rankedHeading(none), "Nothing to rank yet");
  assert.equal(coverageNote(none), "No rows are shown; 4 resorts have a value.");
  assert.equal(coverageNote({ ranked: [], totalMatching: 1 }), "No rows are shown; 1 resort has a value.");
  for (const totalMatching of [0, 1, 4, 318]) assert.doesNotMatch(coverageNote({ ranked: [], totalMatching }), /\btop 0\b/);
});

test("the rule copy and the board page do not claim a cut board is complete", () => {
  for (const kind of LEADERBOARD_KINDS) assert.doesNotMatch(LEADERBOARD_COPY[kind].rule, /\bis listed when\b/);
  assert.match(LEADERBOARD_COPY["best-powder-this-week"].rule, /A resort is ranked when it has at least one daily row in the window\.$/);

  const page = readFileSync("components/snow-report/LeaderboardPage.tsx", "utf8");
  assert.ok(page.includes("{rankedHeading(board)}"), "the table heading comes from rankedHeading");
  assert.ok(page.includes("coverageNote(board)"), "the coverage sentence comes from coverageNote");
  assert.doesNotMatch(page, /Every resort with a value is listed/);
  assert.doesNotMatch(page, /resorts"\} ranked/);
});

test("deepest-base drops nonpositive model depths while keeping positive model and station zero", () => {
  const resorts: ResortWithData[] = [
    resort("model-zero", "Model Zero", { snotel_station_id: null, snow_report: report({ source: "open_meteo", base_depth: 0 }) }),
    resort("model-neg", "Model Neg", { snotel_station_id: null, snow_report: report({ source: "open_meteo", base_depth: -2 }) }),
    resort("model-pos", "Model Pos", { snotel_station_id: null, snow_report: report({ source: "open_meteo", base_depth: 10 }) }),
    resort("station-zero", "Station Zero", { snow_report: report({ source: "snotel", base_depth: -0 }) }),
    resort("manual-zero", "Manual Zero", { snotel_station_id: null, snow_report: report({ source: "manual", base_depth: 0 }) }),
  ];
  const board = buildLeaderboard("deepest-base", resorts, null, NOW);
  assert.deepEqual(board.ranked.map((e) => [e.slug, e.value, e.source]), [
    ["model-pos", 10, "open_meteo"],
    ["manual-zero", 0, "manual"],
    ["station-zero", 0, "snotel"],
  ]);
  assert.equal(Object.is(board.ranked[2].value, 0), true);
  assert.equal(board.totalMatching, 3);
});

test("best-powder-this-week omits nonpositive model latestDepthIn from SQL aggregates while keeping station zero", () => {
  const resorts: ResortWithData[] = [
    resort("station-with-model-agg", "Station With Model Agg", { snow_report: report({ source: "snotel", base_depth: 20 }) }),
    resort("null-station-model", "Null Station Model", { snotel_station_id: null, snow_report: report({ source: "open_meteo", base_depth: 0 }) }),
    resort("no-report-model", "No Report Model", { snotel_station_id: null, snow_report: null }),
    resort("model-pos", "Model Pos", { snotel_station_id: null, snow_report: report({ source: "open_meteo", base_depth: 12 }) }),
    resort("station-zero", "Station Zero", { snow_report: report({ source: "snotel", base_depth: 0 }) }),
  ];
  const aggs: SeasonAggregateRow[] = [
    agg("id-station-with-model-agg", { stationId: "open-meteo", weekTotalIn: 14, latestDepthIn: 0 }),
    agg("id-null-station-model", { stationId: null, weekTotalIn: 12, latestDepthIn: -3 }),
    agg("id-no-report-model", { stationId: null, weekTotalIn: 10, latestDepthIn: 0 }),
    agg("id-model-pos", { stationId: "open-meteo", weekTotalIn: 8, latestDepthIn: 12 }),
    agg("id-station-zero", { stationId: "842:CO:SNTL", weekTotalIn: 6, latestDepthIn: 0 }),
  ];
  const board = buildLeaderboard("best-powder-this-week", resorts, aggs, NOW);
  assert.deepEqual(
    board.ranked.map((e) => [e.slug, e.source, e.value, e.detail]),
    [
      ["station-with-model-agg", "open_meteo", 14, null],
      ["null-station-model", "open_meteo", 12, null],
      ["no-report-model", "open_meteo", 10, null],
      ["model-pos", "open_meteo", 8, { label: "base", value: "12 in." }],
      ["station-zero", "snotel", 6, { label: "base", value: "0 in." }],
    ],
  );
  assert.equal(board.totalMatching, 5);
});
