// The home page leads with the Snow Score.
//
// Wherever the home / browse cluster gives a mountain one verdict (the "Best
// right now" strip, a resort card, "The Goods", the Great / Good / Fair / Poor
// chips, the Best sort and the tail of Popular) it is the resort's Snow Score,
// and the conditions rating is the labelled fallback for a resort with no
// usable score (lib/headline-rating.ts). These tests render the components as
// the server sends them, with the light score index app/page.tsx passes down.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { renderWithRouter } from "./helpers/render-with-router";
import { FeaturedRow, type FeaturedScores } from "../components/browse/BrowsePage";
import { SummitResortCard } from "../components/browse/SummitResortCard";
import type { HeadlineScoreInput } from "../lib/headline-rating";
import { scoreRating } from "../lib/score";
import type { ResortWithData } from "../lib/types";

/** Markup with the tags and attributes removed: what a reader sees. */
function visibleText(html: string): string {
  return html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

const unescape = (html: string) => html.replace(/&#x27;/g, "'").replace(/&amp;/g, "&");

/** 9 December: in season in the north, the local summer in the Andes. */
const DECEMBER = Date.parse("2026-12-09T18:00:00Z");

/** A light score as lib/headline-score-rows.ts builds it: the word is the ladder of the number. */
const light = (score: number, over: Partial<HeadlineScoreInput> = {}): HeadlineScoreInput => ({ date: "2026-12-09", score, rating: scoreRating(score), ...over });

const SENTENCE = { segments: [{ text: "As of Dec 9, the best PeakCam Snow Score is " }, { text: "Alta", href: "/resorts/alta" }, { text: " (78 of 100)." }] };
const featuredScores = (scores: Record<string, HeadlineScoreInput>): FeaturedScores => ({ scores, sentence: SENTENCE });

/** A resort the "Best right now" strip accepts: in season, rated, with a report and two active resort cams. */
function resort(slug: string, over: Record<string, unknown> = {}): ResortWithData {
  const cam = (n: number) => ({ id: `${slug}-cam-${n}`, resort_id: `id-${slug}`, name: `Cam ${n}`, embed_type: "iframe", embed_url: `https://player.example.com/${slug}/${n}`, youtube_id: null, is_active: true, kind: "resort", consecutive_failures: 0, auto_disabled: false, last_checked_at: "2026-12-09T12:00:00Z", created_at: "2026-01-01T00:00:00Z" });
  return {
    id: `id-${slug}`,
    slug,
    name: slug.split("-").map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" "),
    state: "UT",
    country: "US",
    region: "Wasatch",
    lat: 40.59,
    lng: -111.64,
    website_url: null,
    cam_page_url: null,
    cond_rating: "fair",
    snotel_station_id: "766:UT:SNTL",
    is_active: true,
    created_at: "2026-01-01T00:00:00Z",
    cams: [cam(1), cam(2)],
    snow_report: {
      id: `snow-${slug}`, resort_id: `id-${slug}`, base_depth: 60, new_snow_24h: 2, new_snow_48h: 3, trails_open: null, trails_total: null,
      lifts_open: null, lifts_total: null, conditions: null, source: "snotel", updated_at: "2026-12-09T12:00:00Z",
      swe_in: 9.5, pct_of_normal: 95, trend_7d: "stable", outlook: "stable", auto_cond_rating: "fair", snowing_now: false,
    },
    ...over,
  } as unknown as ResortWithData;
}

/** The verdict blocks in a piece of markup, in order: the system, everything a reader sees in the block, and the chip's tooltip. */
function verdicts(html: string) {
  return [...html.matchAll(/<div class="[^"]*" data-rating-system="(score|conditions)">([\s\S]*?)<\/div>/g)].map((m) => ({
    system: m[1],
    text: visibleText(m[2]),
    title: unescape(m[2].match(/<span class="[^"]*" title="([^"]*)">/)?.[1] ?? ""),
  }));
}

// ── "Best right now" strip ───────────────────────────────────

/** The strip's cards in order: the resort each links to and its verdict block. */
function stripCards(html: string) {
  return [...html.matchAll(/<a class="group relative flex-shrink-0 w-72[^"]*" href="\/resorts\/([^"]+)">([\s\S]*?)<\/a>/g)].map((m) => ({ slug: m[1], verdict: verdicts(m[2])[0] ?? null }));
}

function renderStrip(t: TestContext, resorts: ResortWithData[], scores: FeaturedScores | null): string {
  t.mock.timers.enable({ apis: ["Date"], now: DECEMBER });
  return renderToStaticMarkup(createElement(FeaturedRow, { resorts, scores }));
}

test("the strip never leads with a mountain whose score counted pre-season or closed for the season", (t) => {
  // Shames Mountain on 2026-12-09: 87, the top score on the site, and pre-season.
  const resorts = [resort("shames-mountain", { cond_rating: "good" }), resort("alta"), resort("snowbird"), resort("valle-closed")];
  const scores = featuredScores({
    "id-shames-mountain": light(87, { status: "PRE_SEASON" }),
    "id-alta": light(78),
    "id-snowbird": light(61),
    "id-valle-closed": light(70, { status: "OFF_SEASON" }),
  });
  const cards = stripCards(renderStrip(t, resorts, scores));
  assert.deepEqual(cards.map((card) => [card.slug, card.verdict?.text]), [["alta", "Snow Score 78 GREAT"], ["snowbird", "Snow Score 61 GOOD"]]);
  t.mock.timers.reset();

  // With only those two mountains scored well, there is no strip at all.
  const closedOnly = featuredScores({ "id-shames-mountain": light(87, { status: "PRE_SEASON" }), "id-alta": light(20), "id-snowbird": light(12) });
  assert.equal(renderStrip(t, resorts, closedOnly), "");
});

test("a strip card's tooltip carries the conditions rating as the secondary fact", (t) => {
  const cards = stripCards(renderStrip(t, [resort("alta")], featuredScores({ "id-alta": light(78) })));
  assert.equal(cards.length, 1);
  assert.ok(cards[0].verdict!.title.startsWith("PeakCam Snow Score 78 of 100 (great), as of 2026-12-09. "), cards[0].verdict!.title);
  assert.ok(cards[0].verdict!.title.endsWith(" Conditions rating from today's snow report: Fair."), cards[0].verdict!.title);
  // The word itself is not on the card: one verdict.
  assert.equal(cards[0].verdict!.text, "Snow Score 78 GREAT");
});

test("on a storm morning a strip card says Conditions today under its score, and only then", (t) => {
  // Schweitzer on 2026-12-09: conditions Great after the overnight snow, Snow Score 61 Good.
  const resorts = [resort("schweitzer", { cond_rating: "great" }), resort("snowbird", { cond_rating: "fair" }), resort("brighton", { cond_rating: "good" })];
  const scores = featuredScores({ "id-schweitzer": light(61), "id-snowbird": light(81), "id-brighton": light(58) });
  const cards = stripCards(renderStrip(t, resorts, scores));
  assert.deepEqual(cards.map((card) => [card.slug, card.verdict?.text]), [
    ["snowbird", "Snow Score 81 GREAT"],
    ["schweitzer", "Snow Score 61 GOOD Conditions today: Great"],
    ["brighton", "Snow Score 58 GOOD"],
  ]);
});

test("the strip's source prints no chip of its own: the shared badge is the only verdict markup", () => {
  const source = readFileSync("components/browse/BrowsePage.tsx", "utf8");
  assert.match(source, /<HeadlineBadge headline=\{headline\} conditionsRating=\{resort\.cond_rating\} \/>/);
  assert.doesNotMatch(source, /bg-great|bg-good|bg-fair|bg-poor/);
  assert.doesNotMatch(source, /snowScoreTitle|conditionsTitle/);
});

// ── Resort card ──────────────────────────────────────────────

const FILL = /(?<![\w/-])bg-(great|good|fair|poor)(?![\w/-])/g;

function renderCard(t: TestContext, element: ReactElement): string {
  t.mock.timers.enable({ apis: ["Date"], now: DECEMBER });
  return renderWithRouter(element);
}

/** The card's verdict row: everything between the stat strip and the end of the card's link. */
function verdictRow(html: string): string {
  const row = html.match(/<div class="flex items-end justify-between gap-2 pt-1">([\s\S]*?)<\/a>/);
  assert.ok(row, "the card's verdict row moved: update this test");
  return row[1];
}

test("a scored card shows one verdict, the Snow Score, and keeps the conditions word in the tooltip", (t) => {
  // Snowbird on 2026-12-09: conditions Fair, Snow Score 81 Great.
  const html = renderCard(t, createElement(SummitResortCard, { resort: resort("snowbird"), score: light(81) }));
  const [verdict, ...more] = verdicts(html);
  assert.deepEqual(more, [], "one verdict block");
  assert.equal(verdict.system, "score");
  assert.equal(verdict.text, "Snow Score 81 GREAT");
  assert.ok(verdict.title.startsWith("PeakCam Snow Score 81 of 100 (great), as of 2026-12-09. "), verdict.title);
  assert.ok(verdict.title.endsWith(" Conditions rating from today's snow report: Fair."), verdict.title);
  // One chip in the whole card, in the score's colour.
  assert.deepEqual([...html.matchAll(FILL)].map((m) => m[1]), ["great"]);
  // The conditions rating is not on the card as a word or as a label.
  assert.doesNotMatch(visibleText(html), /FAIR|Fair|Conditions/);
  assert.doesNotMatch(html, /condition-badge/);
});

test("an unscored card falls back to the conditions rating, labelled as such", (t) => {
  for (const score of [undefined, null, { score: Number.NaN, rating: "great" }, { score: 81, rating: "epic" }]) {
    const html = renderCard(t, createElement(SummitResortCard, { resort: resort("beaver-creek"), score }));
    t.mock.timers.reset();
    const [verdict, ...more] = verdicts(html);
    assert.deepEqual(more, []);
    assert.equal(verdict.system, "conditions");
    assert.equal(verdict.text, "Conditions FAIR");
    assert.ok(verdict.title.startsWith("Conditions rating: Fair. "), verdict.title);
    assert.deepEqual([...html.matchAll(FILL)].map((m) => m[1]), ["fair"]);
    // The tooltip names the Snow Score as the other system; nothing on screen does.
    assert.doesNotMatch(visibleText(html), /Snow Score|\d+ (GREAT|GOOD|FAIR|POOR)/);
  }
});

test("every tier renders as one captioned chip on a card, in both systems", (t) => {
  const score = { great: 81, good: 61, fair: 44, poor: 19 } as const;
  for (const rating of ["great", "good", "fair", "poor"] as const) {
    const scored = renderCard(t, createElement(SummitResortCard, { resort: resort("x", { cond_rating: rating }), score: light(score[rating]) }));
    t.mock.timers.reset();
    assert.deepEqual(verdicts(scored).map((v) => v.text), [`Snow Score ${score[rating]} ${rating.toUpperCase()}`]);
    const fallback = renderCard(t, createElement(SummitResortCard, { resort: resort("x", { cond_rating: rating }) }));
    t.mock.timers.reset();
    assert.deepEqual(verdicts(fallback).map((v) => v.text), [`Conditions ${rating.toUpperCase()}`]);
  }
});

test("a card's caption says so when the score counted a mountain that is not open", (t) => {
  // Shames Mountain on 2026-12-09. The filters stay literal, so this card is in "The Goods" with its caption.
  const preSeason = renderCard(t, createElement(SummitResortCard, { resort: resort("shames-mountain", { cond_rating: "good" }), score: light(87, { status: "PRE_SEASON" }) }));
  assert.equal(verdicts(preSeason)[0].text, "Snow Score · Pre-season 87 GREAT");
  t.mock.timers.reset();
  const closed = renderCard(t, createElement(SummitResortCard, { resort: resort("closed"), score: light(37, { status: "OFF_SEASON" }) }));
  assert.equal(verdicts(closed)[0].text, "Snow Score · Closed for the season 37 FAIR");
});

test("on a storm morning a card says Conditions today under its score, as plain text", (t) => {
  // Apex Mountain on 2026-12-09: 7 in. overnight, conditions Great, Snow Score 44 Fair.
  const apex = renderCard(t, createElement(SummitResortCard, { resort: resort("apex-mountain", { cond_rating: "great" }), score: light(44) }));
  assert.equal(verdicts(apex)[0].text, "Snow Score 44 FAIR Conditions today: Great");
  assert.match(apex, /<span class="[^"]*" data-testid="conditions-today">Conditions today: Great<\/span>/);
  // Still one chip: the line is not a second one.
  assert.deepEqual([...apex.matchAll(FILL)].map((m) => m[1]), ["fair"]);
  t.mock.timers.reset();
  // The common case the other way round gets no line.
  const snowbird = renderCard(t, createElement(SummitResortCard, { resort: resort("snowbird"), score: light(81) }));
  assert.doesNotMatch(snowbird, /conditions-today|Conditions today/);
});

test("an off-season card stays Off-season whatever its score says", (t) => {
  // La Parva in December: scored 37, in its local summer.
  const andes = resort("la-parva", { lat: -33.33, state: "Chile" });
  for (const score of [light(37), light(81), light(37, { status: "OFF_SEASON" }), undefined]) {
    const html = renderCard(t, createElement(SummitResortCard, { resort: andes, score }));
    t.mock.timers.reset();
    assert.deepEqual(verdicts(html), []);
    assert.equal(visibleText(verdictRow(html)), "Off-season");
    assert.doesNotMatch(visibleText(html), /Snow Score|Conditions|\d+ (GREAT|GOOD|FAIR|POOR)|FAIR/);
    assert.deepEqual([...html.matchAll(FILL)], []);
  }
});

test("a card with neither a score nor a conditions rating prints a dash and no caption", (t) => {
  const html = renderCard(t, createElement(SummitResortCard, { resort: resort("unrated", { cond_rating: null, snow_report: null }) }));
  assert.deepEqual(verdicts(html), []);
  assert.equal(visibleText(verdictRow(html)), "—");
  assert.doesNotMatch(visibleText(html), /Snow Score|Conditions/);
});

test("the marks beside the chip line up on it, whatever the caption's height", (t) => {
  const html = renderCard(t, createElement(SummitResortCard, {
    resort: resort("alta", { snow_report: { ...resort("alta").snow_report!, source: "open_meteo", trend_7d: "rising", outlook: "more_snow" } }),
    score: light(72, { status: "PRE_SEASON" }),
  }));
  const row = verdictRow(html);
  // The row and the cluster line up on their bottom edge, where the chip is;
  // the trend, percent and outlook marks and the Model mark sit in boxes of the chip's height.
  assert.match(row, /^<div class="flex min-w-0 flex-wrap items-end gap-x-2 gap-y-1"><div class="[^"]*" data-rating-system="score">/);
  assert.match(row, /<div class="flex h-7 items-center gap-2"><span [^>]*aria-label="7-day trend: Rising"/);
  assert.match(row, /<span class="flex h-7 shrink-0 items-center"><span title="[^"]*" class="font-mono[^"]*">Model/);
  // Nothing in the verdict is a link or a button: the whole card body already is one link.
  assert.doesNotMatch(row, /<a\b|<button\b/);
});

test("the card paints no chip of its own", () => {
  const source = readFileSync("components/browse/SummitResortCard.tsx", "utf8");
  assert.match(source, /<HeadlineBadge headline=\{headline\} align="start" conditionsRating=\{resort\.cond_rating\} \/>/);
  assert.doesNotMatch(source, /bg-great|bg-good|bg-fair|bg-poor|conditionsTitle|CONDITIONS_LABEL/);
  // The off-season branch comes first: it wins over any verdict.
  assert.match(source, /\{offSeason \? \([\s\S]*?Off-season[\s\S]*?\) : headline \? \(/);
});

// ── app/page.tsx ─────────────────────────────────────────────

test("the home page loads scores through loadHeadlineScores and hands BrowsePage the light index", () => {
  const page = readFileSync("app/page.tsx", "utf8");
  assert.match(page, /import \{ loadHeadlineScores \} from "@\/lib\/headline-scores";/);
  assert.match(page, /\bloadHeadlineScores\(\),/);
  assert.match(page, /featured: FeaturedScores \| null = headlineBasis\(headlineScores\) === "score"\s*\? \{ scores: headlineScores, /);
  assert.match(page, /featuredLeaders\(resorts, headlineScores, new Date\(\)\)/);
  // Raw score rows carry every component's basis text (about 241 KB): they never reach the page's props.
  assert.doesNotMatch(page, /getLatestScoresIndex|serializeScoreLight|ResortScoreRow|scoreIndex/);
});

test("BrowsePage, a client component, takes its score types from the client-safe core", () => {
  const source = readFileSync("components/browse/BrowsePage.tsx", "utf8");
  assert.match(source, /^"use client";/);
  assert.match(source, /scores: HeadlineScoreIndex;/);
  const modules = [...source.matchAll(/^import\s[^;]*?from\s+"([^"]+)";/gm)].map((m) => m[1]);
  for (const banned of ["@/lib/headline-scores", "@/lib/headline-score-rows", "@/lib/score", "@/lib/supabase", "@/lib/public-api/serialize"]) {
    assert.ok(!modules.includes(banned), `${banned} must not be imported by a client component`);
  }
});
