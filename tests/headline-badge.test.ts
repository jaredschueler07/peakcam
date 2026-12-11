// The shared verdict chip (components/ui/Badge.tsx HeadlineChip / HeadlineBadge).
//
// One verdict per resort: its Snow Score ("72 GOOD" under "Snow Score"), or
// its conditions rating ("FAIR" under "Conditions") when it has no usable
// score. The badge is the one place that prints the status the score counted
// and the "Conditions today: Great" line of a storm morning, so every surface
// that uses it agrees. The markup is the "Best right now" strip's, which
// tests/rating-badges.test.ts reads with a fixed pattern.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FeaturedRow } from "../components/browse/BrowsePage";
import { ConditionBadge, HeadlineBadge, HeadlineChip } from "../components/ui/Badge";
import { headlineRating, type HeadlineRating, type HeadlineScoreInput } from "../lib/headline-rating";
import { conditionsTitle, headlineCaptionWithStatus, snowScoreTitle } from "../lib/rating-labels";
import { scoreRating } from "../lib/score";
import type { ConditionRating, ResortWithData } from "../lib/types";

const TIERS: ConditionRating[] = ["great", "good", "fair", "poor"];
const FILL = /(?<![\w/-])bg-(great|good|fair|poor)(?![\w/-])/g;

/** Markup with the tags and attributes removed: what a reader sees. */
function visibleText(html: string): string {
  return html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

const unescape = (html: string) => html.replace(/&#x27;/g, "'").replace(/&amp;/g, "&");

function verdict(condRating: string | null, score?: HeadlineScoreInput | null): HeadlineRating {
  const headline = headlineRating({ cond_rating: condRating }, score);
  assert.ok(headline, "the fixture has a verdict");
  return headline;
}

const scored = (score: number, over: Partial<HeadlineScoreInput> = {}) => verdict("fair", { score, rating: scoreRating(score), date: "2026-12-09", ...over });

const chip = (props: Parameters<typeof HeadlineChip>[0]) => renderToStaticMarkup(createElement(HeadlineChip, props));
const badge = (props: Parameters<typeof HeadlineBadge>[0]) => renderToStaticMarkup(createElement(HeadlineBadge, props));

/**
 * The strip's block as tests/rating-badges.test.ts reads it: a wrapper with
 * `class` then `data-rating-system`, the caption as one text node in a
 * `pc-eyebrow` span, the chip with `class` then `title` and nothing else.
 */
const STRIP_BLOCK = /^<div class="([^"]*)" data-rating-system="(score|conditions)"><span class="(pc-eyebrow[^"]*)"([^>]*)>([^<]*)<\/span><span class="([^"]*)" title="([^"]*)">([\s\S]*?)<\/span><\/div>$/;

function stripBlock(html: string) {
  const m = html.match(STRIP_BLOCK);
  assert.ok(m, `not the strip's block: ${html}`);
  return { wrapperClass: m[1], system: m[2], captionClass: m[3], captionRest: m[4], caption: m[5], chipClass: m[6], title: unescape(m[7]), chip: visibleText(m[8]) };
}

// ── HeadlineChip ─────────────────────────────────────────────

test("a score chip prints the number and the word; a fallback chip prints the word alone", () => {
  assert.equal(visibleText(chip({ headline: scored(72) })), "72 GOOD");
  assert.equal(visibleText(chip({ headline: scored(0) })), "0 POOR");
  assert.equal(visibleText(chip({ headline: scored(100) })), "100 GREAT");
  assert.equal(visibleText(chip({ headline: verdict("fair") })), "FAIR");
  // Read aloud or copied, the number and the word are two words.
  assert.match(chip({ headline: scored(72) }), /<span class="font-display text-\[15px\] leading-none tabular-nums">72<\/span> GOOD<\/span>$/);
});

test("every tier in both systems is one chip in its tier's fill, on one line", () => {
  const score: Record<ConditionRating, number> = { great: 81, good: 61, fair: 44, poor: 19 };
  for (const rating of TIERS) {
    for (const headline of [scored(score[rating]), verdict(rating)]) {
      const html = chip({ headline });
      assert.deepEqual([...html.matchAll(FILL)].map((m) => m[1]), [rating], `${headline.kind} ${rating}`);
      assert.match(html, /whitespace-nowrap/);
      assert.match(html, /uppercase/);
      assert.equal(visibleText(html), headline.kind === "score" ? `${score[rating]} ${rating.toUpperCase()}` : rating.toUpperCase());
    }
  }
});

test("the chip element carries class and title and nothing else", () => {
  // tests/rating-badges.test.ts matches the strip's chip as `<span class="…" title="…">`.
  for (const headline of [scored(72), verdict("fair")]) {
    assert.match(chip({ headline }), /^<span class="[^"]*" title="[^"]*">/);
  }
});

test("the chip's tooltip is its own system's, and a score tooltip can carry the conditions rating", () => {
  const title = (html: string) => unescape(html.match(/^<span class="[^"]*" title="([^"]*)">/)![1]);
  assert.equal(title(chip({ headline: scored(81) })), snowScoreTitle(81, "great", "2026-12-09"));
  assert.equal(title(chip({ headline: verdict("fair") })), conditionsTitle("fair"));

  const withConditions = title(chip({ headline: scored(81), conditionsRating: "fair" }));
  assert.ok(withConditions.startsWith("PeakCam Snow Score 81 of 100 (great), as of 2026-12-09. "), withConditions);
  assert.ok(withConditions.endsWith(" Conditions rating from today's snow report: Fair."), withConditions);
  // The fallback chip is the conditions rating already.
  assert.equal(title(chip({ headline: verdict("fair"), conditionsRating: "fair" })), conditionsTitle("fair"));
  for (const none of [null, undefined, ""]) assert.equal(title(chip({ headline: scored(81), conditionsRating: none })), snowScoreTitle(81, "great", "2026-12-09"));
});

// ── HeadlineBadge: caption above chip ────────────────────────

test("the badge names the system above the chip, for both systems", () => {
  const score = stripBlock(badge({ headline: scored(78) }));
  assert.deepEqual([score.system, score.caption, score.chip], ["score", "Snow Score", "78 GREAT"]);
  assert.equal(score.title, snowScoreTitle(78, "great", "2026-12-09"));

  const fallback = stripBlock(badge({ headline: verdict("good") }));
  assert.deepEqual([fallback.system, fallback.caption, fallback.chip], ["conditions", "Conditions", "GOOD"]);
  assert.equal(fallback.title, conditionsTitle("good"));

  assert.equal(visibleText(badge({ headline: scored(78) })), "Snow Score 78 GREAT");
  assert.equal(visibleText(badge({ headline: verdict("good") })), "Conditions GOOD");
});

test("no verdict the badge can render leaves its word without a system name in front", () => {
  const all: HeadlineRating[] = [
    ...TIERS.map((rating) => verdict(rating)),
    ...[81, 61, 44, 19].map((score) => scored(score)),
    scored(87, { status: "PRE_SEASON" }),
    scored(37, { status: "OFF_SEASON" }),
  ];
  for (const headline of all) {
    for (const conditionsRating of [undefined, null, ...TIERS]) {
      const text = visibleText(badge({ headline, conditionsRating }));
      assert.match(text, headline.kind === "score" ? /^Snow Score( · [A-Z][a-z -]+)? \d+ (GREAT|GOOD|FAIR|POOR)( Conditions today: (Great|Good))?$/ : /^Conditions (GREAT|GOOD|FAIR|POOR)$/, text);
    }
  }
});

function featuredResort(slug: string, over: Record<string, unknown> = {}): ResortWithData {
  const cam = { is_active: true, kind: "resort" };
  return {
    id: `id-${slug}`,
    slug,
    name: slug,
    state: "UT",
    region: "Wasatch",
    lat: 40.59,
    cond_rating: "fair",
    cams: [cam, cam],
    snow_report: { base_depth: 60, new_snow_24h: 6, trails_open: null, trails_total: null, source: "snotel" },
    ...over,
  } as unknown as ResortWithData;
}

test("the badge is the \"Best right now\" strip's block: same elements, same classes, same words", (t: TestContext) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 9, 18) });
  const resorts = [featuredResort("alta"), featuredResort("brighton", { cond_rating: "good" })];
  const scores = { scores: { "id-alta": { date: "2026-12-09", score: 78, rating: "great" as const } }, sentence: { segments: [{ text: "Alta leads." }] } };
  const strip = renderToStaticMarkup(createElement(FeaturedRow, { resorts, scores }));
  const blocks = [...strip.matchAll(/<div class="[^"]*" data-rating-system="(?:score|conditions)">[\s\S]*?<\/span><\/div>/g)].map((m) => stripBlock(m[0]));
  assert.equal(blocks.length, 2, "the strip's caption block moved: update this test");

  const mine = [
    stripBlock(badge({ headline: verdict("fair", scores.scores["id-alta"]) })),
    stripBlock(badge({ headline: verdict("good") })),
  ];
  // The tooltip is pinned above; the strip may pass the conditions rating into it.
  const shape = ({ title: _title, ...rest }: ReturnType<typeof stripBlock>) => rest;
  for (const [at, block] of blocks.entries()) {
    assert.deepEqual(shape(mine[at]), shape(block), `card ${at + 1}`);
    assert.ok(block.title.startsWith(mine[at].title.replace(/\.$/, "")), `card ${at + 1} tooltip`);
  }
  assert.deepEqual(blocks.map((b) => [b.system, b.caption, b.chip]), [["score", "Snow Score", "78 GREAT"], ["conditions", "Conditions", "GOOD"]]);
});

test("align picks the edge the caption and the chip line up on", () => {
  assert.match(stripBlock(badge({ headline: scored(72) })).wrapperClass, /(^|\s)items-end(\s|$)/);
  assert.match(stripBlock(badge({ headline: scored(72), align: "end" })).wrapperClass, /(^|\s)items-end(\s|$)/);
  const start = stripBlock(badge({ headline: scored(72), align: "start" })).wrapperClass;
  assert.match(start, /(^|\s)items-start(\s|$)/);
  assert.doesNotMatch(start, /items-end/);
});

// ── The status the score counted ─────────────────────────────

/**
 * The caption of a badge whose score counted a status: the system's name, the
 * separator a screen reader and a copy get, and the status on its own line.
 */
const STATUS_CAPTION = /^<div class="[^"]*" data-rating-system="score">(?:<a href="[^"]*" class="[^"]*">)?<span class="(pc-eyebrow[^"]*)" style="font-size:9\.5px"><span class="([^"]*)">([^<]*)<\/span><span class="sr-only"> · <\/span><span class="([^"]*)">([^<]*)<\/span><\/span><span class="[^"]*" title="[^"]*">/;

function statusCaption(html: string) {
  const m = html.match(STATUS_CAPTION);
  assert.ok(m, `no status caption: ${html}`);
  return { captionClass: m[1].split(/\s+/), nameClass: m[2], name: m[3], statusClass: m[4].split(/\s+/), status: m[5] };
}

test("the caption says so when the score counted a mountain that is not open", () => {
  // Shames Mountain on 2026-12-09: the top score on the site, pre-season.
  const preSeason = badge({ headline: scored(87, { status: "PRE_SEASON" }) });
  assert.equal(visibleText(preSeason), "Snow Score · Pre-season 87 GREAT");
  assert.deepEqual([statusCaption(preSeason).name, statusCaption(preSeason).status], ["Snow Score", "Pre-season"]);
  // Valle Nevado the same day.
  const offSeason = badge({ headline: scored(37, { status: "OFF_SEASON" }) });
  assert.equal(visibleText(offSeason), "Snow Score · Closed for the season 37 FAIR");
  assert.deepEqual([statusCaption(offSeason).name, statusCaption(offSeason).status], ["Snow Score", "Closed for the season"]);
  // The same words as the one-string form a surface without the badge prints.
  for (const [html, headline] of [[preSeason, scored(87, { status: "PRE_SEASON" })], [offSeason, scored(37, { status: "OFF_SEASON" })]] as const) {
    assert.ok(visibleText(html).startsWith(`${headlineCaptionWithStatus(headline)} `), visibleText(html));
  }
});

test("the status sits on its own short line, so the badge stays narrow enough for a map popup", () => {
  // "Snow Score · Closed for the season" on one line measured 258px in headless
  // Chromium (system sans): wider than a popup or a strip card leaves beside
  // the resort's name.
  assert.equal(stripBlock(badge({ headline: scored(72) })).captionClass, "pc-eyebrow whitespace-nowrap", "a plain caption is the strip's, on one line");
  for (const [align, edge, side] of [["end", "items-end", "text-right"], ["start", "items-start", "text-left"]] as const) {
    const caption = statusCaption(badge({ headline: scored(37, { status: "OFF_SEASON" }), align }));
    for (const cls of ["flex", "flex-col", edge]) assert.ok(caption.captionClass.includes(cls), `${cls}: ${caption.captionClass.join(" ")}`);
    assert.ok(!caption.captionClass.includes("whitespace-nowrap"));
    // The system's name never breaks; the status may, inside a width a popup can spare.
    assert.equal(caption.nameClass, "whitespace-nowrap");
    for (const cls of ["max-w-[7rem]", "text-balance", side]) assert.ok(caption.statusClass.includes(cls), `${cls}: ${caption.statusClass.join(" ")}`);
  }
  // Inside a link the caption is the same two lines.
  assert.equal(statusCaption(badge({ headline: scored(87, { status: "PRE_SEASON" }), href: "#snow-score" })).status, "Pre-season");
});

test("a status never reaches a conditions caption, and an open or unknown status adds nothing", () => {
  assert.equal(stripBlock(badge({ headline: verdict("fair") })).caption, "Conditions");
  for (const status of ["OPEN", "CLOSED_TODAY", "UNKNOWN", null, undefined]) {
    const headline = verdict("fair", { score: 61, rating: "good", status } as unknown as HeadlineScoreInput);
    assert.equal(stripBlock(badge({ headline })).caption, "Snow Score", String(status));
  }
});

// ── "Conditions today" on a storm morning ────────────────────

const conditionsToday = (html: string) => html.match(/<span class="([^"]*)" data-testid="conditions-today">([^<]*)<\/span><\/div>$/);

test("the conditions word gets its own line only when it is great or good and ranks above the score's word", () => {
  // Apex Mountain on 2026-12-09: 7 in. overnight, conditions Great, Snow Score 44 Fair.
  const apex = badge({ headline: scored(44), conditionsRating: "great" });
  const line = conditionsToday(apex);
  assert.ok(line, apex);
  assert.equal(line[2], "Conditions today: Great");
  assert.equal(visibleText(apex), "Snow Score 44 FAIR Conditions today: Great");
  // Schweitzer the same day: conditions Great, Snow Score 61 Good.
  assert.equal(conditionsToday(badge({ headline: scored(61), conditionsRating: "great" }))?.[2], "Conditions today: Great");
  assert.equal(conditionsToday(badge({ headline: scored(44), conditionsRating: "good" }))?.[2], "Conditions today: Good");
});

test("the line is plain text under the chip, never a second chip", () => {
  const html = badge({ headline: scored(44), conditionsRating: "great" });
  const classes = conditionsToday(html)![1].split(/\s+/);
  assert.ok(!classes.some((cls) => /^(bg-|border|rounded|uppercase|font-bold)/.test(cls)), classes.join(" "));
  // Beside a resort's name it wraps under the chip, on the badge's edge, and hardly widens it; with the row to itself it stays on one line.
  assert.ok(classes.includes("max-w-[7rem]") && classes.includes("text-balance") && classes.includes("text-right") && !classes.includes("whitespace-nowrap"), classes.join(" "));
  const start = conditionsToday(badge({ headline: scored(44), conditionsRating: "great", align: "start" }))![1].split(/\s+/);
  assert.ok(start.includes("max-w-[8.5rem]") && start.includes("text-left"), start.join(" "));
  // One fill in the whole badge: the score's.
  assert.deepEqual([...html.matchAll(FILL)].map((m) => m[1]), ["fair"]);
  // It follows the chip inside the same labelled block.
  assert.match(html, /^<div class="[^"]*" data-rating-system="score"><span class="pc-eyebrow[^"]*"[^>]*>Snow Score<\/span><span class="[^"]*" title="[^"]*">[\s\S]*?<\/span><span class="[^"]*" data-testid="conditions-today">/);
});

test("no line when the score is the higher one, when the two agree, or when conditions is only fair", () => {
  const none: Array<[HeadlineRating, string | null | undefined]> = [
    [scored(81), "fair"], // Snowbird: 81 Great over conditions Fair, the common case
    [scored(87), "good"], // Shames
    [scored(61), "good"], // agree
    [scored(81), "great"], // agree
    [scored(33), "fair"], // Mt. Shasta: conditions Fair over 33 Poor; fair needs no new snow
    [scored(19), "poor"],
    [scored(44), null],
    [scored(44), undefined],
    [scored(44), "epic"],
    [verdict("great"), "great"], // the fallback chip already is the conditions rating
    [verdict("fair"), "great"],
  ];
  for (const [headline, conditionsRating] of none) {
    const html = badge({ headline, conditionsRating });
    assert.doesNotMatch(html, /conditions-today|Conditions today/, `${JSON.stringify(headline)} / ${conditionsRating}`);
    // Without the line the badge is exactly the strip's block.
    stripBlock(html);
  }
});

test("of all sixteen pairs of words, five get the line", () => {
  const score: Record<ConditionRating, number> = { great: 81, good: 61, fair: 44, poor: 19 };
  const shown = TIERS.flatMap((s) => TIERS.filter((c) => conditionsToday(badge({ headline: scored(score[s]), conditionsRating: c }))).map((c) => `${c} over ${s}`));
  assert.deepEqual(shown.sort(), ["good over fair", "good over poor", "great over fair", "great over good", "great over poor"]);
});

// ── href ─────────────────────────────────────────────────────

test("with href the caption and the chip are one link with a 44px target", () => {
  const html = badge({ headline: scored(81), href: "#snow-score" });
  const link = html.match(/^<div class="[^"]*" data-rating-system="score"><a href="#snow-score" class="([^"]*)"><span class="pc-eyebrow[^"]*"[^>]*>Snow Score<\/span><span class="[^"]*" title="[^"]*">[\s\S]*?<\/span><\/a><\/div>$/);
  assert.ok(link, html);
  const classes = link[1].split(/\s+/);
  for (const cls of ["min-h-11", "min-w-11", "inline-flex", "items-end"]) assert.ok(classes.includes(cls), `${cls} missing: ${link[1]}`);
  // One link, named by what it shows.
  assert.equal((html.match(/<a\b/g) ?? []).length, 1);
  assert.equal(visibleText(html), "Snow Score 81 GREAT");
  assert.match(badge({ headline: scored(81), href: "#snow-score", align: "start" }), /<a href="#snow-score" class="[^"]*\bitems-start\b/);
});

test("the Conditions today line stays outside the link", () => {
  const html = badge({ headline: scored(44), conditionsRating: "great", href: "#snow-score" });
  assert.match(html, /<\/a><span class="[^"]*" data-testid="conditions-today">Conditions today: Great<\/span><\/div>$/);
});

test("without href nothing in the badge is a link, so it can sit inside a card that is one", () => {
  for (const html of [badge({ headline: scored(81) }), badge({ headline: verdict("fair") }), badge({ headline: scored(44), conditionsRating: "great" }), chip({ headline: scored(81) })]) {
    assert.doesNotMatch(html, /<a\b|href=|<button\b/);
  }
});

// ── Beside the existing badge ────────────────────────────────

test("ConditionBadge is unchanged: the labelled fallback and the named secondary fact still use it", () => {
  const html = renderToStaticMarkup(createElement(ConditionBadge, { rating: "fair", label: "Fair" }));
  assert.equal(visibleText(html), "Conditions: Fair");
  assert.match(html, /data-testid="condition-badge"/);
});

test("Badge.tsx stays importable by client components", () => {
  const code = readFileSync("components/ui/Badge.tsx", "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const modules = [...code.matchAll(/^\s*import\s[^;]*?from\s+"([^"]+)";/gm)].map((m) => m[1]);
  assert.deepEqual(modules.sort(), ["@/lib/headline-rating", "@/lib/rating-labels", "@/lib/types", "react"]);
  assert.doesNotMatch(code, /new Date|Date\.now/);
});
