// PeakCam has two snow-quality systems that use the same four words in the
// same chip colours: the conditions rating and the Snow Score. They disagreed
// for 87 of 318 resorts on 2026-12-09, so a bare "Fair" or "GREAT" chip reads
// as a contradiction. Every rating word must render with its system's name:
// inline ("Conditions: Fair"), under a caption, or under a column header or
// <dt> that says so (lib/rating-labels.ts).
//
// The render tests pin the shared components. The source scan at the bottom
// fails when a component paints a rating chip without naming its system.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FeaturedRow } from "../components/browse/BrowsePage";
import { ConditionBadge } from "../components/ui/Badge";
import { HubRatingPill } from "../components/hubs/HubRatingPill";
import { HubResortTable } from "../components/hubs/HubResortTable";
import { HubSummaryStrip } from "../components/hubs/HubSummaryStrip";
import { NearbyResorts } from "../components/resort/NearbyResorts";
import { ScoreCard } from "../components/resort/ScoreCard";
import { NO_DEPTH_BASIS } from "../lib/score";
import type { HubSummary } from "../lib/hubs";
import type { NearbyResortSummary } from "../lib/geo";
import type { ResortScoreHistoryPublic } from "../lib/public-api/schema";
import type { ConditionRating, ResortWithData } from "../lib/types";

/** Markup with the tags and attributes removed: what a reader sees. */
function visibleText(html: string): string {
  return html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

// ── ConditionBadge ───────────────────────────────────────────────────────────

test("ConditionBadge names its system in front of the word and in the tooltip", () => {
  const html = renderToStaticMarkup(createElement(ConditionBadge, { rating: "fair", label: "Fair" }));
  assert.equal(visibleText(html), "Conditions: Fair");
  assert.match(html, /title="Conditions rating: Fair\. /);
  assert.match(html, /data-testid="condition-badge"/);
  assert.match(html, /data-rating="fair"/);
  // One line, always: the chip may move to the next row but never breaks in two.
  assert.match(html, /whitespace-nowrap/);
  // The dot is decoration.
  assert.match(html, /<span aria-hidden="true" class="[^"]*rounded-full/);
});

test("ConditionBadge bare prints the word alone for a labelled column and keeps the tooltip", () => {
  const html = renderToStaticMarkup(createElement(ConditionBadge, { rating: "fair", label: "Fair", bare: true }));
  assert.equal(visibleText(html), "Fair");
  assert.match(html, /title="Conditions rating: Fair\. /);
});

test("every tier is labelled at both sizes", () => {
  for (const rating of ["great", "good", "fair", "poor"] as ConditionRating[]) {
    for (const size of ["sm", "md"] as const) {
      const label = rating.charAt(0).toUpperCase() + rating.slice(1);
      const html = renderToStaticMarkup(createElement(ConditionBadge, { rating, label, size }));
      assert.equal(visibleText(html), `Conditions: ${label}`);
    }
  }
});

// ── Hubs: bare pill under a header that names the system ─────────────────────

test("HubRatingPill is bare, swaps to Off-season, and says which rating is missing", () => {
  const rated = renderToStaticMarkup(createElement(HubRatingPill, { rating: "fair", offSeason: false }));
  assert.equal(visibleText(rated), "Fair");
  assert.match(rated, /title="Conditions rating: Fair\. /);

  const off = renderToStaticMarkup(createElement(HubRatingPill, { rating: "poor", offSeason: true }));
  assert.equal(visibleText(off), "Off-season");
  assert.doesNotMatch(off, /condition-badge/);

  for (const missing of [null, "epic" as unknown as ConditionRating]) {
    const none = renderToStaticMarkup(createElement(HubRatingPill, { rating: missing, offSeason: false }));
    assert.match(none, /aria-label="No conditions rating yet"/);
    assert.equal(visibleText(none), "—");
  }
});

function hubResort(over: Record<string, unknown> = {}): ResortWithData {
  return {
    id: "r1",
    slug: "alta",
    name: "Alta",
    state: "UT",
    region: "Little Cottonwood Canyon",
    lat: 40.59,
    cond_rating: "fair",
    cams: [],
    snow_report: { base_depth: 34, new_snow_24h: 0, updated_at: "2026-12-09T12:00:00Z" },
    ...over,
  } as unknown as ResortWithData;
}

test("the hub table's rating column is headed Conditions", () => {
  const html = renderToStaticMarkup(
    createElement(HubResortTable, {
      resorts: [hubResort()],
      placeColumn: "region",
      linkedRegionSlugs: new Set<string>(),
      now: new Date(2026, 11, 9, 12),
    }),
  );
  const headers = [...html.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/g)].map((m) => visibleText(m[1]));
  assert.deepEqual(headers, ["Resort", "Region", "Base", "24h", "Lifts", "Cams", "Conditions"]);
  // On small screens the second line repeats the heading above the bare chip.
  const lastCell = [...html.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].at(-1)![1];
  assert.match(lastCell, /<span aria-hidden="true" class="[^"]*sm:hidden">Conditions<\/span>/);
  assert.equal(visibleText(lastCell), "Conditions Fair");
});

test("the hub summary's best-rating stat is labelled Best conditions", () => {
  const summary: HubSummary = { count: 3, deepestBase: null, mostNewSnow24h: null, bestRating: "good", newestReportAt: null };
  const html = renderToStaticMarkup(createElement(HubSummaryStrip, { summary, syncLabel: "Last data sync", offSeason: false }));
  assert.match(html, /<dt class="pc-eyebrow">Best conditions<\/dt><dd class="mt-2"><span data-testid="condition-badge"/);
  assert.doesNotMatch(html, /Best rating/);
});

// ── Nearby resorts: inline form ──────────────────────────────────────────────

const neighbour = (over: Partial<NearbyResortSummary> = {}): NearbyResortSummary => ({
  slug: "snowbird",
  name: "Snowbird",
  miles: 1.2,
  baseDepth: 34,
  newSnow24h: 0,
  camCount: 4,
  rating: "fair",
  ...over,
});

test("a nearby card's chip reads Conditions: Fair, and Off-season carries no rating", () => {
  const props = { resortName: "Alta", resortSlug: "alta", resorts: [neighbour()], stateHub: null, regionHub: null };
  const inSeason = renderToStaticMarkup(createElement(NearbyResorts, { ...props, offSeason: false }));
  assert.match(visibleText(inSeason), /Conditions: Fair Live cams/);

  const offSeason = renderToStaticMarkup(createElement(NearbyResorts, { ...props, offSeason: true }));
  assert.match(visibleText(offSeason), /Off-season Live cams/);
  assert.doesNotMatch(visibleText(offSeason), /Fair|Conditions/);

  const unrated = renderToStaticMarkup(createElement(NearbyResorts, { ...props, resorts: [neighbour({ rating: null })], offSeason: false }));
  assert.doesNotMatch(unrated, /condition-badge/);
});

test("a nearby card's footer wraps instead of crushing the link", () => {
  // "Conditions: Great" (one line, never broken) + "Model" + "Snow report →" is
  // wider than the 253px a card has at a 320px viewport: the row has to wrap,
  // and the link moves down whole.
  const html = renderToStaticMarkup(
    createElement(NearbyResorts, {
      resortName: "Alta",
      resortSlug: "alta",
      resorts: [neighbour({ rating: "great", camCount: 0, modelEstimate: true })],
      stateHub: null,
      regionHub: null,
      offSeason: false,
    }),
  );
  const footer = html.match(/<div class="([^"]*)"><span data-testid="condition-badge"/);
  assert.ok(footer, "the chip's row moved: update this test");
  assert.ok(footer[1].split(/\s+/).includes("flex-wrap"), `footer row does not wrap: ${footer[1]}`);
  const cta = html.match(/<span class="([^"]*)">Snow report →<\/span>/);
  assert.ok(cta, "the card link moved: update this test");
  assert.ok(cta[1].split(/\s+/).includes("whitespace-nowrap"), `the link can break in two: ${cta[1]}`);
  assert.match(visibleText(html), /Conditions: Great Model \(weather-model estimate\) Snow report →/);
});

// ── "Best right now" strip: each card's caption names the system its word came from ──

function featuredResort(slug: string, over: Record<string, unknown> = {}): ResortWithData {
  const cam = { is_active: true, kind: "resort" };
  return {
    id: `id-${slug}`,
    slug,
    name: slug.charAt(0).toUpperCase() + slug.slice(1),
    state: "UT",
    region: "Wasatch",
    lat: 40.59,
    cond_rating: "fair",
    cams: [cam, cam],
    snow_report: { base_depth: 60, new_snow_24h: 6, trails_open: null, trails_total: null, source: "snotel" },
    ...over,
  } as unknown as ResortWithData;
}

const FEATURED_SENTENCE = { segments: [{ text: "Alta leads on the Snow Score today." }] };
const scoreLight = (score: number, rating: ConditionRating) => ({ date: "2026-12-09", score, rating });

/** The strip's cards in order: which system each says it shows, the caption, the chip and its tooltip. */
function featuredCards(html: string) {
  const card = /<div class="[^"]*" data-rating-system="(score|conditions)"><span class="pc-eyebrow[^"]*"[^>]*>([^<]*)<\/span><span class="[^"]*" title="([^"]*)">([\s\S]*?)<\/span><\/div>/g;
  return [...html.matchAll(card)].map((m) => ({ system: m[1], caption: m[2], title: m[3], chip: visibleText(m[4]) }));
}

/** The strip picks in-season resorts off the clock, so the render tests pin it to a December day. */
function renderFeatured(t: TestContext, props: Parameters<typeof FeaturedRow>[0]): string {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 9, 18) });
  return renderToStaticMarkup(createElement(FeaturedRow, props));
}

test("a scored strip captions every chip Snow Score and prints the score's word, not the conditions rating", (t) => {
  const resorts = [featuredResort("alta"), featuredResort("snowbird")];
  const scores = { scores: { "id-alta": scoreLight(78, "great"), "id-snowbird": scoreLight(61, "good") }, sentence: FEATURED_SENTENCE };
  const html = renderFeatured(t, { resorts, scores });
  assert.deepEqual(
    featuredCards(html).map(({ system, caption, chip }) => ({ system, caption, chip })),
    [
      { system: "score", caption: "Snow Score", chip: "78 GREAT" },
      { system: "score", caption: "Snow Score", chip: "61 GOOD" },
    ],
  );
  assert.match(featuredCards(html)[0].title, /^PeakCam Snow Score 78 of 100 \(great\), as of 2026-12-09\. /);
  // Both resorts' conditions rating is Fair; the strip is not showing it.
  assert.doesNotMatch(visibleText(html), /FAIR|Ranked by conditions rating/);
  assert.match(html, /data-testid="featured-score-sentence"/);
});

test("without scores the strip captions every chip Conditions", (t) => {
  const resorts = [featuredResort("alta", { cond_rating: "great" }), featuredResort("snowbird", { cond_rating: "good" })];
  for (const scores of [undefined, null, { scores: {}, sentence: FEATURED_SENTENCE }]) {
    const html = renderFeatured(t, { resorts, scores });
    t.mock.timers.reset();
    const cards = featuredCards(html);
    assert.deepEqual(
      cards.map(({ system, caption, chip }) => ({ system, caption, chip })),
      [
        { system: "conditions", caption: "Conditions", chip: "GREAT" },
        { system: "conditions", caption: "Conditions", chip: "GOOD" },
      ],
    );
    assert.match(cards[0].title, /^Conditions rating: Great\. /);
    assert.match(visibleText(html), /Ranked by conditions rating and recent snowfall\./);
    // The tooltip mentions the Snow Score (as the other system); nothing on screen does.
    assert.doesNotMatch(visibleText(html), /Snow Score/);
    assert.doesNotMatch(html, /featured-score-sentence/);
  }
});

test("an unscored card inside a scored strip falls back to the Conditions caption", (t) => {
  const resorts = [featuredResort("alta"), featuredResort("brighton", { cond_rating: "good" })];
  const scores = { scores: { "id-alta": scoreLight(78, "great") }, sentence: FEATURED_SENTENCE };
  const cards = featuredCards(renderFeatured(t, { resorts, scores }));
  assert.deepEqual(
    cards.map(({ system, caption, chip }) => ({ system, caption, chip })),
    [
      { system: "score", caption: "Snow Score", chip: "78 GREAT" },
      { system: "conditions", caption: "Conditions", chip: "GOOD" },
    ],
  );
  assert.match(cards[1].title, /^Conditions rating: Good\. /);
});

// ── Snow Score card ──────────────────────────────────────────────────────────

function scoreDoc(rating: ConditionRating, score: number): ResortScoreHistoryPublic {
  const component = { points: 10, max: 20, basis: "basis", source: "snotel" };
  return {
    slug: "snowbird",
    name: "Snowbird",
    canonicalUrl: "https://www.peakcam.io/resorts/snowbird",
    apiUrl: "https://www.peakcam.io/api/v1/resorts/snowbird/score-components",
    pageUrl: "https://www.peakcam.io/resorts/snowbird#snow-score",
    available: true,
    today: {
      date: "2026-12-08",
      score,
      rating,
      tagline: `On 2026-12-08, Snowbird's PeakCam Snow Score is ${score} of 100 (${rating}).`,
      components: { depthVsNormal: component, recentSnow7d: component, forecast7d: component, snowQuality: component, operatingStatus: component },
      scoredBy: "algorithmic",
      version: "score-v2",
    },
    history: [],
    days: 30,
    weights: { depthVsNormal: 30, recentSnow7d: 25, forecast7d: 20, snowQuality: 15, operatingStatus: 10 },
    ladder: { great: 75, good: 55, fair: 35 },
    sentence: "",
    scoredBy: "algorithmic",
    version: "score-v2",
    methodologyUrl: "https://www.peakcam.io/methodology#score",
  } as unknown as ResortScoreHistoryPublic;
}

test("the Snow Score chip sits beside its name and its tooltip names the score", () => {
  const html = renderToStaticMarkup(createElement(ScoreCard, { doc: scoreDoc("great", 78), resortName: "Snowbird" }));
  assert.match(html, /<span class="pc-eyebrow"[^>]*>PeakCam Snow Score<\/span><span [^>]*data-testid="score-rating"[^>]*>great<\/span>/);
  assert.match(html, /data-testid="score-rating" title="PeakCam Snow Score 78 of 100 \(great\), as of 2026-12-08\. /);
});

test("a score held by the thin-base limit explains itself under its components; a plain sum adds no line", () => {
  const doc = scoreDoc("fair", 54);
  doc.today!.cap = { max: 54, uncapped: 61, reason: "the base is under 12 in." };
  const held = renderToStaticMarkup(createElement(ScoreCard, { doc, resortName: "Snowbird" }));
  const line = held.match(/<p[^>]*data-testid="score-cap"[^>]*>([\s\S]*?)<\/p>/);
  assert.ok(line, "no line on the card");
  assert.equal(visibleText(line[1]), "These add to 61. The score stops at 54 because the base is under 12 in.");
  assert.ok(held.indexOf('data-testid="score-components"') < held.indexOf('data-testid="score-cap"'), "the sum follows the parts it adds");
  for (const cap of [null, undefined]) {
    const plain = scoreDoc("great", 78);
    plain.today!.cap = cap as null;
    assert.doesNotMatch(renderToStaticMarkup(createElement(ScoreCard, { doc: plain, resortName: "Snowbird" })), /score-cap/);
  }
});

/** The card's line about the conditions rating as a reader sees it, or null when the card prints none. */
function scoreCardNote(doc: ResortScoreHistoryPublic, conditionsRating?: ConditionRating | null): { text: string; html: string } | null {
  const card = renderToStaticMarkup(createElement(ScoreCard, { doc, resortName: "Snowbird", conditionsRating }));
  const note = card.match(/<p[^>]*data-testid="score-vs-conditions"[^>]*>([\s\S]*?)<\/p>/);
  return note ? { text: visibleText(note[1]).replace(/&#x27;/g, "'"), html: note[1] } : null;
}

test("the card always says what today's snow report rates on its own, and explains the difference when there is one", () => {
  // The score is the page's verdict, so this line is where the conditions rating stays on the overview.
  const differs = scoreCardNote(scoreDoc("great", 78), "fair");
  assert.ok(differs, "no line on the card");
  assert.ok(differs.text.startsWith("Today's snow report on its own rates Fair. That is the conditions rating (new snow, base depth, percent of normal); "), differs.text);
  assert.match(differs.text, /the Snow Score also counts the last 7 days of snow, the 7-day forecast and whether the lifts are turning, so the two can differ\. How the two differ \.$/);
  assert.match(differs.html, /<a[^>]*href="\/methodology#headline"[^>]*>How the two differ<\/a>/);

  // The other direction: a storm morning under a thin week (Apex on 2026-12-09, Great against 44).
  const below = scoreCardNote(scoreDoc("fair", 44), "great");
  assert.ok(below?.text.startsWith("Today's snow report on its own rates Great. That is the conditions rating "), below?.text);

  // A storm on a thin base: the limit is the reason, and the link goes to the paragraph about it.
  const stormDoc = scoreDoc("fair", 54);
  stormDoc.today!.cap = { max: 54, uncapped: 88, reason: "the base is under 12 in." };
  const storm = scoreCardNote(stormDoc, "great");
  assert.match(storm?.text ?? "", /the Snow Score stops at 54 because the base is under 12 in\. How the two differ \.$/);
  assert.match(storm!.html, /href="\/methodology#score"/);
  assert.match(scoreCardNote(stormDoc, "poor")!.html, /href="\/methodology#headline"/);

  // The same word in both systems: the short line, and nothing to explain.
  for (const rating of ["great", "good", "fair", "poor"] as ConditionRating[]) {
    const same = scoreCardNote(scoreDoc(rating, 50), rating);
    assert.equal(same?.text, `Today's snow report on its own also rates ${rating.charAt(0).toUpperCase() + rating.slice(1)}.`);
    assert.doesNotMatch(same!.html, /<a\b/);
  }
});

test("off-season, or with no conditions rating, the card prints no line about it", () => {
  assert.equal(scoreCardNote(scoreDoc("great", 78), null), null);
  assert.equal(scoreCardNote(scoreDoc("great", 78)), null);
});

function scoreComponentRows(doc: ResortScoreHistoryPublic): string[] {
  const html = renderToStaticMarkup(createElement(ScoreCard, { doc, resortName: "Snowbird" }));
  const list = html.match(/<ul[^>]*data-testid="score-components"[^>]*>([\s\S]*?)<\/ul>/);
  assert.ok(list, "no component list on the card");
  return [...list[1].matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/g)].map((m) => visibleText(m[1]));
}

test("the Snow Score card omits the dangling none source only on the missing depth note", () => {
  const doc = scoreDoc("fair", 40);
  doc.today!.components.depthVsNormal = { points: 0, max: 30, basis: NO_DEPTH_BASIS, source: "none" };
  doc.today!.components.recentSnow7d = { points: 0, max: 25, basis: "no snow report", source: "none" };
  const rows = scoreComponentRows(doc);
  assert.equal(rows[0], `Depth vs normal 0 / 30 ${NO_DEPTH_BASIS}`);
  assert.equal(rows[1], "New snow, 7 days 0 / 25 no snow report · none");

  const unknown = scoreDoc("fair", 40);
  unknown.today!.components.depthVsNormal = { points: 0, max: 30, basis: "not recorded", source: "none" };
  assert.equal(scoreComponentRows(unknown)[0], "Depth vs normal 0 / 30 not recorded · none");

  const stationZero = scoreDoc("fair", 40);
  const zeroBasis = "base 0 in. (SNOTEL); no station normal to compare with, so 60 in. earns 27 of 30";
  stationZero.today!.components.depthVsNormal = { points: 0, max: 30, basis: zeroBasis, source: "snotel" };
  assert.equal(scoreComponentRows(stationZero)[0], `Depth vs normal 0 / 30 ${zeroBasis} · SNOTEL`);

  const nonzero = scoreDoc("fair", 40);
  nonzero.today!.components.depthVsNormal = { points: 5, max: 30, basis: NO_DEPTH_BASIS, source: "none" };
  assert.equal(scoreComponentRows(nonzero)[0], `Depth vs normal 5 / 30 ${NO_DEPTH_BASIS} · none`);
});

// ── Source scan: no rating chip without its system's name ────────────────────

function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "node_modules" || name.startsWith(".") ? [] : tsxFiles(path);
    return path.endsWith(".tsx") ? [path.split(sep).join("/")] : [];
  });
}

/**
 * The exports of lib/rating-labels.ts that put a system's name on screen
 * (tooltips alone do not count). The headline caption is "Snow Score" or
 * "Conditions" by the verdict's kind; "Conditions today" is the conditions
 * rating's name beside a Snow Score.
 */
const VISIBLE_LABELS = /\b(CONDITIONS_LABEL|CONDITIONS_RATING_LABEL|CONDITIONS_TODAY_LABEL|SNOW_SCORE_LABEL|conditionsText|conditionsTodayText|headlineCaption|headlineCaptionWithStatus)\b/;

/** All four tier fills as whole classes: the palette of a rating chip. A status or freshness chip uses three at most. */
function paintsRatingChip(source: string): boolean {
  return ["bg-great", "bg-good", "bg-fair", "bg-poor"].every((cls) => new RegExp(`${cls}(?![\\w/-])`).test(source));
}

/** The source without its comments: one may spell `{resort.cond_rating}`, or name a label, and put neither on screen. A line comment starts its line or follows a space, so the `//` of a URL stays. */
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
}

/** A JSX value that is one quoted string (`{"{snow.rating}"}`): fixed text, whatever it spells. */
const QUOTED_VALUE = /\{\s*(?:"[^"\n]*"|'[^'\n]*')\s*\}/g;

/** A `{…}` value with braces nested three deep at most; a template literal with a call in a hole is two. */
const BRACES = String.raw`\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}`;
/** One JSX attribute: a name, a name with a quoted or braced value, or a `{...spread}`. */
const ATTRIBUTE = new RegExp(String.raw`\s+(?:[\w:.-]+(?:=(?:"[^"]*"|'[^']*'|${BRACES}))?|${BRACES})`, "g");
/** An opening tag as far as its attributes parse. */
const OPENING_TAG = new RegExp(String.raw`<[A-Za-z][\w.]*(?:${ATTRIBUTE.source})*`, "g");

/**
 * The source without the attribute text a reader never sees: an `aria-label`,
 * and a `title` on an HTML element (a tooltip). On a component `title` can be
 * a heading (`<HubIndexSection title=…>`), so there it stays and is scanned.
 */
function withoutTooltips(source: string): string {
  return source.replace(OPENING_TAG, (tag) =>
    tag.replace(ATTRIBUTE, (attribute) => (/^\s+aria-label=\{/.test(attribute) || (/^<[a-z]/.test(tag) && /^\s+title=\{/.test(attribute)) ? "" : attribute)),
  );
}

/**
 * `{today.rating}`, `{doc.today?.rating}`: a member read alone in braces, not
 * after `=` or `$`, where the name before `.rating` holds a conditions or
 * score object in this codebase: a resort row (`resort`, `nearbyResort`, the
 * loop variable `r`), the API's `snow` block, a `conditions` object, a score
 * (`score`, `resortScore`) or the score of the day (`today`). `.rating` on any
 * other name (`review.rating`, `product.rating`) is another thing's field.
 */
const RATING_OBJECT_PRINT = /(?<![=$])\{\s*(?:[\w.?!]*[.?!])?(?:r|\w*(?:resort|snow|conditions|score|today))[?!]?\.rating\s*\}/i;

/**
 * A rating turned into display text: `resort.cond_rating.toUpperCase()`,
 * `score.rating.charAt(0)…`, `ratingWord(…)`, or a JSX child that prints the
 * value as it is (`{today.rating}`, upper-cased by CSS). Passing the value on
 * is not a print: an attribute (`rating={r.cond_rating}`), a template hole
 * (`${r.rating}`), a destructured `{ rating }`. Neither is `ratingWord(…)` in
 * tooltip text, nor fixed text that only spells a field name.
 */
function printsRatingWord(source: string): boolean {
  const code = source.replace(QUOTED_VALUE, "");
  return (
    /(cond_rating|\.rating)\b[^\n]{0,40}\.(toUpperCase\(|charAt\(0\))/.test(code) ||
    /\bratingWord\(/.test(withoutTooltips(code)) ||
    // {x.cond_rating}, {x?.cond_rating}: a member read alone in braces, not after `=` or `$`.
    /(?<![=$])\{\s*[\w.?!]*\.cond_rating\s*\}/.test(code) ||
    RATING_OBJECT_PRINT.test(code) ||
    // {rating}: the bare name only where it touches a tag, so `({ rating })` stays a parameter.
    />\s*\{\s*(cond_rating|rating)\s*\}|\{\s*(cond_rating|rating)\s*\}\s*</.test(code)
  );
}

const BADGE = /<ConditionBadge\b[\s\S]*?\/>/g;
const isBareBadge = (badge: string) => /\sbare\b/.test(badge);

/** The source without its `<ConditionBadge … />` elements: the badge names its own system (or is checked as a bare pill below), so a rating word in its props is not a bare print. */
function withoutBadges(source: string): string {
  return source.replace(BADGE, "");
}

/** The rest of the block a declaration sits in (the whole file at the top level): everywhere its name can be read. */
function blockAround(source: string, start: number, end: number): string {
  let open = start;
  for (let depth = 0; open > 0; ) {
    const ch = source[--open];
    if (ch === "}") depth++;
    else if (ch === "{" && depth-- === 0) break;
  }
  let close = end;
  for (let depth = 0; close < source.length; close++) {
    if (source[close] === "{") depth++;
    else if (source[close] === "}" && depth-- === 0) break;
  }
  return source.slice(open, start) + source.slice(end, close);
}

/**
 * The source without a one-line `const label = …;` whose name is read only
 * inside `<ConditionBadge>` elements that are not `bare`: the badge prints
 * "Conditions:" in front of it, exactly as when the expression is written in
 * the `label` prop. Read anywhere else in its block, or handed to a bare
 * badge, the declaration stays and is scanned like any other line.
 */
function withoutBadgeLabels(source: string): string {
  return source.replace(/\b(?:const|let)\s+([A-Za-z_]\w*)\s*(?::[^=;{}<>\n]*)?=[^;{}<>\n]*;/g, (declaration, name: string, at: number) => {
    // The name as a value: not a property (`x.label`), an attribute name (`label=…`, `aria-label`) or a tag (`<label>`).
    const read = new RegExp(String.raw`(?<![\w$.<\/-])${name}(?![\w$-]|=[{"'])`);
    const scope = blockAround(source, at, at + declaration.length);
    const labelled = (scope.match(BADGE) ?? []).filter((badge) => !isBareBadge(badge));
    const elsewhere = scope.replace(BADGE, (badge) => (isBareBadge(badge) ? badge : ""));
    return labelled.some((badge) => read.test(badge)) && !read.test(elsewhere) ? "" : declaration;
  });
}

/** A pill that prints the word alone and so needs a header beside it. */
function rendersBarePill(source: string): boolean {
  return /<ConditionBadge\b[^>]*\sbare\b/.test(source) || /<HubRatingPill\b/.test(source);
}

/** The caption helpers that name a verdict's system beside a `<HeadlineChip>`. */
const HEADLINE_CAPTION = /\bheadlineCaption(?:WithStatus)?\(/;

/**
 * Where a `<HeadlineChip>` sits under a header instead of a caption (a table
 * column), and the header in that file that names the rating. A file that
 * calls headlineCaption() needs no row.
 */
const HEADLINE_CHIP_HEADERS: Record<string, RegExp | RegExp[]> = {
  // The last column; the cell renders the chip only for a Snow Score (the fallback there is conditionsText()).
  "components/snow-report/SnowReportPage.tsx": /<SortHeader\b(?=[^>]*\slabel=\{SNOW_SCORE_LABEL\})(?=[^>]*\sfield="score")[^>]*\/>/,
  "components/hubs/HubSummaryStrip.tsx": /<dt\b[^>]*>Top Snow Score<\/dt>/,
};

/**
 * Why a file's `<HeadlineChip>` would show "72 GOOD" or "FAIR" with no system
 * name, or null when it is named. The chip prints the verdict alone;
 * `<HeadlineBadge>` captions it and is not checked. A label elsewhere in the
 * file does not count: it has to be the verdict's own caption, or a header
 * listed for the file.
 */
export function uncaptionedHeadlineChip(source: string, headers?: RegExp | RegExp[]): string | null {
  const code = withoutComments(source);
  if (!/<HeadlineChip\b/.test(code) || HEADLINE_CAPTION.test(code)) return null;
  if (!headers) return "renders <HeadlineChip> with no caption: use <HeadlineBadge>, print headlineCaption() beside it, or list the file in HEADLINE_CHIP_HEADERS with the header that names the rating";
  return [headers].flat().every((header) => header.test(code)) ? null : "the header that labels its <HeadlineChip> is gone";
}

test("uncaptionedHeadlineChip tells a captioned verdict chip from a bare one", () => {
  const bare = `<td><HeadlineChip headline={headline} /></td>`;
  assert.match(uncaptionedHeadlineChip(bare) ?? "", /^renders <HeadlineChip> with no caption/);
  // The badge captions itself; a file with no verdict chip has nothing to check.
  assert.equal(uncaptionedHeadlineChip(`<HeadlineBadge headline={headline} conditionsRating={resort.cond_rating} />`), null);
  assert.equal(uncaptionedHeadlineChip(`<ConditionBadge rating={r.cond_rating} label="Fair" />`), null);
  // Its own caption beside it, by either helper.
  assert.equal(uncaptionedHeadlineChip(`<span>{headlineCaption(headline.kind)}</span><HeadlineChip headline={headline} />`), null);
  assert.equal(uncaptionedHeadlineChip(`<span>{headlineCaptionWithStatus(headline)}</span>\n<HeadlineChip\n  headline={headline}\n/>`), null);
  // Another label in the file is not the verdict's caption: a "Conditions" header over a Snow Score chip would be wrong.
  assert.match(uncaptionedHeadlineChip(`<th>{CONDITIONS_LABEL}</th>${bare}`) ?? "", /no caption/);
  assert.match(uncaptionedHeadlineChip(`<span>{SNOW_SCORE_LABEL}</span>${bare}`) ?? "", /no caption/);
  // A helper named only in a comment, or imported and never called, is not on screen.
  assert.match(uncaptionedHeadlineChip(`// headlineCaption(kind) goes above\n${bare}`) ?? "", /no caption/);
  assert.match(uncaptionedHeadlineChip(`import { headlineCaption } from "@/lib/rating-labels";\n${bare}`) ?? "", /no caption/);
  // A table column: allowed with the header that names the rating, for as long as the header is there.
  const header = /<th\b[^>]*>\s*\{SNOW_SCORE_LABEL\}\s*<\/th>/;
  assert.equal(uncaptionedHeadlineChip(`<th scope="col">{SNOW_SCORE_LABEL}</th>${bare}`, header), null);
  assert.equal(uncaptionedHeadlineChip(`<th scope="col">Rating</th>${bare}`, header), "the header that labels its <HeadlineChip> is gone");
  assert.equal(uncaptionedHeadlineChip(`<th>{SNOW_SCORE_LABEL}</th>${bare}`, [header, /<caption>/]), "the header that labels its <HeadlineChip> is gone");
  // The shared badge is where the chip and its caption meet.
  assert.equal(uncaptionedHeadlineChip(readFileSync("components/ui/Badge.tsx", "utf8")), null);
});

/**
 * Why a component source would show a rating word without its system's name,
 * or null when it is labelled. `<ConditionBadge>` labels itself unless `bare`.
 * Comments are not scanned.
 */
export function unlabelledRating(source: string): string | null {
  const code = withoutComments(source);
  if (VISIBLE_LABELS.test(code)) return null;
  if (paintsRatingChip(code)) return "paints a four-tier rating chip";
  if (printsRatingWord(withoutBadges(withoutBadgeLabels(code)))) return "prints a rating word";
  return null;
}

test("unlabelledRating tells a named chip from a bare one", () => {
  const palette = `const chip = { great: "bg-great", good: "bg-good", fair: "bg-fair", poor: "bg-poor" };`;
  assert.equal(unlabelledRating(`${palette}\n<span className={chip[r.cond_rating]}>{label}</span>`), "paints a four-tier rating chip");
  assert.equal(unlabelledRating(`${palette}\n<span>{CONDITIONS_LABEL}</span><span className={chip[r.cond_rating]}>{label}</span>`), null);
  assert.equal(unlabelledRating(`<td>{resort.cond_rating.toUpperCase()}</td>`), "prints a rating word");
  assert.equal(unlabelledRating(`<td>{score.rating.charAt(0).toUpperCase() + score.rating.slice(1)}</td>`), "prints a rating word");
  assert.equal(unlabelledRating(`<td>{conditionsText(resort.cond_rating)}</td>`), null);
  assert.equal(unlabelledRating(`<ConditionBadge rating={r.cond_rating} label={r.cond_rating.charAt(0).toUpperCase() + r.cond_rating.slice(1)} />`), null);
  // The value printed as it is and upper-cased by CSS, or run through ratingWord().
  assert.equal(unlabelledRating(`<span className="uppercase text-great">{today.rating}</span>`), "prints a rating word");
  assert.equal(unlabelledRating(`<td>\n  {resort.cond_rating}\n</td>`), "prints a rating word");
  assert.equal(unlabelledRating(`<b>{rating}</b>`), "prints a rating word");
  assert.equal(unlabelledRating(`import { ratingWord } from "@/lib/rating-labels";\n<span>{ratingWord(resort.cond_rating)}</span>`), "prints a rating word");
  assert.equal(unlabelledRating(`<span>{SNOW_SCORE_LABEL}</span><span className="uppercase">{today.rating}</span>`), null);
  // A labelled badge elsewhere in the file does not excuse a bare print beside it.
  assert.equal(unlabelledRating(`<ConditionBadge rating={a} label="Fair" />\n<td>{b.cond_rating.toUpperCase()}</td>`), "prints a rating word");
  // Passing the value on is not printing it: a prop, a template hole, a destructured parameter, a lookup key.
  assert.equal(unlabelledRating(`<HubRatingPill rating={resort.cond_rating} offSeason={false} />`), null);
  assert.equal(unlabelledRating(`<ConditionBadge\n  rating={resort.rating}\n  label={capitalize(resort.rating)}\n/>`), null);
  assert.equal(unlabelledRating("<span title={`Rated ${score.rating}`} data-rating={score.rating} />"), null);
  assert.equal(unlabelledRating(`function Pill({ rating }: { rating: ConditionRating | null }) {\n  const { cond_rating } = resort;\n  return <i className={tone[rating]} />;\n}`), null);
  assert.equal(unlabelledRating(`track("vote", { rating });\nconst next = items.map((r) => ({ rating }));`), null);
  // Operating status, freshness and vote chips borrow some of the fills; they are not rating chips.
  assert.equal(unlabelledRating(`const STYLES = { OPEN: "bg-great", CLOSED_TODAY: "bg-poor", PRE_SEASON: "bg-fair" };`), null);
  assert.equal(unlabelledRating(`const tier = { live: "bg-great/15", ok: "bg-good/15", estimated: "bg-fair/25", stale: "bg-poor/15" };`), null);
  assert.equal(rendersBarePill(`<ConditionBadge rating={r} label={l} size="sm" bare />`), true);
  assert.equal(rendersBarePill(`<ConditionBadge\n  rating={r}\n  label={l}\n  bare\n/>`), true);
  assert.equal(rendersBarePill(`<ConditionBadge rating={r} label={l} />`), false);
  assert.equal(rendersBarePill(`<HubRatingPill rating={r} offSeason={false} />`), true);
});

test("unlabelledRating leaves alone what puts no bare rating word on screen", () => {
  // The second-round review's snippets. Each was flagged; none shows a rating word without its system.
  // 1. The label worked out on its own line, then handed to a badge that prints "Conditions:" in front of it.
  const card = (label: string, badge: string) =>
    `import { ConditionBadge } from "@/components/ui/Badge";\nimport { ratingWord } from "@/lib/rating-labels";\nexport function Card({ r }: { r: any }) {\n  const label = ${label};\n  return ${badge};\n}`;
  const labelled = `<ConditionBadge rating={r.cond_rating} label={label} />`;
  assert.equal(unlabelledRating(card("ratingWord(r.cond_rating)", labelled)), null);
  assert.equal(unlabelledRating(card("r.cond_rating.charAt(0).toUpperCase() + r.cond_rating.slice(1)", labelled)), null);
  // The same in NearbyResorts' pill, beside that file's other "label"s: an interface field, an aria-label, a hub's name.
  const nearby = [
    `export interface NearbyHubLink {\n  label: string;\n  href: string;\n}`,
    `function RatingPill({ rating }: { rating: ConditionRating | null }) {\n  if (!rating) return null;\n  const label = ratingWord(rating);\n  return <ConditionBadge rating={rating} label={label} size="sm" />;\n}`,
    `export function NearbyResorts({ stateHub }: { stateHub: NearbyHubLink }) {\n  return <nav aria-label="More resorts"><Link href={stateHub.href}>More in {stateHub.label} →</Link></nav>;\n}`,
  ].join("\n\n");
  assert.equal(unlabelledRating(nearby), null);
  // 2. A comment that spells the field.
  assert.equal(unlabelledRating(`/** Shows the resort card. Renders {resort.cond_rating} inside ConditionBadge. */\nexport function Card({ resort }: { resort: any }) {\n  return <ConditionBadge rating={resort.cond_rating} label="Fair" />;\n}`), null);
  assert.equal(unlabelledRating(`// prints {today.rating} through the badge\n<i /> // was <b>{rating}</b>\n{/* {resort.cond_rating.toUpperCase()} */}`), null);
  assert.equal(unlabelledRating(`/* bg-great bg-good bg-fair bg-poor */\nconst tone = { OPEN: "bg-great", CLOSED_TODAY: "bg-poor" };`), null);
  // 3. The word in text a reader never sees: an aria-label, or a tooltip on an HTML element.
  assert.equal(unlabelledRating("import { ratingWord } from \"@/lib/rating-labels\";\nexport function Dot({ r }: { r: any }) {\n  return <span aria-label={`Conditions: ${ratingWord(r.cond_rating)}`} className=\"w-2 h-2 rounded-full\" />;\n}"), null);
  assert.equal(unlabelledRating("<span\n  className={dot[r.cond_rating]}\n  title={`Conditions: ${ratingWord(r.cond_rating)}`}\n  aria-label={ratingWord(r.cond_rating)}\n/>"), null);
  assert.equal(unlabelledRating("<Link href={`/resorts/${r.slug}`} aria-label={`${r.name}, conditions ${ratingWord(r.cond_rating)}`}>{r.name}</Link>"), null);
  // 4. Another object's `rating`, and fixed text that only spells a field name.
  assert.equal(unlabelledRating(`<span>{review.rating}</span>`), null);
  assert.equal(unlabelledRating(`<li>{product?.rating} of 5 · {item.user.rating}</li>`), null);
  assert.equal(unlabelledRating(`export function ApiDoc() {\n  return <code>{"{snow.rating}"}</code>;\n}`), null);
});

test("unlabelledRating still flags a bare print beside each thing it leaves alone", () => {
  const flagged = "prints a rating word";
  // A comment does not hide the code under it, and the `//` of a URL is not a comment.
  assert.equal(unlabelledRating(`/** Renders {resort.cond_rating}. */\n<td>{resort.cond_rating}</td>`), flagged);
  assert.equal(unlabelledRating(`<a href="https://www.peakcam.io/methodology">{resort.cond_rating}</a>`), flagged);
  assert.equal(unlabelledRating(`<b>{today.rating}</b> // the score's word`), flagged);
  // A label named only in a comment is not on screen.
  assert.equal(unlabelledRating(`// TODO: put CONDITIONS_LABEL in front\n<td>{resort.cond_rating.toUpperCase()}</td>`), flagged);
  // The same word as a tooltip and as the chip's text; a component's `title` may be a heading.
  assert.equal(unlabelledRating("<span title={`Conditions: ${ratingWord(r.cond_rating)}`}>{ratingWord(r.cond_rating)}</span>"), flagged);
  assert.equal(unlabelledRating(`<span aria-label={ratingWord(a.cond_rating)} />\n<td>{ratingWord(b.cond_rating)}</td>`), flagged);
  assert.equal(unlabelledRating(`<HubIndexSection title={ratingWord(r.cond_rating)} />`), flagged);
  // A label variable that also reaches the page on its own, or goes to a badge that prints the word alone.
  const card = (body: string) => `function Card({ r }: { r: any }) {\n  const label = ratingWord(r.cond_rating);\n  return ${body};\n}`;
  assert.equal(unlabelledRating(card(`<><ConditionBadge rating={r.cond_rating} label={label} /><td>{label}</td></>`)), flagged);
  assert.equal(unlabelledRating(card(`<td>{offSeason ? "Off-season" : label}</td>`)), flagged);
  assert.equal(unlabelledRating(card(`<ConditionBadge rating={r.cond_rating} label={label} bare />`)), flagged);
  assert.equal(unlabelledRating(card(`<Chip label={label} />`)), flagged);
  assert.equal(unlabelledRating(`function Card({ r }: { r: any }) {\n  const cell = () => <td>{label}</td>;\n  const label = ratingWord(r.cond_rating);\n  return <>{cell()}<ConditionBadge rating={r.cond_rating} label={label} /></>;\n}`), flagged);
  assert.equal(unlabelledRating(`const label = ratingWord(a.cond_rating);\nfunction Card() {\n  return <ConditionBadge rating="fair" label="Fair" />;\n}`), flagged);
  // `.rating` on a conditions or score object, whatever the path to it; a bare `rating` is the tier everywhere in this codebase.
  for (const read of ["today.rating", "doc.today?.rating", "score.rating", "entry.score!.rating", "snow.rating", "resort.rating", "nearbyResort.rating", "r.rating", "props.conditions.rating"]) {
    assert.equal(unlabelledRating(`<span className="uppercase">{${read}}</span>`), flagged, read);
  }
  assert.equal(unlabelledRating(`<span>{rating}</span>`), flagged);
  assert.equal(unlabelledRating(`<span>{review.cond_rating}</span>`), flagged);
  // Fixed text is skipped only when the braces hold nothing else.
  assert.equal(unlabelledRating(`<code>{"snow.rating: " + snow.rating.toUpperCase()}</code>`), flagged);
});

/**
 * The hand-rolled rating chips and the name each must keep on screen. A new
 * chip does not need a row here (the scan below covers it); a row only stops
 * an existing caption from being dropped while another label stays in the file.
 */
const CHIP_LABELS: Record<string, string[]> = {
  "components/ui/Badge.tsx": ["CONDITIONS_LABEL", "headlineCaption", "headlineStatusText"],
  // The strip's chips are <HeadlineBadge>, which captions itself; the caption left here names the rating filters.
  "components/browse/BrowsePage.tsx": ["headlineCaption"],
  "components/map/MapLegend.tsx": ["CONDITIONS_RATING_LABEL", "SNOW_SCORE_LABEL"],
  "components/compare/ComparePage.tsx": ["CONDITIONS_TODAY_LABEL", "SNOW_SCORE_LABEL"],
  "components/dashboard/DashboardWidget.tsx": ["headlineCaption", "conditionsTodayText"],
  "components/resort/ScoreCard.tsx": ["SNOW_SCORE_LABEL"],
  "app/resorts/[slug]/opengraph-image.tsx": ["headlineCaption", "headlineStatusText"],
};

/** Where a bare pill is allowed, and the header (or headers, all required) in that file that names its system. */
const HEADER_LABELLED: Record<string, RegExp | RegExp[]> = {
  // The hub wrapper itself; the two hub files below carry the header.
  "components/hubs/HubRatingPill.tsx": /<ConditionBadge\b[^>]*\sbare\b/,
  // The column is headed by the system its verdicts come from; the bare pill is its conditions state (tests/hub-headline.test.ts).
  "components/hubs/HubResortTable.tsx": /<th\b[^>]*>\s*\{headlineCaption\(basis\)\}\s*<\/th>/,
  "components/hubs/HubSummaryStrip.tsx": /<dt\b[^>]*>Best conditions<\/dt>/,
  "components/snow-report/SnowReportPage.tsx": [
    // Desktop column header: "Conditions", or "Conditions today" beside a Snow Score column (a word there, no pill); props in either order.
    /<SortHeader\b(?=[^>]*\slabel=(?:"Conditions"|\{(?:hasScores \? CONDITIONS_TODAY_LABEL : )?CONDITIONS_LABEL\}))(?=[^>]*\sfield="conditions")[^>]*\/>/,
    // The caption beside the chip where that column is hidden: same cell, markup between them allowed.
    /\{CONDITIONS_LABEL\}\s*<\/span>\s*\}(?:(?!<\/td>)[\s\S]){0,200}?\{ratingChip\}/,
  ],
};

/** True when every header pattern listed for the file is in the source. */
function headerLabelled(file: string, source: string): boolean {
  return [HEADER_LABELLED[file]].flat().every((header) => header.test(source));
}

test("the snow report's header check follows what is on screen, not how the source spells it", () => {
  const file = "components/snow-report/SnowReportPage.tsx";
  const source = readFileSync(file, "utf8");
  const literal = `<SortHeader label={hasScores ? CONDITIONS_TODAY_LABEL : CONDITIONS_LABEL} field="conditions" />`;
  assert.ok(source.includes(literal), "the Conditions column header moved: update this test");
  assert.ok(headerLabelled(file, source));
  // Same screen, different source: the shared constant or the literal, the props the other way round, a wrapper round the chip.
  assert.ok(headerLabelled(file, source.replace(literal, `<SortHeader label={CONDITIONS_LABEL} field="conditions" />`)), "label={CONDITIONS_LABEL}");
  assert.ok(headerLabelled(file, source.replace(literal, `<SortHeader field="conditions" label="Conditions" />`)), "prop order");
  assert.ok(headerLabelled(file, source.replace("{ratingChip}", "<span>{ratingChip}</span>")), "wrapped chip");
  // A different screen: the column renamed, or the phone caption gone.
  assert.ok(!headerLabelled(file, source.replace(literal, `<SortHeader label="Rating" field="conditions" />`)), "renamed column");
  assert.ok(!headerLabelled(file, source.replace(literal, `<SortHeader label={SNOW_SCORE_LABEL} field="conditions" />`)), "the other system's name");
  const caption = /\{!offSeason && <span className="pc-eyebrow"[^>]*>\{CONDITIONS_LABEL\}<\/span>\}/;
  assert.match(source, caption, "the phone caption moved: update this test");
  assert.ok(!headerLabelled(file, source.replace(caption, "")), "caption dropped");
});

test("no component shows a rating word without naming its system", () => {
  const files = [...tsxFiles("components"), ...tsxFiles("app")];
  const sources = new Map(files.map((file) => [file, readFileSync(file, "utf8")]));

  const unlabelled = files.flatMap((file) => {
    const reason = unlabelledRating(sources.get(file)!);
    return reason ? [`${file}: ${reason} without CONDITIONS_LABEL, SNOW_SCORE_LABEL, conditionsText or a headline caption from lib/rating-labels.ts`] : [];
  });
  assert.deepEqual(unlabelled, []);

  const uncaptioned = files.flatMap((file) => {
    const reason = uncaptionedHeadlineChip(sources.get(file)!, HEADLINE_CHIP_HEADERS[file]);
    return reason ? [`${file}: ${reason}`] : [];
  });
  assert.deepEqual(uncaptioned, []);
  const staleHeaders = Object.keys(HEADLINE_CHIP_HEADERS).filter((file) => !/<HeadlineChip\b/.test(withoutComments(sources.get(file) ?? "")));
  assert.deepEqual(staleHeaders, [], "listed in HEADLINE_CHIP_HEADERS but renders no <HeadlineChip>");

  const droppedLabels = Object.entries(CHIP_LABELS).flatMap(([file, names]) => {
    const source = sources.get(file);
    if (source == null) return [`${file}: listed in CHIP_LABELS but not found`];
    // Imported and used: the name appears at least twice.
    return names.filter((name) => source.split(name).length - 1 < 2).map((name) => `${file}: no longer renders ${name}`);
  });
  assert.deepEqual(droppedLabels, []);

  const bareWithoutHeader = files.flatMap((file) => {
    const source = sources.get(file)!;
    if (!rendersBarePill(source)) return [];
    const header = HEADER_LABELLED[file];
    if (!header) return [`${file}: renders a bare rating pill; add the file to HEADER_LABELLED with the header that says Conditions, or drop \`bare\``];
    return headerLabelled(file, source) ? [] : [`${file}: the header that labels its bare rating pill is gone`];
  });
  assert.deepEqual(bareWithoutHeader, []);
});
