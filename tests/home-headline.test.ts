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
import { BrowsePage, FeaturedRow, type FeaturedScores } from "../components/browse/BrowsePage";
import { SummitResortCard } from "../components/browse/SummitResortCard";
import type { HeadlineScoreInput } from "../lib/headline-rating";
import { scoreRating } from "../lib/score";
import type { ResortWithData } from "../lib/types";

// BrowsePage's favourites hook builds a Supabase browser client while
// rendering; any well-formed values do, nothing is fetched in a static render.
process.env.NEXT_PUBLIC_SUPABASE_URL ??= "https://db.test";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "anon-test";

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

// ── Filters, the Best sort, the result count and the notice ──

/** The browse section as the server sends it: the default "Popular" sort, no filter pressed. */
function renderBrowse(t: TestContext, resorts: ResortWithData[], featured?: FeaturedScores | null): string {
  t.mock.timers.enable({ apis: ["Date"], now: DECEMBER });
  const html = renderWithRouter(createElement(BrowsePage, { resorts, featured }));
  t.mock.timers.reset();
  return html;
}

/** The grid's cards in order: each resort and its verdict. */
function gridCards(html: string) {
  return html.split('data-testid="resort-card"').slice(1).map((card) => ({ slug: card.match(/data-resort-slug="([^"]+)"/)?.[1], verdict: verdicts(card)[0]?.text ?? null }));
}

/** The toggle buttons with a word on them, in order: filter chips and sort buttons, not the cards' hearts. */
function toggles(html: string) {
  return [...html.matchAll(/<button type="button"([^>]*)>([\s\S]*?)<\/button>/g)]
    .filter((m) => m[1].includes("aria-pressed="))
    .map((m) => ({ label: visibleText(m[2]), title: unescape(m[1].match(/ title="([^"]*)"/)?.[1] ?? "") }))
    .filter((toggle) => toggle.label !== "");
}

const filterBasis = (html: string) => html.match(/<span class="pc-eyebrow"[^>]*data-testid="rating-filter-basis">([^<]*)<\/span>/)?.[1];
const goodsDescription = (html: string) => html.match(/<p id="goods-filter-desc" hidden="">([^<]*)<\/p>/)?.[1];
const notices = (html: string) => [...html.matchAll(/<p class="([^"]*)" data-testid="snow-scores-unavailable">([^<]*)<\/p>/g)].map((m) => ({ className: m[1], text: unescape(m[2]) }));

test("on the score basis the filter row, its definitions and the Best sort name the Snow Score", (t) => {
  const html = renderBrowse(t, [resort("alta"), resort("snowbird")], featuredScores({ "id-alta": light(72) }));
  assert.equal(filterBasis(html), "Snow Score");
  assert.equal(goodsDescription(html), "Resorts whose Snow Score is Great or Good (55 or higher).");
  assert.deepEqual(toggles(html), [
    // The phone row, then the md+ row.
    { label: "The Goods", title: "Snow Score Great or Good only" },
    { label: "Fresh Snow", title: "" },
    { label: "Live Cams", title: "" },
    { label: "The Goods", title: "Snow Score Great or Good only" },
    { label: "Any Score", title: "" },
    { label: "Great", title: "Show resorts whose Snow Score is Great" },
    { label: "Good", title: "Show resorts whose Snow Score is Good" },
    { label: "Fair", title: "Show resorts whose Snow Score is Fair" },
    { label: "Poor", title: "Show resorts whose Snow Score is Poor" },
    // The sort labels are the ones it had; the tooltip says what "Best" and "Snow" read.
    { label: "Popular", title: "" },
    { label: "Best", title: "Highest Snow Score first" },
    { label: "Snow", title: "Deepest base first" },
    { label: "Name", title: "" },
  ]);
  assert.deepEqual(notices(html), []);
});

test("with no scores the filter row says what it said before the score led, and one line says why", (t) => {
  const resorts = [resort("alta"), resort("snowbird")];
  // No prop, the null app/page.tsx sends for an unreadable index, and an index with nothing in it.
  for (const featured of [undefined, null, featuredScores({})]) {
    const html = renderBrowse(t, resorts, featured);
    assert.equal(filterBasis(html), "Conditions");
    assert.equal(goodsDescription(html), "Resorts whose conditions rating is Great or Good.");
    assert.deepEqual(toggles(html).map((toggle) => [toggle.label, toggle.title]), [
      ["The Goods", "Conditions rating Great or Good only"],
      ["Fresh Snow", ""],
      ["Live Cams", ""],
      ["The Goods", "Conditions rating Great or Good only"],
      ["Any Condition", ""],
      ["Great", "Show resorts whose conditions rating is Great"],
      ["Good", "Show resorts whose conditions rating is Good"],
      ["Fair", "Show resorts whose conditions rating is Fair"],
      ["Poor", "Show resorts whose conditions rating is Poor"],
      ["Popular", ""],
      ["Best", "Best conditions rating first"],
      ["Snow", "Deepest base first"],
      ["Name", ""],
    ]);
    const [notice, ...more] = notices(html);
    assert.deepEqual(more, [], "one line");
    assert.equal(notice.text, "Snow Scores are unavailable right now; showing today's conditions rating.");
    // First in the body at every width: the strip's wrapper is order-last on phones and order-first from md,
    // where the notice's place in the source puts it ahead.
    assert.match(notice.className, /(^|\s)order-first(\s|$)/);
    assert.ok(html.indexOf('id="goods-filter-desc"') < html.indexOf("snow-scores-unavailable"), "after the filter bar");
    assert.ok(html.indexOf("snow-scores-unavailable") < html.indexOf("Latest reports · "), "before the results");
  }
});

test("the notice needs resorts to be about: an empty catalogue does not print it", (t) => {
  assert.deepEqual(notices(renderBrowse(t, [], null)), []);
});

test("the tail of Popular, the Best order, is the Snow Score and not the conditions rating", (t) => {
  // 2026-12-09: Apex and Manning Park led on conditions after overnight snow; Snowbird and Solitude had the snow on the ground.
  const snow = (new_snow_24h: number) => ({ snow_report: { ...resort("x").snow_report!, new_snow_24h } });
  const resorts = [
    resort("apex-mountain", { cond_rating: "great", ...snow(7) }),
    resort("blacktail", { cond_rating: "poor" }),
    resort("manning-park", { cond_rating: "great", ...snow(6) }),
    resort("snowbird", { cond_rating: "fair", ...snow(0) }),
    resort("solitude", { cond_rating: "poor", ...snow(0) }),
    resort("vail", { cond_rating: "poor" }),
  ];
  const scores = { "id-apex-mountain": light(44), "id-blacktail": light(6), "id-manning-park": light(51), "id-snowbird": light(81), "id-solitude": light(72), "id-vail": light(45) };
  assert.deepEqual(gridCards(renderBrowse(t, resorts, featuredScores(scores))), [
    { slug: "vail", verdict: "Snow Score 45 FAIR" }, // curated: Popular's own list still comes first
    { slug: "snowbird", verdict: "Snow Score 81 GREAT" },
    { slug: "solitude", verdict: "Snow Score 72 GOOD" },
    { slug: "manning-park", verdict: "Snow Score 51 FAIR Conditions today: Great" },
    { slug: "apex-mountain", verdict: "Snow Score 44 FAIR Conditions today: Great" },
    { slug: "blacktail", verdict: "Snow Score 6 POOR" },
  ]);
  // No scores: the order and the words the page had before the score led.
  assert.deepEqual(gridCards(renderBrowse(t, resorts, null)), [
    { slug: "vail", verdict: "Conditions POOR" },
    { slug: "apex-mountain", verdict: "Conditions GREAT" },
    { slug: "manning-park", verdict: "Conditions GREAT" },
    { slug: "snowbird", verdict: "Conditions FAIR" },
    { slug: "blacktail", verdict: "Conditions POOR" },
    { slug: "solitude", verdict: "Conditions POOR" },
  ]);
});

test("in a mixed catalogue an unscored resort sorts in its own tier, behind the scored ones, then by new snow and name", (t) => {
  const snow = (new_snow_24h: number | null) => ({ snow_report: { ...resort("x").snow_report!, new_snow_24h } });
  const resorts = [
    resort("no-verdict", { cond_rating: null, ...snow(9) }),
    resort("unscored-good-dry", { cond_rating: "good", ...snow(null) }),
    resort("unscored-good-b", { cond_rating: "good", ...snow(3) }),
    resort("unscored-good-a", { cond_rating: "good", ...snow(3) }),
    resort("tied-dry", { cond_rating: "great", ...snow(0) }),
    resort("tied-deep", { cond_rating: "poor", ...snow(5) }),
    resort("scored-fair", { cond_rating: "great" }),
  ];
  const html = renderBrowse(t, resorts, featuredScores({ "id-tied-dry": light(60), "id-tied-deep": light(60), "id-scored-fair": light(50) }));
  assert.deepEqual(gridCards(html).map((card) => card.slug), ["tied-deep", "tied-dry", "unscored-good-a", "unscored-good-b", "unscored-good-dry", "scored-fair", "no-verdict"]);
  // One scored resort is enough for the page's filters to be about the score; the unscored cards say Conditions themselves.
  assert.equal(filterBasis(html), "Snow Score");
  assert.equal(gridCards(html)[2].verdict, "Conditions GOOD");
});

test("the rating filters read the verdict, and nothing on the page reads the conditions rating in its place", () => {
  // A static render cannot press a chip: the wiring is read from the source here,
  // the rule is lib/headline-rating.test.ts, the clicks are tests/e2e/reliability-ux.spec.ts.
  const source = readFileSync("components/browse/BrowsePage.tsx", "utf8");
  assert.match(source, /if \(condFilter !== "all"\) list = list\.filter\(\(r\) => matchesHeadlineFilter\(headlines\.get\(r\.id\), condFilter\)\);/);
  assert.match(source, /const headlines = useMemo\(\(\) => new Map\(resorts\.map\(\(r\) => \[r\.id, headlineRating\(r, scores\?\.\[r\.id\]\)\]\)\), \[resorts, scores\]\);/);
  assert.match(source, /isFavorite, sort, headlines, depthNow\]\);/, "the list is recomputed when the verdicts change");
  assert.equal(source.match(/sort\(byBest\)/g)?.length, 1);
  assert.equal(source.match(/return byBest\(a, b\);/g)?.length, 1, "Popular's tail is the same comparator");
  // The only other read of the conditions rating is the strip badge's secondary fact.
  assert.deepEqual([...source.matchAll(/\S*cond_rating\S*/g)].map((m) => m[0]), ["conditionsRating={resort.cond_rating}"]);
  // The result count names the basis while "The Goods" is on.
  assert.match(source, /Latest reports · \{filtered\.length\} of \{resorts\.length\}\{condFilter === "goods" \? ` · \$\{goodsFilterActive\(basis\)\}` : ""\}/);
});

test("the phone filter sheet speaks for the same basis as the page", () => {
  // A native <dialog> in a portal: it renders in a browser only.
  const source = readFileSync("components/browse/BrowsePage.tsx", "utf8");
  const sheet = source.slice(source.indexOf("function FilterSheet("), source.indexOf("function AlertSignupBanner("));
  assert.ok(sheet.length > 1000, "FilterSheet moved: update this test");
  assert.match(source, /<FilterSheet\s+open=\{showFilterSheet\}[\s\S]*?\sbasis=\{basis\}[\s\S]*?\/>/);
  assert.match(sheet, />\{headlineCaption\(basis\)\}<\/div>/);
  assert.match(sheet, /<p id="goods-filter-hint"[^>]*>\{goodsFilterHint\(basis\)\}<\/p>/);
  assert.match(sheet, /title=\{goodsFilterTitle\(basis\)\}/);
  assert.match(sheet, /c === "all" \? anyRatingFilterLabel\(basis\) :/);
  assert.match(sheet, /c === "all" \? undefined : ratingFilterTitle\(c, basis\)/);
  assert.match(sheet, /title=\{sortTitle\(opt, basis\)\}/);
  // No filter copy on the page is tied to one system.
  assert.doesNotMatch(source, /Any Condition|Any Score|\bCONDITIONS_LABEL\b|\bSNOW_SCORE_LABEL\b/);
});

test("the analytics events keep their names and values: the chips changed meaning, not their strings", () => {
  const source = readFileSync("components/browse/BrowsePage.tsx", "utf8");
  assert.deepEqual([...source.matchAll(/\btrack(?:Filter|Search)\([^;]*\);/g)].map((m) => m[0]), [
    "trackSearch(search.trim(), filtered.length);",
    'trackFilter("state", stateFilter);',
    'trackFilter("condition", condFilter);',
    'trackFilter("fresh_snow", "true");',
    'trackFilter("live_cams", "true");',
  ]);
  assert.equal(source.match(/\(\["all", "great", "good", "fair", "poor"\] as ConditionFilter\[\]\)/g)?.length, 2, "the sheet and the md+ row");
  assert.match(source, /setCondFilter\(condFilter === "goods" \? "all" : "goods"\)/);
});

// ── app/page.tsx ─────────────────────────────────────────────

test("the home page loads scores through loadHeadlineScores and hands BrowsePage the light index", () => {
  const page = readFileSync("app/page.tsx", "utf8");
  assert.match(page, /import \{ loadHeadlineScores \} from "@\/lib\/headline-scores";/);
  assert.match(page, /\bloadHeadlineScores\(\),/);
  assert.match(page, /featured: FeaturedScores \| null = headlineBasis\(headlineScores\) === "score"\s*\? \{ scores: headlineScores, /);
  assert.match(page, /featuredLeaders\(resorts, headlineScores, now\)/);
  // Raw score rows carry every component's basis text (about 241 KB): they never reach the page's props.
  assert.doesNotMatch(page, /getLatestScoresIndex|serializeScoreLight|ResortScoreRow|scoreIndex/);
});

test("the sidebar map gets the scores the cards beside it show", () => {
  // MapView is client-only (dynamic, ssr: false), so the wiring is read from the source. Without the prop its pins,
  // clusters and popups show the conditions rating next to Snow Score cards (tests/map-headline.test.ts covers the map).
  const source = readFileSync("components/browse/BrowsePage.tsx", "utf8");
  assert.match(source, /score=\{scores\?\.\[resort\.id\]\}/);
  assert.match(source, /<MapView\b(?:(?!\/>)[\s\S])*\bheadlineScores=\{scores \?\? undefined\}/);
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
