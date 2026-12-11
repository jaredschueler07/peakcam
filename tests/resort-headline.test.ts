// The resort overview leads with the Snow Score.
//
// The hero's one verdict is the resort's Snow Score (number, word, the name
// "Snow Score"), linked to the card that explains it; the conditions rating is
// the labelled fallback for a resort with no usable score, and Off-season wins
// over both. The page builds the hero's input and the card's document from
// the same stored row, so these tests do too.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderWithRouter } from "./helpers/render-with-router";
import { renderToStaticMarkup } from "react-dom/server";
import { NearbyResorts } from "../components/resort/NearbyResorts";
import { ResortDetailPage } from "../components/resort/ResortDetailPage";
import type { NearbyResortSummary } from "../lib/geo";
import { toHeadlineScore } from "../lib/headline-score-rows";
import { buildScoreDocument } from "../lib/public-api/score";
import { buildScoreInput, computeScore, type ScoreInput } from "../lib/score";
import type { ConditionRating, ResortScoreRow, ResortWithData, SnowReport } from "../lib/types";

/** 9 December: in season north of the equator, off-season south of it (lib/map-utils.ts isOffSeason). */
const DECEMBER = Date.parse("2026-12-09T18:00:00Z");
const NOW = new Date(DECEMBER);

function snow(over: Partial<SnowReport> = {}): SnowReport {
  return {
    id: "s",
    resort_id: "r",
    base_depth: 36,
    new_snow_24h: 0,
    new_snow_48h: 0,
    trails_open: null,
    trails_total: null,
    lifts_open: null,
    lifts_total: null,
    conditions: null,
    source: "snotel",
    updated_at: "2026-12-09T12:00:00Z",
    swe_in: 9.5,
    pct_of_normal: 95,
    trend_7d: "stable",
    outlook: "stable",
    auto_cond_rating: "fair",
    snowing_now: false,
    ...over,
  };
}

function resort(over: Partial<ResortWithData> = {}): ResortWithData {
  return {
    id: "r",
    name: "Testline Peak",
    slug: "testline-peak",
    state: "CO",
    country: "US",
    region: "Colorado Rockies",
    lat: 39.6,
    lng: -106.4,
    website_url: null,
    cam_page_url: null,
    cond_rating: "fair",
    snotel_station_id: "1234:CO:SNTL",
    x_url: null,
    facebook_url: null,
    instagram_url: null,
    is_active: true,
    created_at: "2026-01-01T00:00:00Z",
    snow_report: snow(),
    cams: [],
    ...over,
  };
}

// ── Stored score rows, as scripts/score-sync.ts writes them ──

function scoreInput(over: Partial<ScoreInput> = {}): ScoreInput {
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

function storedRow(input: ScoreInput, over: Partial<ResortScoreRow> = {}): ResortScoreRow {
  const result = computeScore(input);
  return JSON.parse(JSON.stringify({ resort_id: "r", date: result.date, score: result.score, rating: result.rating, components: result.components, scored_by: result.scoredBy, ...over })) as ResortScoreRow;
}

/** A great day: the fixture resort's conditions rating is Fair, so the two systems disagree as they did for Snowbird on 2026-12-09. */
const GREAT_ROW = storedRow(scoreInput());
/** A good week under a storm morning: the conditions rating can outrank it. */
const GOOD_ROW = storedRow(scoreInput(), { score: 61, rating: "good" });
/** The scorer found no snow report: forecast and status points only. */
const NO_REPORT_ROW = storedRow(buildScoreInput({ date: "2026-12-09", hasStation: true, report: null, daily: [], forecast: { total7dCm: 60, modelCount: 9, tempMaxC: -4 }, status: { value: "OPEN", source: "operator" } }));

interface PageOptions {
  /** Today's stored row; null for a resort the index has no current row for. */
  row?: ResortScoreRow | null;
  /** The 30-day history read; null when that read failed. */
  history?: ResortScoreRow[] | null;
  /** Leave the card's document off altogether (a page that passes only the hero's input). */
  withoutCard?: boolean;
}

/** The overview as app/resorts/[slug]/page.tsx renders it: one stored row feeds the hero's light score and the card's document. */
function page(t: TestContext, r: ResortWithData, { row = null, history = row ? [row] : [], withoutCard = false }: PageOptions = {}): string {
  t.mock.timers.enable({ apis: ["Date"], now: DECEMBER });
  const score = withoutCard ? null : buildScoreDocument(r, { today: row, history }, { now: NOW });
  return renderWithRouter(createElement(ResortDetailPage, { resort: r, weather: null, score, headlineScore: row ? toHeadlineScore(row) : null }));
}

/** The hero: from the H1 to the start of the page content. */
function hero(html: string): string {
  const start = html.indexOf("<h1");
  const end = html.indexOf('<div class="max-w-5xl mx-auto px-4 py-8');
  assert.ok(start >= 0 && end > start, "the hero moved: update this test");
  return html.slice(start, end);
}

/** Markup as a reader sees it: tags dropped, entities decoded, whitespace collapsed. */
function text(html: string): string {
  return html.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
}

/** The jump-nav pills in order, as [target, label]. */
function jumpNav(html: string): string[][] {
  const nav = html.match(/<nav aria-label="Resort sections"[^>]*>([\s\S]*?)<\/nav>/);
  assert.ok(nav, "the jump-nav moved: update this test");
  return [...nav[1].matchAll(/<a href="#([^"]+)"[^>]*>([^<]*)<\/a>/g)].map((m) => [m[1], m[2]]);
}

// ── Hero ─────────────────────────────────────────────────────

test("a scored resort's hero shows one verdict, the Snow Score, linked to its card", (t) => {
  assert.equal(GREAT_ROW.rating, "great", "the fixture is a great day");
  const html = page(t, resort({ cond_rating: "fair" }), { row: GREAT_ROW });
  const top = hero(html);

  // One verdict: the score's block, and no conditions chip beside it.
  assert.equal(top.split('data-rating-system="').length - 1, 1);
  assert.match(top, /data-rating-system="score"/);
  assert.doesNotMatch(top, /data-testid="condition-badge"/);
  assert.match(text(top), new RegExp(`Snow Score ${GREAT_ROW.score} GREAT`));
  assert.doesNotMatch(text(top), /Fair|Conditions/);

  // Caption and chip are one link to the card, with a 44px target.
  const link = top.match(/<a href="#snow-score" class="([^"]*)">([\s\S]*?)<\/a>/);
  assert.ok(link, "the verdict does not link to #snow-score");
  assert.ok(link[1].split(/\s+/).includes("min-h-11") && link[1].split(/\s+/).includes("min-w-11"), `no 44px target: ${link[1]}`);
  assert.equal(text(link[2]), `Snow Score ${GREAT_ROW.score} GREAT`);
  assert.match(html, /<section id="snow-score"/, "the link's target is on the page");

  // The conditions rating is in the chip's tooltip, named.
  assert.match(top, new RegExp(`title="PeakCam Snow Score ${GREAT_ROW.score} of 100 \\(great\\), as of 2026-12-09\\. [^"]* Conditions rating from today(&#x27;|')s snow report: Fair\\."`));
});

test("a resort with no usable score keeps the labelled conditions rating in the hero", (t) => {
  for (const options of [{}, { row: null, history: [] }, { withoutCard: true }] satisfies PageOptions[]) {
    const top = hero(page(t, resort({ cond_rating: "fair" }), options));
    t.mock.timers.reset();
    assert.match(top, /data-testid="condition-badge"/);
    assert.match(text(top), /Conditions: Fair/);
    assert.doesNotMatch(top, /data-rating-system|#snow-score/);
    assert.doesNotMatch(text(top), /Snow Score/);
  }
});

test("a score from a day with no snow report is not the hero's verdict, though its card still renders", (t) => {
  assert.equal(toHeadlineScore(NO_REPORT_ROW), null, "the fixture is a no-report row");
  const html = page(t, resort({ cond_rating: "fair" }), { row: NO_REPORT_ROW });
  const top = hero(html);
  assert.match(text(top), /Conditions: Fair/);
  assert.doesNotMatch(top, /data-rating-system|#snow-score/);
  // The card is the score's own explanation and a published deep link: it stays.
  assert.match(html, /<section id="snow-score"/);
});

test("off-season the hero says Off-season and no verdict, whatever the score", (t) => {
  const portillo = resort({ lat: -32.8, country: "CL", state: "Chile", snotel_station_id: null, cond_rating: "fair" });
  const html = page(t, portillo, { row: GREAT_ROW });
  const top = hero(html);
  assert.match(text(top), /Off-season/);
  assert.doesNotMatch(top, /data-rating-system|condition-badge|#snow-score/);
  assert.doesNotMatch(text(top), /Snow Score|GREAT|Fair/);
  // The card stays (it is a published deep link), with no line about the conditions rating.
  assert.match(html, /<section id="snow-score"/);
  assert.doesNotMatch(html, /score-vs-conditions/);
});

test("the hero never shows a score without its card: today's row renders the card even when the history read failed", (t) => {
  const html = page(t, resort(), { row: GREAT_ROW, history: null });
  assert.match(hero(html), /<a href="#snow-score"/);
  assert.match(html, /<section id="snow-score"/);
  assert.match(html, new RegExp(`data-testid="score-card" data-score="${GREAT_ROW.score}"`));
  assert.deepEqual(jumpNav(html)[0], ["snow-score", "Snow Score"]);
});

test("without the card's document the verdict is plain: nothing links to a section that is not there", (t) => {
  const html = page(t, resort(), { row: GREAT_ROW, withoutCard: true });
  const top = hero(html);
  assert.match(top, /data-rating-system="score"/);
  assert.doesNotMatch(top, /#snow-score/);
  assert.doesNotMatch(html, /<section id="snow-score"/);
});

test("on a storm morning the hero adds what today's snow report says, and only when it outranks the score", (t) => {
  const ahead = hero(page(t, resort({ cond_rating: "great" }), { row: GOOD_ROW }));
  assert.match(ahead, /<span[^>]*data-testid="conditions-today"[^>]*>Conditions today: Great<\/span>/);
  assert.match(text(ahead), /Snow Score 61 GOOD Conditions today: Great/);
  t.mock.timers.reset();

  // The usual direction (the score is the higher word) and agreement print nothing extra.
  for (const cond of ["fair", "poor", "good"] as ConditionRating[]) {
    const top = hero(page(t, resort({ cond_rating: cond }), { row: GOOD_ROW }));
    t.mock.timers.reset();
    assert.doesNotMatch(top, /conditions-today|Conditions today/, cond);
  }
});

test("the caption says so when the score counted a mountain that is not open", (t) => {
  const preSeason = storedRow(scoreInput({ status: { value: "PRE_SEASON", source: "profile" } }));
  assert.equal(toHeadlineScore(preSeason)?.status, "PRE_SEASON", "the fixture carries its status");
  const top = hero(page(t, resort(), { row: preSeason }));
  assert.match(text(top), new RegExp(`Snow Score · Pre-season ${preSeason.score} ${String(preSeason.rating).toUpperCase()}`));
});

// ── Score card: where the conditions rating stays on the overview ──

/** The card's line about the conditions rating, as text; null when the card prints none. */
function cardNote(html: string): string | null {
  const note = html.match(/<p[^>]*data-testid="score-vs-conditions"[^>]*>([\s\S]*?)<\/p>/);
  return note ? text(note[1]) : null;
}

test("in season the card under the hero says what today's snow report rates on its own", (t) => {
  // Disagreeing: the hero says 80-something Great, the card names the Fair and explains it.
  const differs = cardNote(page(t, resort({ cond_rating: "fair" }), { row: GREAT_ROW }));
  assert.ok(differs?.startsWith("Today's snow report on its own rates Fair. That is the conditions rating "), String(differs));
  t.mock.timers.reset();
  // Agreeing: the rating does not leave the page, it gets the short line.
  assert.equal(cardNote(page(t, resort({ cond_rating: "great" }), { row: GREAT_ROW })), "Today's snow report on its own also rates Great.");
});

// ── Jump-nav ─────────────────────────────────────────────────

test("the jump-nav leads with Snow Score when the card renders, and its second system is not called Conditions", (t) => {
  assert.deepEqual(jumpNav(page(t, resort(), { row: GREAT_ROW })), [
    ["snow-score", "Snow Score"],
    ["cameras", "Cameras"],
    ["conditions-report", "Snow report"],
    ["forecast", "Forecast"],
  ]);
  t.mock.timers.reset();
  // No card, no pill: every pill points at a section that is on the page.
  assert.deepEqual(jumpNav(page(t, resort())), [
    ["cameras", "Cameras"],
    ["conditions-report", "Snow report"],
    ["forecast", "Forecast"],
  ]);
});

// ── Nearby cards ─────────────────────────────────────────────

const neighbour = (over: Partial<NearbyResortSummary> = {}): NearbyResortSummary => ({
  slug: "alta",
  name: "Alta",
  miles: 1.2,
  baseDepth: 34,
  newSnow24h: 0,
  camCount: 4,
  rating: "fair",
  ...over,
});

/** Each nearby card's markup, in order. */
function nearbyCards(resorts: NearbyResortSummary[], offSeason = false): string[] {
  const html = renderToStaticMarkup(createElement(NearbyResorts, { resortName: "Snowbird", resortSlug: "snowbird", resorts, stateHub: null, regionHub: null, offSeason }));
  return [...html.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => m[1]);
}

test("a scored neighbour's card shows its Snow Score, not its conditions rating", () => {
  // Snowbird's neighbours on 2026-12-09: conditions Fair, Snow Score Good.
  const [card] = nearbyCards([neighbour({ score: { date: "2026-12-09", score: 72, rating: "good" } })]);
  assert.match(card, /data-rating-system="score"/);
  assert.doesNotMatch(card, /data-testid="condition-badge"/);
  assert.match(text(card), /Snow Score 72 GOOD Live cams →$/);
  assert.doesNotMatch(text(card), /Fair|Conditions/);
  // The Fair is in the tooltip, named.
  assert.match(card, /title="PeakCam Snow Score 72 of 100 \(good\), as of 2026-12-09\. [^"]* Conditions rating from today(&#x27;|')s snow report: Fair\."/);
  // The card is one link: the verdict inside it is not a second one.
  assert.equal(card.split("<a ").length - 1, 1);
  assert.doesNotMatch(card, /#snow-score/);
});

test("in a mixed list each card names the system its word came from", () => {
  const cards = nearbyCards([
    neighbour({ score: { date: "2026-12-09", score: 81, rating: "great" } }),
    neighbour({ slug: "brighton", name: "Brighton", rating: "good" }),
    neighbour({ slug: "nowhere", name: "Nowhere", rating: null }),
  ]);
  assert.match(text(cards[0]), /Snow Score 81 GREAT Live cams →$/);
  assert.match(text(cards[1]), /Conditions: Good Live cams →$/);
  assert.doesNotMatch(text(cards[1]), /Snow Score/);
  // No score and no rating: no verdict at all, and no empty chip.
  assert.doesNotMatch(cards[2], /data-rating-system|condition-badge/);
  assert.match(text(cards[2]), /4 Live cams →$/);
});

test("off-season a nearby card shows no verdict, whatever the score", () => {
  const [card] = nearbyCards([neighbour({ score: { date: "2026-12-09", score: 37, rating: "fair" } })], true);
  assert.match(text(card), /Off-season Live cams →$/);
  assert.doesNotMatch(card, /data-rating-system|condition-badge/);
  assert.doesNotMatch(text(card), /Snow Score|FAIR|Fair|Conditions/);
});

test("a nearby card says so when today's snow report outranks the neighbour's score, or the score counted a closed mountain", () => {
  const [storm] = nearbyCards([neighbour({ rating: "great", score: { date: "2026-12-09", score: 61, rating: "good" } })]);
  assert.match(text(storm), /Snow Score 61 GOOD Conditions today: Great Live cams →$/);
  const [preSeason] = nearbyCards([neighbour({ score: { date: "2026-12-09", score: 61, rating: "good", status: "PRE_SEASON" } })]);
  assert.match(text(preSeason), /Snow Score · Pre-season 61 GOOD Live cams →$/);
});

test("a scored nearby card's footer still wraps instead of crushing the link", () => {
  // The verdict block never shrinks; with "Model" and the link it is wider than a 253px card.
  const [card] = nearbyCards([neighbour({ camCount: 0, modelEstimate: true, score: { date: "2026-12-09", score: 81, rating: "great" } })]);
  const footer = card.match(/<div class="([^"]*)"><div class="([^"]*)" data-rating-system="score">/);
  assert.ok(footer, "the verdict's row moved: update this test");
  assert.ok(footer[1].split(/\s+/).includes("flex-wrap"), `footer row does not wrap: ${footer[1]}`);
  assert.ok(footer[2].split(/\s+/).includes("shrink-0"), `the verdict can be crushed: ${footer[2]}`);
  assert.match(text(card), /Snow Score 81 GREAT Model \(weather-model estimate\) Snow report →$/);
});

// ── Page wiring ──────────────────────────────────────────────

test("the page takes the hero's and the neighbours' verdicts from the one light index, and sends no raw score rows to the browser", () => {
  const source = readFileSync("app/resorts/[slug]/page.tsx", "utf8");
  // One index read: the card's document takes its raw row, and the shared loader makes the light index from the same rows.
  assert.equal(source.match(/getLatestScoresIndex\(\)/g)?.length, 1);
  assert.match(source, /const scoreRead = getLatestScoresIndex\(\);/);
  assert.match(source, /\bscoreRead\.catch\(\(\) => null\),/);
  assert.match(source, /\bloadHeadlineScores\(\(\) => scoreRead\),/);
  assert.match(source, /headlineScore=\{headlineScores\[resort\.id\] \?\? null\}/);
  assert.match(source, /summarizeNearby\(nearbyResorts\(resort, allResorts\), \(r\) => headlineScores\[r\.id\]\)/);
  // The raw rows carry every component's basis text (about 241 KB for the catalogue).
  assert.doesNotMatch(source, /=\{scoreIndex\b/);
});
