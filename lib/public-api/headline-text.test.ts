import { test } from "node:test";
import assert from "node:assert/strict";
import type { ConditionRating, ResortScoreRow, ResortWithData, SnowReport } from "@/lib/types";
import { RATING_POOR_REASON, type ResortStatus } from "@/lib/conditions-contract";
import { resortConditionsView } from "./conditions";
import { betweenSeasonsText, conditionsClause, conditionsLeadLine, headlineLines, headlineRowText, leadingScore, recommendationNote, snowScoreAnswerSentence } from "./headline-text";
import { resortMarkdown as compactMarkdown } from "./markdown";
import { indexMarkdown, resortMarkdown, snowReportMarkdown, topSnowScores } from "./markdown-page";
import { serializeResort, serializeResortLight, serializeResortList } from "./serialize";
import type { HeadlinePublic } from "./schema";

// The headline rating in agent text: the Snow Score line first, then
// "Conditions today", and the one sentence where `recommendableToday` and the
// headline point different ways. Documents come from the real serializer.

const NOW = new Date("2026-12-09T20:00:00Z");

function report(over: Partial<SnowReport> = {}): SnowReport {
  return {
    id: "sr", resort_id: "id-snowbird", base_depth: 32, new_snow_24h: 0, new_snow_48h: 0, trails_open: null, trails_total: null, lifts_open: null, lifts_total: null,
    conditions: "Packed Powder||Firm and fast.", source: "snotel", updated_at: "2026-12-09T18:15:00Z", swe_in: 9, pct_of_normal: 108, trend_7d: "stable", outlook: "stable", auto_cond_rating: "fair", snowing_now: false,
    ...over,
  };
}

function resort(over: Partial<ResortWithData> = {}): ResortWithData {
  return {
    id: "id-snowbird", name: "Snowbird", slug: "snowbird", state: "UT", region: "Wasatch", country: "US", lat: 40.58, lng: -111.66, snotel_station_id: "766:UT:SNTL", cond_rating: "fair", is_active: true, website_url: null,
    snow_report: report(), cams: [],
    ...over,
  } as ResortWithData;
}

const COMPONENTS = {
  depthVsNormal: { points: 25.2, max: 30, basis: "snowpack 108% of the station's 1991–2020 median for today (SNOTEL), base 32 in.", source: "snotel" },
  recentSnow7d: { points: 21, max: 25, basis: "18 in. of new snow in the last 7 days (SNOTEL)", source: "snotel" },
  forecast7d: { points: 12, max: 20, basis: "8 in. forecast over the next 7 days (median of 7 models, Open-Meteo)", source: "model" },
  snowQuality: { points: 12.8, max: 15, basis: "snow 2 days ago, 3-day high 27°F (SNOTEL)", source: "derived" },
  operatingStatus: { points: 10, max: 10, basis: "open (operator feed or confirmed date)", source: "operator" },
};
const ROW: ResortScoreRow = { resort_id: "id-snowbird", date: "2026-12-09", score: 81, rating: "great", components: COMPONENTS, scored_by: "algorithmic" };
/** What the scorer writes when there is no snow report to read: three components at zero from `none`. */
const NO_REPORT_ROW: ResortScoreRow = {
  ...ROW,
  score: 22,
  rating: "poor",
  components: {
    ...COMPONENTS,
    depthVsNormal: { points: 0, max: 30, basis: "no snow report", source: "none" },
    recentSnow7d: { points: 0, max: 25, basis: "no snow report", source: "none" },
    snowQuality: { points: 0, max: 15, basis: "no snow report", source: "none" },
  },
};
const OPENED = { id: "o", resort_id: "id-snowbird", season: "2026-27", projected_open: null, confirmed_open: "2026-11-20", closing_date: null, source_url: null, notes: null, updated_at: "2026-11-20T00:00:00Z" };

const snowScore = (score: number, rating: ConditionRating): HeadlinePublic => ({ system: "snow_score", rating, score, date: "2026-12-09" });
const CONDITIONS: HeadlinePublic = { system: "conditions", rating: "fair", score: null, date: null };

test("the lead lines: the Snow Score with its day, then Conditions today; the fallback names the conditions rating", () => {
  const scored = serializeResort(resort(), { now: NOW, score: ROW });
  assert.deepEqual(headlineLines(scored), [
    "Snow Score: 81 of 100 (great), as of 2026-12-09. The rating peakcam.io leads with.",
    "Conditions today: Fair. From today's snow report alone.",
  ]);
  assert.equal(conditionsLeadLine(scored), null);
  const fallback = ["No usable Snow Score today, so the conditions rating leads: fair."];
  assert.deepEqual(headlineLines(serializeResort(resort(), { now: NOW, score: null })), fallback);
  assert.deepEqual(headlineLines(serializeResort(resort(), { now: NOW, score: NO_REPORT_ROW })), fallback);
  // Scores not loaded: no claim either way.
  assert.deepEqual(headlineLines(serializeResort(resort(), { now: NOW })), []);
  // `resorts.cond_rating` has a default, so a resort with no snow report is never called good in words.
  const bare = serializeResort(resort({ snow_report: null, cond_rating: "good" }), { now: NOW, score: null });
  assert.equal(bare.headline?.rating, "good");
  assert.deepEqual(headlineLines(bare), []);
});

test("a list row and a clause carry the system's name with the word", () => {
  const row = (score: ResortScoreRow | null | undefined, over: Partial<ResortWithData> = {}) => serializeResortLight(resort(over), { now: NOW, ...(score === undefined ? {} : { score }) });
  assert.equal(headlineRowText(row(ROW)), "Snow Score 81 (great, 2026-12-09)");
  assert.equal(headlineRowText(row(null)), "Conditions: Fair");
  assert.equal(headlineRowText(row(undefined)), null);
  assert.equal(headlineRowText(row(null, { snow_report: null, cond_rating: "good" })), null);
  assert.equal(conditionsClause("fair", snowScore(81, "great")), "Conditions today: Fair");
  assert.equal(conditionsClause("fair", CONDITIONS), "Conditions rating: fair");
  assert.equal(conditionsClause("fair", undefined), "Conditions rating: fair");
  assert.equal(leadingScore(CONDITIONS), null);
});

test("a Snow Score at a resort between seasons carries the site's caption words, on every form", () => {
  const ahead = { ...OPENED, confirmed_open: "2026-12-18" };
  const closed = { ...OPENED, confirmed_open: null, closing_date: "2026-12-01" };
  for (const [opening, words] of [[ahead, "pre-season"], [closed, "closed for the season"]] as const) {
    const doc = serializeResort(resort(), { now: NOW, opening, score: ROW });
    assert.equal(headlineLines(doc)[0], `Snow Score: 81 of 100 (great), as of 2026-12-09; the resort is ${words}. The rating peakcam.io leads with.`);
    assert.match(resortMarkdown(doc, { now: NOW }), new RegExp(`^Snow Score: .*/score-components\\. Snowbird is ${words}\\.$`, "m"));
    assert.equal(headlineRowText(serializeResortLight(resort(), { now: NOW, opening, score: ROW })), `Snow Score 81 (great, 2026-12-09), ${words}`);
  }
  // Open, closed today or unknown: no caption, as on the site.
  for (const status of ["OPEN", "CLOSED_TODAY", "UNKNOWN", null, undefined] as Array<ResortStatus | null | undefined>) assert.equal(betweenSeasonsText(status), null, String(status));
});

test("the answer sentence dates the score by its own day and says when the resort is between seasons", () => {
  const great = snowScore(87, "great");
  assert.equal(snowScoreAnswerSentence(great, "OPEN"), "PeakCam Snow Score: 87 of 100 (great), as of Dec 9.");
  assert.equal(snowScoreAnswerSentence(great, "PRE_SEASON"), "PeakCam Snow Score: 87 of 100 (great), as of Dec 9; the resort is pre-season.");
  assert.equal(snowScoreAnswerSentence(great, "OFF_SEASON"), "PeakCam Snow Score: 87 of 100 (great), as of Dec 9; the resort is closed for the season.");
  for (const status of ["CLOSED_TODAY", "UNKNOWN", null, undefined] as Array<ResortStatus | null | undefined>) {
    assert.equal(snowScoreAnswerSentence(great, status), "PeakCam Snow Score: 87 of 100 (great), as of Dec 9.", String(status));
  }
  for (const headline of [CONDITIONS, null, undefined]) assert.equal(snowScoreAnswerSentence(headline, "OPEN"), null);
});

test("the recommendableToday note prints only where the verdict and the Snow Score point different ways", () => {
  const no = { recommendableToday: false, reasons: ["base 20 in (snotel, recent)", RATING_POOR_REASON] };
  const yes = { recommendableToday: true, reasons: ["base 20 in (snotel, recent)"] };
  assert.equal(recommendationNote(no, snowScore(60, "good")), "This gate reads the conditions rating, not the Snow Score, which is 60 of 100 (good).");
  assert.equal(recommendationNote(no, snowScore(81, "great")), "This gate reads the conditions rating, not the Snow Score, which is 81 of 100 (great).");
  assert.equal(recommendationNote(yes, snowScore(30, "poor")), "This gate reads the conditions rating, not the Snow Score, which is 30 of 100 (poor).");
  // They agree, or the score sits in between.
  assert.equal(recommendationNote(no, snowScore(40, "fair")), null);
  assert.equal(recommendationNote(no, snowScore(30, "poor")), null);
  assert.equal(recommendationNote(yes, snowScore(40, "fair")), null);
  assert.equal(recommendationNote(yes, snowScore(81, "great")), null);
  // Withheld because the resort is closed: that has nothing to do with either rating.
  assert.equal(recommendationNote({ recommendableToday: false, reasons: ["status is PRE_SEASON"] }, snowScore(87, "great")), null);
  for (const headline of [CONDITIONS, null, undefined]) assert.equal(recommendationNote(no, headline), null);
});

test("the resort and snow-report alternates open with the Snow Score and call the other rating Conditions today", () => {
  const quiet = { now: NOW, history: [], forecast: null, userReportCount48h: 0 };
  const doc = serializeResort(resort(), { now: NOW, score: ROW });
  const full = resortMarkdown(doc, { now: NOW });
  const snow = snowReportMarkdown(doc, quiet);
  const line = "Snow Score: As of Dec 9, Snowbird's PeakCam Snow Score is 81 of 100 (great): ";
  assert.ok(full.startsWith(`# Snowbird, Utah: snow report and webcams\n\n${line}`), full.slice(0, 200));
  assert.ok(snow.startsWith(`# Snowbird snow report: measured conditions\n\n${line}`), snow.slice(0, 200));
  for (const md of [full, snow]) {
    assert.equal(md.match(/^Snow Score: /gm)?.length, 1, "the score line is printed once");
    assert.match(md, / Conditions today: Fair; packed powder\. /i);
    assert.doesNotMatch(md, /Conditions rating/);
  }

  // No usable score: the fallback line, and the rating keeps its full name.
  for (const score of [null, NO_REPORT_ROW]) {
    const md = resortMarkdown(serializeResort(resort(), { now: NOW, score }), { now: NOW });
    assert.ok(md.startsWith("# Snowbird, Utah: snow report and webcams\n\nNo usable Snow Score today, so the conditions rating leads: fair.\n\nAs of "), md.slice(0, 200));
    assert.match(md, / Conditions rating: fair; /);
  }
  // A score computed without a snow report is still served, below the lead, as `score` is.
  const noReport = resortMarkdown(serializeResort(resort(), { now: NOW, score: NO_REPORT_ROW }), { now: NOW });
  assert.ok(noReport.indexOf("\nSnow Score: ") > noReport.indexOf("\nSeason: "));
  // With no snow report today either, no line says that score is unusable, so it is left out: "22 of 100 (poor)" would read as a verdict.
  const nothing = resortMarkdown(serializeResort(resort({ snow_report: null }), { now: NOW, score: NO_REPORT_ROW }), { now: NOW });
  assert.match(nothing, /PeakCam has no snow report for Snowbird yet\./);
  assert.doesNotMatch(nothing, /Snow Score|22 of 100/);
  // Scores not loaded: the document is what it was before the headline existed.
  const unscored = resortMarkdown(serializeResort(resort(), { now: NOW }), { now: NOW });
  assert.ok(unscored.startsWith("# Snowbird, Utah: snow report and webcams\n\nAs of "));
  assert.doesNotMatch(unscored, /Snow Score/);
});

test("the alternates explain a verdict that disagrees with the headline, in one sentence", () => {
  const poor = resort({ snow_report: report({ auto_cond_rating: "poor" }) });
  const view = resortConditionsView(poor, { now: NOW, opening: OPENED, operator: null, observationStations: [] });
  assert.equal(view.contract.recommendableToday, false);
  assert.equal(view.contract.reasons.at(-1), RATING_POOR_REASON);
  const note = /^Recommendable today: no\. .*; PeakCam conditions rating is poor\. This gate reads the conditions rating, not the Snow Score, which is 81 of 100 \(great\)\.$/m;
  const doc = serializeResort(poor, { now: NOW, score: ROW });
  assert.match(resortMarkdown(doc, { now: NOW, conditions: view }), note);
  assert.match(snowReportMarkdown(doc, { now: NOW, conditions: view, history: [], forecast: null, userReportCount48h: 0 }), note);
  // The same day without a score: the verdict and its reasons, unchanged.
  const unscored = resortMarkdown(serializeResort(poor, { now: NOW, score: null }), { now: NOW, conditions: view });
  assert.match(unscored, /^Recommendable today: no\. .*; PeakCam conditions rating is poor\.$/m);
});

test("the compact report names the rating row by whichever rating leads", () => {
  assert.match(compactMarkdown(serializeResort(resort(), { now: NOW, score: ROW })), /\n\| Conditions today \| fair \|\n/);
  assert.match(compactMarkdown(serializeResort(resort(), { now: NOW, score: null })), /\n\| Conditions rating \| fair \|\n/);
});

test("/index.md leaves out a resort that is out of season for its hemisphere, whatever its status says", () => {
  const at = (id: string, name: string, lat: number) => resort({ id, slug: id, name, lat, snow_report: report({ resort_id: id }) });
  const resorts = [at("corralco", "Corralco", -38.4), at("alta", "Alta", 40.59)];
  const row = (id: string, score: number): ResortScoreRow => ({ ...ROW, resort_id: id, score, rating: score >= 75 ? "great" : "good" });
  const scores = { corralco: row("corralco", 84), alta: row("alta", 72) };
  // No closing date on file for either resort: December leaves Corralco "unknown", July leaves Alta "open" from November.
  const openings = new Map([["alta", { ...OPENED, resort_id: "alta" }]]);
  const december = serializeResortList(resorts, { now: NOW, openings, scores });
  assert.equal(december.resorts.find((r) => r.slug === "corralco")?.operatingStatus, "UNKNOWN");
  assert.deepEqual(topSnowScores(december).map((r) => r.slug), ["alta"]);
  const july = serializeResortList(resorts, { now: new Date("2027-07-15T18:00:00Z"), openings, scores });
  assert.notEqual(july.resorts.find((r) => r.slug === "alta")?.operatingStatus, "OFF_SEASON");
  assert.deepEqual(topSnowScores(july).map((r) => r.slug), ["corralco"]);
});

test("/index.md lists the best Snow Scores, without resorts that are between seasons", () => {
  const named = (id: string, name: string, over: Partial<ResortWithData> = {}) => resort({ id, slug: id, name, snow_report: report({ resort_id: id }), ...over });
  const resorts = [
    named("snowbird", "Snowbird"),
    named("brighton", "Brighton"),
    named("shames", "Shames Mountain", { state: "BC", country: "CA", snow_report: report({ resort_id: "shames", source: "open_meteo" }) }),
    named("model", "Model Hill", { snotel_station_id: null, snow_report: report({ resort_id: "model", source: "open_meteo", new_snow_24h: 4 }) }),
    named("unscored", "Unscored"),
    named("empty", "No Report", { snow_report: null }),
  ];
  const row = (id: string, score: number, rating: ConditionRating): ResortScoreRow => ({ ...ROW, resort_id: id, score, rating });
  const scores = { snowbird: row("snowbird", 81, "great"), brighton: row("brighton", 72, "good"), shames: row("shames", 87, "great"), model: row("model", 60, "good"), empty: { ...NO_REPORT_ROW, resort_id: "empty" } };
  const openings = new Map([["shames", { ...OPENED, resort_id: "shames", confirmed_open: "2026-12-18" }]]);
  const list = serializeResortList(resorts, { now: NOW, openings, scores });
  assert.equal(list.resorts.find((r) => r.slug === "shames")?.operatingStatus, "PRE_SEASON");
  assert.deepEqual(topSnowScores(list).map((r) => r.slug), ["snowbird", "brighton", "model"]);
  assert.equal(topSnowScores(list, 1).length, 1);

  const md = indexMarkdown(list);
  assert.ok(md.includes("## Best Snow Scores today\n\nAs of Dec 9, the best PeakCam Snow Scores are Snowbird (81 of 100), Brighton (72) and Model Hill (60). The Snow Score (0 to 100) is the rating PeakCam leads with: https://www.peakcam.io/methodology#headline\n"));
  assert.ok(md.includes("| 1 | [Snowbird](https://www.peakcam.io/resorts/snowbird), Utah | 81 (great) | 0 in | 32 in | https://www.peakcam.io/resorts/snowbird/index.md |"));
  // A model number is marked in this mixed table.
  assert.ok(md.includes("| 3 | [Model Hill](https://www.peakcam.io/resorts/model), Utah | 60 (good) | 4 in (model) | 32 in (model) |"));
  assert.ok(md.includes("Resorts that are pre-season, closed for the season or out of season are left out. Every resort by Snow Score: https://www.peakcam.io/api/v1/snow-report?sort=score"));
  assert.ok(!md.includes("Shames"));
  assert.ok(md.indexOf("## Best Snow Scores today") < md.indexOf("## Most new snow in the last 24 hours"));

  // No scores loaded, or none usable: no section, no empty table.
  assert.doesNotMatch(indexMarkdown(serializeResortList(resorts, { now: NOW, openings })), /Snow Score/);
  assert.doesNotMatch(indexMarkdown(serializeResortList(resorts, { now: NOW, openings, scores: {} })), /Snow Score/);
});
