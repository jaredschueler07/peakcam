// /snow-report with Snow Scores: a sortable "Snow Score" column (last) carries
// the verdict chip, and the conditions rating beside it is a word under
// "Conditions today". On a phone the verdict is a captioned badge under the
// resort's name. With no score among the rows the table is the
// conditions-rating one it was.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderWithRouter } from "./helpers/render-with-router";
import { SnowReportPage, compareSnowScores } from "../components/snow-report/SnowReportPage";
import type { HeadlineScoreIndex } from "../lib/headline-rating";
import type { ResortWithData, SnowReport } from "../lib/types";

/** 9 December: in season north of the equator, off-season south of it (lib/map-utils.ts isOffSeason). */
const DECEMBER = Date.parse("2026-12-09T18:00:00Z");

function resort(slug: string, over: Partial<ResortWithData> = {}, snow: Partial<SnowReport> = {}): ResortWithData {
  return {
    id: `id-${slug}`,
    slug,
    name: slug,
    state: "UT",
    country: "US",
    region: "Wasatch",
    lat: 40.6,
    lng: -111.6,
    cond_rating: "fair",
    snotel_station_id: "766:UT:SNTL",
    is_active: true,
    cams: [],
    snow_report: { base_depth: 30, new_snow_24h: 0, new_snow_48h: 0, trails_open: null, trails_total: null, lifts_open: null, lifts_total: null, conditions: null, source: "snotel", updated_at: "2026-12-09T12:00:00Z", pct_of_normal: null, swe_in: null, trend_7d: null, ...snow },
    ...over,
  } as unknown as ResortWithData;
}

const SCORED = resort("scored", {}, { base_depth: 50 });
const STORM = resort("storm", { cond_rating: "great" }, { base_depth: 40 });
const PRE_SEASON = resort("pre-season", {}, { base_depth: 35 });
const UNSCORED = resort("unscored", { cond_rating: "good" }, { base_depth: 20 });
const ANDES = resort("andes", { lat: -33.4, cond_rating: "poor" }, { base_depth: 10 });
const ROWS = [ANDES, UNSCORED, PRE_SEASON, STORM, SCORED];

const SCORES: HeadlineScoreIndex = {
  "id-scored": { date: "2026-12-09", score: 81, rating: "great" },
  "id-storm": { date: "2026-12-09", score: 44, rating: "fair" },
  "id-pre-season": { date: "2026-12-09", score: 87, rating: "great", status: "PRE_SEASON" },
  "id-andes": { date: "2026-12-09", score: 62, rating: "good", status: "OFF_SEASON" },
};

function render(t: TestContext, resorts: ResortWithData[], headlineScores?: HeadlineScoreIndex): string {
  t.mock.timers.enable({ apis: ["Date"], now: DECEMBER });
  const html = renderWithRouter(createElement(SnowReportPage, { resorts, headlineScores }));
  t.mock.timers.reset();
  return html;
}

const visibleText = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
const headers = (html: string) => [...html.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/g)].map((m) => visibleText(m[1]));
const options = (html: string) => {
  const menu = html.match(/Sort reports<select\b[^>]*>([\s\S]*?)<\/select>/);
  assert.ok(menu, "the phone sort menu moved: update this test");
  return [...menu[1].matchAll(/<option value="([^"]*)"[^>]*>([^<]*)<\/option>/g)].map((m) => `${m[1]}: ${m[2]}`);
};

/** One resort's cells: the phone block under its name, and the desktop cells from the name on. */
function row(html: string, slug: string) {
  const at = html.indexOf(`href="/resorts/${slug}"`);
  assert.ok(at >= 0, `no row for ${slug}`);
  const tr = html.slice(html.lastIndexOf("<tr", at), html.indexOf("</tr>", at));
  const cells = [...tr.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1]);
  const phone = cells[0].slice(cells[0].search(/<div class="mt-1[^"]*md:hidden">/));
  return { phone: visibleText(phone), cells: cells.slice(1).map(visibleText), last: cells.at(-1)!, html: tr };
}

const order = (html: string) => [...html.matchAll(/href="\/resorts\/([a-z-]+)"/g)].map((m) => m[1]);

test("an official base and modeled new snow are labeled next to their own numbers", (t) => {
  const mixed = resort("mixed", { snotel_station_id: null }, {
    source: "open_meteo", base_depth: 15, new_snow_24h: 0, new_snow_48h: 3,
    official_depth: { minIn: 16, maxIn: 34, observedAt: "2026-12-09T13:00:00Z", label: "Man-made snow only", url: "https://example.com/report" },
  });
  const missing = resort("missing", {}, { source: "open_meteo", new_snow_24h: null, new_snow_48h: null });
  const html = render(t, [mixed, missing, SCORED]);
  const { cells, html: tr } = row(html, "mixed");
  assert.doesNotMatch(tr.split("</td>")[0], /weather-model estimate/);
  assert.match(cells[1], /^16–34″ Resort .*Man-made snow only/);
  assert.match(cells[2], /^0″ est\. \(weather-model estimate\)/);
  assert.match(cells[3], /^3″ est\. \(weather-model estimate\)/);
  assert.deepEqual(row(html, "missing").cells.slice(2, 4), ["—", "—"]);
  assert.deepEqual(row(html, "scored").cells.slice(2, 4), ["0″", "0″"]);
});

/** Four-tier rating chips painted in a piece of markup. */
const chips = (html: string) => html.match(/(?<![\w-])bg-(great|good|fair|poor)(?![\w/-])/g) ?? [];

test("with scores the table gains a Snow Score column, last, and the other column is headed Conditions today", (t) => {
  const html = render(t, ROWS, SCORES);
  assert.deepEqual(headers(html), ["Resort", "State", "Base ▼", "24h", "48h", "Conditions today", "Snow Score"]);
  // Both stay sortable: a header is a button.
  assert.match(html, /<button\b[^>]*>Conditions today<\/button>/);
  assert.match(html, /<button\b[^>]*>Snow Score<\/button>/);
  // The phone menu: Snow Score first, base depth still the one selected.
  assert.deepEqual(options(html), [
    "score: Snow Score",
    "base: Base depth",
    "24h: New snow: 24 hours",
    "48h: New snow: 48 hours",
    "conditions: Conditions today",
    "name: Resort name",
  ]);
  assert.match(html, /<option value="base" selected="">/);
  // The default order is unchanged: deepest base first.
  assert.deepEqual(order(html), ["scored", "storm", "pre-season", "unscored", "andes"]);
});

test("a scored row has one chip, the Snow Score's, and the conditions rating as a word", (t) => {
  const html = render(t, ROWS, SCORES);
  const scored = row(html, "scored");
  assert.deepEqual(scored.cells.slice(-2), ["Fair", "81 GREAT"]);
  assert.match(scored.last, /title="PeakCam Snow Score 81 of 100 \(great\), as of 2026-12-09\. [^"]*Conditions rating from today&#x27;s snow report: Fair\."/);
  // One chip in the table cell, one in the phone block; the conditions word is in neither.
  assert.deepEqual(chips(scored.html), ["bg-great", "bg-great"]);
  assert.equal(scored.phone, "Snow Score 81 GREAT");

  // A storm morning: the table has the column; the phone row gets HeadlineBadge's line.
  const storm = row(html, "storm");
  assert.deepEqual(storm.cells.slice(-2), ["Great", "44 FAIR"]);
  assert.equal(storm.phone, "Snow Score 44 FAIR Conditions today: Great");

  // The status the score counted is under the chip at both widths.
  const preSeason = row(html, "pre-season");
  assert.deepEqual(preSeason.cells.slice(-2), ["Fair", "87 GREAT Pre-season"]);
  assert.equal(preSeason.phone, "Snow Score · Pre-season 87 GREAT");
});

test("a resort with no usable score names its conditions rating under the Snow Score header, as text", (t) => {
  const unscored = row(render(t, ROWS, SCORES), "unscored");
  assert.deepEqual(unscored.cells.slice(-2), ["Good", "Conditions: Good"]);
  assert.deepEqual(chips(unscored.last), [], "a conditions chip under a Snow Score header would read as a score");
  assert.equal(unscored.phone, "Conditions GOOD");
});

test("an off-season row keeps its pill in the last column, whatever its score", (t) => {
  const andes = row(render(t, ROWS, SCORES), "andes");
  assert.deepEqual(andes.cells.slice(-2), ["—", "Off-season"]);
  assert.equal(andes.phone, "Off-season");
  assert.doesNotMatch(visibleText(andes.html), /62|GOOD|Poor|Snow Score|Closed for the season/);
});

test("with no score among the rows the table is the conditions-rating one", (t) => {
  const offSeasonOnly: HeadlineScoreIndex = { "id-andes": SCORES["id-andes"] };
  const before = render(t, ROWS);
  // An empty index, one for other resorts, and one whose only row is off-season (it would print no number).
  for (const scores of [{}, { "id-elsewhere": SCORES["id-scored"] }, offSeasonOnly]) {
    assert.equal(render(t, ROWS, scores), before);
  }
  assert.deepEqual(headers(before), ["Resort", "State", "Base ▼", "24h", "48h", "Conditions"]);
  assert.deepEqual(options(before).map((o) => o.split(":")[0]), ["base", "24h", "48h", "conditions", "name"]);
  assert.ok(options(before).includes("conditions: Conditions"));
  assert.doesNotMatch(visibleText(before), /Snow Score|Conditions today/);
  const scored = row(before, "scored");
  assert.equal(scored.cells.at(-1), "Fair");
  assert.match(scored.last, /data-testid="condition-badge"/);
  assert.equal(scored.phone, "Conditions Fair");
  assert.equal(row(before, "andes").cells.at(-1), "Off-season");
});

test("the Snow Score sort ranks by the number, rows without one last in both directions", () => {
  const rows = [
    { name: "off-season", score: null, newSnow24h: 9 },
    { name: "calm", score: 72, newSnow24h: 0 },
    { name: "zero", score: 0, newSnow24h: 0 },
    { name: "unscored", score: null, newSnow24h: 0 },
    { name: "top", score: 81, newSnow24h: 0 },
    { name: "fresh", score: 72, newSnow24h: 6 },
    { name: "alike", score: 72, newSnow24h: 0 },
  ];
  const sorted = (dir: "asc" | "desc") => [...rows].sort((a, b) => compareSnowScores(a, b, dir)).map((r) => r.name);
  // Equal scores: the deeper 24 h snow, then the name.
  assert.deepEqual(sorted("desc"), ["top", "fresh", "alike", "calm", "zero", "off-season", "unscored"]);
  assert.deepEqual(sorted("asc"), ["zero", "fresh", "alike", "calm", "top", "off-season", "unscored"]);

  const source = readFileSync("components/snow-report/SnowReportPage.tsx", "utf8");
  assert.match(source, /case "score": return compareSnowScores\(scoreRow\(a\), scoreRow\(b\), sortDir\);/);
  // A first click on the column, or the phone menu, puts the best score first: only the name and the conditions word open ascending.
  assert.equal(source.match(/key === "name" \|\| key === "conditions" \? "asc" : "desc"/g)?.length, 2);
  // "Conditions today" still sorts on the conditions rating, with the rows that print a dash last.
  assert.match(source, /const conditionsRank = \(r: ResortWithData\) => \(hasScores && isOffSeason\(r\.lat, now\) \? null : CONDITION_ORDER\[r\.cond_rating\] \?\? 99\);/);
  assert.match(source, /case "conditions": return compareNullsLast\(conditionsRank\(a\), conditionsRank\(b\), sortDir\);/);
});

test("the page reads the scores beside the resorts, fail soft, and passes the light index", () => {
  const page = readFileSync("app/snow-report/page.tsx", "utf8");
  assert.match(page, /await Promise\.all\(\[getAllResorts\(\{ observedDates: true \}\), loadHeadlineScores\(\)\]\)/);
  assert.match(page, /<SnowReportPage resorts=\{resorts\} headlineScores=\{headlineScores\} nowIso=\{nowIso\} \/>/);
  assert.doesNotMatch(page, /getLatestScoresIndex/);
});
