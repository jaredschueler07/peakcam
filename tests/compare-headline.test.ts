// /compare with Snow Scores: each column's header chip is the resort's headline
// verdict, a "Snow Score" row carries the table's one rating "best" mark, and
// the conditions row, headed "Conditions today", says the rating's word before
// its narrative and has no mark. With no score among the compared resorts the
// conditions row keeps its name, its text and its mark.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderWithRouter } from "./helpers/render-with-router";
import { ComparePage } from "../components/compare/ComparePage";
import type { HeadlineScoreIndex } from "../lib/headline-rating";
import type { ResortWithData } from "../lib/types";

/** 9 December: in season north of the equator, off-season south of it (lib/map-utils.ts isOffSeason). */
const DECEMBER = Date.parse("2026-12-09T18:00:00Z");

function resort(slug: string, over: Record<string, unknown> = {}): ResortWithData {
  const { conditions = "Groomed||Expect clear bluebird skies today.", ...rest } = over;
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
    is_active: true,
    cams: [],
    snow_report: { base_depth: 30, new_snow_24h: 0, new_snow_48h: 0, trails_open: null, trails_total: null, lifts_open: null, lifts_total: null, conditions, source: "snotel", updated_at: "2026-12-09T12:00:00Z" },
    ...rest,
  } as unknown as ResortWithData;
}

const ALTA = resort("alta");
const SNOWBIRD = resort("snowbird");
/** The conditions rating is ahead of its score: on the old table it took the "best" mark. */
const APEX = resort("apex", { cond_rating: "great", conditions: "Powder,Fresh||" });
const ANDES = resort("andes", { lat: -33.4, cond_rating: "great" });

const SCORES: HeadlineScoreIndex = {
  "id-alta": { date: "2026-12-09", score: 72, rating: "good" },
  "id-snowbird": { date: "2026-12-09", score: 81, rating: "great" },
  "id-apex": { date: "2026-12-09", score: 44, rating: "fair" },
  "id-andes": { date: "2026-12-09", score: 95, rating: "great", status: "OFF_SEASON" },
};

/** Markup without its tags, a tag cut off at the end of a slice included. */
const visibleText = (html: string) => html.replace(/<[^>]*(?:>|$)/g, " ").replace(/\s+/g, " ").trim();

interface Cell { text: string; best: boolean }

/** The rendered page as its two tables: row label → cells, plus the desktop column headers' verdicts. */
function compare(t: TestContext, resorts: ResortWithData[], headlineScores?: HeadlineScoreIndex) {
  t.mock.timers.enable({ apis: ["Date"], now: DECEMBER });
  const html = renderWithRouter(createElement(ComparePage, { allResorts: resorts, initialResorts: resorts, headlineScores }));
  t.mock.timers.reset();

  const split = html.indexOf('<div class="hidden md:block');
  assert.ok(split > 0, "the desktop grid moved: update this test");
  const [phoneHtml, deskHtml] = [html.slice(html.indexOf('aria-label="Mobile resort comparison"'), split), html.slice(split)];

  const desktop = new Map<string, Cell[]>();
  for (const part of deskHtml.split('aria-label="').slice(1)) {
    const name = part.match(/^([A-Z0-9 ]+), [a-z]+"/);
    if (!name) continue;
    const body = visibleText(part.slice(part.indexOf(">") + 1).split(/<div class="bg-cream-50 (?:sticky|border-dashed)/)[0]);
    desktop.set(name[1], [...(desktop.get(name[1]) ?? []), { text: body.replace(" ▲", ""), best: body.includes("▲") }]);
  }

  const phone = new Map<string, Cell[]>();
  for (const part of phoneHtml.split("<h2 ").slice(1)) {
    const label = part.match(/^[^>]*>([^<]*)<\/h2>/)![1];
    phone.set(label, [...part.matchAll(/<div class="break-words [^"]*(text-forest|text-ink)">([\s\S]*?)<\/div>/g)].map((m) => ({ text: visibleText(m[2]), best: m[1] === "text-forest" })));
  }

  const chips = deskHtml.split("from comparison").slice(1).map((part) => {
    const header = part.slice(part.indexOf("</p>") + 4).split(/<div class="bg-cream(?:-50)? /)[0];
    return visibleText(header);
  });
  return { html, desktop, phone, chips };
}

const RATING_ROWS = ["SNOW SCORE", "CONDITIONS TODAY", "CONDITIONS"];

test("the Snow Score row comes first and carries the one rating mark", (t) => {
  const { desktop, phone } = compare(t, [ALTA, SNOWBIRD, APEX], SCORES);
  for (const [view, table] of Object.entries({ desktop, phone })) {
    assert.equal([...table.keys()][0], "SNOW SCORE", view);
    assert.deepEqual(table.get("SNOW SCORE"), [
      { text: "72 · Good", best: false },
      { text: "81 · Great", best: true },
      { text: "44 · Fair", best: false },
    ], view);
    // Apex has the best conditions rating; with a score in the table that is a fact, not a second winner.
    assert.deepEqual(table.get("CONDITIONS TODAY"), [
      { text: "Fair · Expect clear bluebird skies today.", best: false },
      { text: "Fair · Expect clear bluebird skies today.", best: false },
      { text: "Great · Powder, Fresh", best: false },
    ], view);
    assert.equal(table.has("CONDITIONS"), false, view);
  }
});

test("each column header shows the headline verdict", (t) => {
  const { chips } = compare(t, [ALTA, SNOWBIRD, APEX], SCORES);
  assert.deepEqual(chips, ["Snow Score 72 GOOD", "Snow Score 81 GREAT", "Snow Score 44 FAIR Conditions today: Great"]);
});

test("a resort with no usable score is captioned Conditions, prints a dash in the score row and is never best", (t) => {
  const { desktop, phone, chips } = compare(t, [ALTA, resort("brand", { cond_rating: "great" })], SCORES);
  assert.deepEqual(chips, ["Snow Score 72 GOOD", "Conditions GREAT"]);
  for (const table of [desktop, phone]) {
    // One number is nothing to rank, and the conditions row still gives up its mark: one rating never outvotes the other.
    assert.deepEqual(table.get("SNOW SCORE"), [{ text: "72 · Good", best: false }, { text: "—", best: false }]);
    assert.deepEqual(table.get("CONDITIONS TODAY")!.map((c) => c.best), [false, false]);
    assert.equal(table.get("CONDITIONS TODAY")![1].text, "Great · Expect clear bluebird skies today.");
  }
});

test("with no score among the compared resorts the conditions row is the one it was, mark included", (t) => {
  const absent: (HeadlineScoreIndex | undefined)[] = [undefined, {}, { "id-elsewhere": SCORES["id-alta"] }];
  for (const scores of absent) {
    const { html, desktop, phone, chips } = compare(t, [ALTA, APEX], scores);
    for (const table of [desktop, phone]) {
      assert.deepEqual([...table.keys()].filter((label) => RATING_ROWS.includes(label)), ["CONDITIONS"]);
      assert.deepEqual(table.get("CONDITIONS"), [
        { text: "Expect clear bluebird skies today.", best: false },
        { text: "Powder, Fresh", best: true },
      ]);
    }
    assert.deepEqual(chips, ["Conditions FAIR", "Conditions GREAT"]);
    assert.doesNotMatch(visibleText(html), /Snow Score|SNOW SCORE|CONDITIONS TODAY/);
  }
  // A report with no text prints the rating itself, as before.
  const { desktop } = compare(t, [resort("bare", { conditions: null }), APEX]);
  assert.equal(desktop.get("CONDITIONS")![0].text, "FAIR");
});

test("an off-season resort says so in the chip and both rating rows, and its score never competes", (t) => {
  const { desktop, phone, chips } = compare(t, [ALTA, ANDES, SNOWBIRD], SCORES);
  assert.deepEqual(chips, ["Snow Score 72 GOOD", "Off-season", "Snow Score 81 GREAT"]);
  for (const table of [desktop, phone]) {
    assert.deepEqual(table.get("SNOW SCORE")!.map((c) => [c.text, c.best]), [["72 · Good", false], ["Off-season", false], ["81 · Great", true]]);
    assert.deepEqual(table.get("CONDITIONS TODAY")![1], { text: "Off-season", best: false });
  }
  // Only the off-season resort has a score: there is no number to show, so no score row.
  const none = compare(t, [ANDES, resort("plain")], SCORES);
  assert.equal(none.desktop.has("SNOW SCORE"), false);
  assert.equal(none.desktop.has("CONDITIONS"), true);
});

test("the status a score counted is in the header chip and, for the phone table, in the score cell", (t) => {
  const scores: HeadlineScoreIndex = { ...SCORES, "id-alta": { date: "2026-12-09", score: 87, rating: "great", status: "PRE_SEASON" } };
  const { desktop, phone, chips } = compare(t, [ALTA, SNOWBIRD], scores);
  assert.equal(chips[0], "Snow Score · Pre-season 87 GREAT");
  // The mark stays on the higher number: the score counted the status already.
  assert.deepEqual(phone.get("SNOW SCORE"), [{ text: "87 · Great Pre-season", best: true }, { text: "81 · Great", best: false }]);
  assert.deepEqual(desktop.get("SNOW SCORE"), [{ text: "87 · Great Pre-season", best: true }, { text: "81 · Great", best: false }]);
});

test("the page hands over the whole light index, and a score outage is not a failed load", () => {
  const page = readFileSync("app/compare/page.tsx", "utf8");
  assert.match(page, /\[allResorts, headlineScores\] = await Promise\.all\(\[getAllResorts\(\{ observedDates: true \}\), loadHeadlineScores\(\)\]\);/);
  assert.match(page, /let headlineScores: HeadlineScoreIndex = \{\};/);
  assert.match(page, /headlineScores=\{headlineScores\}/);
  assert.doesNotMatch(page, /getLatestScoresIndex/);
  // The header chip is the shared badge: no four-tier palette of the page's own.
  const component = readFileSync("components/compare/ComparePage.tsx", "utf8");
  assert.match(component, /<HeadlineBadge headline=\{headline\} align="start" conditionsRating=\{resort\.cond_rating\} \/>/);
  assert.doesNotMatch(component, /bg-(great|good|fair|poor)\b/);
});
