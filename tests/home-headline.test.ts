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
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FeaturedRow, type FeaturedScores } from "../components/browse/BrowsePage";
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
