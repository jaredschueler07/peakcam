// The /ski-cams/[hub] pages give each resort one verdict: its Snow Score,
// under a header that says so. The conditions rating is the labelled fallback
// for a resort with no usable score, and off-season wins over both.
//
// The page itself is rendered, with lib/supabase.ts replaced by the rows
// below, so these tests cover what the page passes to its parts too.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { ReactElement } from "react";
import { computeScore, type ScoreInput } from "../lib/score";
import type { Cam, ResortScoreRow, ResortWithData } from "../lib/types";
import { loadRoute, replaceModule } from "./helpers/load-route";
import { renderWithRouter } from "./helpers/render-with-router";

/** 9 December: in season north of the equator, off-season south of it. */
const DECEMBER = Date.parse("2026-12-09T18:00:00Z");

const reads: { resorts: ResortWithData[]; scores: () => Promise<Record<string, ResortScoreRow>> } = { resorts: [], scores: async () => ({}) };
replaceModule("./lib/supabase.ts", {
  getAllResorts: async () => reads.resorts,
  getHubLiftsIndex: async () => ({}),
  getLatestScoresIndex: () => reads.scores(),
});
const HubPage = loadRoute<{ params: Promise<{ hub: string }> }>("app/ski-cams/[hub]/page.tsx");

const cam = (id: string): Cam =>
  ({ id, resort_id: "r", name: `Cam ${id}`, embed_type: "youtube", embed_url: null, youtube_id: "abcdefghijk", is_active: true, consecutive_failures: 0, auto_disabled: false, last_checked_at: "2026-12-09T12:00:00Z" }) as unknown as Cam;

function resort(slug: string, name: string, base: number | null, over: Partial<ResortWithData> = {}): ResortWithData {
  return {
    id: `id-${slug}`,
    slug,
    name,
    state: "UT",
    country: "US",
    region: "Wasatch Range",
    lat: 40.6,
    lng: -111.6,
    cond_rating: "fair",
    snotel_station_id: "1",
    cams: [cam(`cam-${slug}`)],
    snow_report: { base_depth: base, new_snow_24h: 0, updated_at: "2026-12-09T12:00:00Z", source: "snotel" },
    ...over,
  } as unknown as ResortWithData;
}

const INPUT: ScoreInput = {
  date: "2026-12-09",
  depth: { baseDepthIn: 48, pctOfNormal: 110, source: "snotel" },
  recent: { newSnow7dIn: 14, newSnow24hIn: 6, newSnow48hIn: 9, daysSinceSnow: 0, source: "snotel" },
  forecast: { total7dIn: 8, modelCount: 7 },
  quality: { tempMaxF3d: 28, tempSource: "snotel", tags: ["Powder Day"] },
  status: { value: "OPEN", source: "operator" },
};

/** Stored rows as scripts/score-sync.ts writes them, with the number and word pinned, keyed by resort id. */
function scoreIndex(scores: Record<string, [score: number, rating: string, over?: Partial<ScoreInput>]>): Record<string, ResortScoreRow> {
  return Object.fromEntries(
    Object.entries(scores).map(([slug, [score, rating, over]]) => {
      const { date, components, scoredBy } = computeScore({ ...INPUT, ...over });
      return [`id-${slug}`, JSON.parse(JSON.stringify({ resort_id: `id-${slug}`, date, score, rating, components, scored_by: scoredBy })) as ResortScoreRow];
    }),
  );
}

/** Utah on 2026-12-09 in four rows: Fair on conditions everywhere, deepest base at Alta, highest score at Snowbird. */
const UTAH = [resort("alta", "Alta", 40), resort("snowbird", "Snowbird", 30), resort("brighton", "Brighton", 20), resort("brian-head", "Brian Head", 10)];
const UTAH_SCORES = scoreIndex({ alta: [72, "good"], snowbird: [81, "great"], brighton: [62, "good"] });

async function page(t: TestContext, hub: string, resorts: ResortWithData[], scores: () => Promise<Record<string, ResortScoreRow>>): Promise<string> {
  t.mock.timers.enable({ apis: ["Date"], now: DECEMBER });
  reads.resorts = resorts;
  reads.scores = scores;
  const html = renderWithRouter((await HubPage({ params: Promise.resolve({ hub }) })) as ReactElement);
  t.mock.timers.reset();
  return html;
}

function text(html: string): string {
  return html.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
}

/** The table: its last header, and each row's resort name with its last cell's markup. */
function table(html: string): { header: string; cells: { name: string; html: string; text: string }[] } {
  const body = html.match(/<table[\s\S]*?<\/table>/)![0];
  const rows = [...body.match(/<tbody[\s\S]*<\/tbody>/)![0].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)].map((m) => m[1]);
  return {
    header: text([...body.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/g)].at(-1)![1]),
    cells: rows.map((row) => {
      const last = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].at(-1)![1];
      return { name: text(row.match(/<a [^>]*>([\s\S]*?)<\/a>/)![1]), html: last, text: text(last) };
    }),
  };
}

/** The summary strip's tile for a rating: its <dt> and <dd>. */
function tile(html: string): { label: string; html: string; text: string } {
  const strip = html.match(/<dl [^>]*aria-label="Summary"[\s\S]*?<\/dl>/)![0];
  const found = [...strip.matchAll(/<dt\b[^>]*>([\s\S]*?)<\/dt><dd\b[^>]*>([\s\S]*?)<\/dd>/g)].find((m) => /Snow Score|conditions/i.test(m[1]));
  assert.ok(found, "the strip has no rating tile");
  return { label: text(found[1]), html: found[2], text: text(found[2]) };
}

/** The featured-cams section as text, and the resorts it links to in order. */
function featured(html: string): { text: string; slugs: string[] } {
  const section = html.match(/<section aria-labelledby="hub-cams-heading"[\s\S]*?<\/section>/)![0];
  return { text: text(section), slugs: [...new Set([...section.matchAll(/href="\/resorts\/([a-z-]+)/g)].map((m) => m[1]))] };
}

function about(html: string): string {
  return text(html.match(/<section aria-labelledby="hub-about-heading"[\s\S]*?<\/section>/)![0]);
}

test("resort ranges agree across hub ordering, summary, FAQ and source labels", async (t) => {
  const north = resort("north", "North", null);
  north.snow_report = {
    ...north.snow_report!,
    source: "open_meteo", new_snow_24h: 7, base_depth: 5,
    official_depth: {
      minIn: 24, maxIn: 36, label: "Mid-mountain",
      observedAt: "2026-12-09T15:00:00Z", url: "https://example.com/north",
    },
  };
  const south = resort("south", "South", 39);
  south.snow_report = {
    ...south.snow_report!,
    official_depth: {
      minIn: 12, maxIn: 50, label: "Base",
      observedAt: "2026-12-09T14:00:00Z", url: "https://example.com/south",
    },
  };
  const old = resort("old", "Old", 88);
  old.snow_report = { ...old.snow_report!, observed_date: "2026-12-04" };
  const html = await page(t, "utah", [south, old, north, resort("east", "East", 18)], async () => ({}));
  assert.deepEqual(table(html).cells.map(({ name }) => name), ["North", "East", "South", "Old"]);
  const strip = text(html.match(/<dl [^>]*aria-label="Summary"[\s\S]*?<\/dl>/)![0]);
  assert.match(strip, /Deepest base 24–36″ Resort .* North/);
  assert.match(strip, /Most new snow · 24h 7″ Model/);
  assert.match(html, /"dateModified":"2026-12-09T15:00:00Z"/);
  const body = text(html.match(/<tbody[^>]*>[\s\S]*?<\/tbody>/)![0]);
  assert.match(body, /North (?:Wasatch Range ){1,2}24–36″ Resort .* 7″ est\./);
  assert.match(body, /Old (?:Wasatch Range ){1,2}Stale/);
  assert.match(about(html), /2 resorts report base depth directly/);
  assert.match(about(html), /24–36 inches \(resort-reported\) at North/);
  assert.match(about(html), /South at 12–50 inches \(resort-reported\)/);
  assert.match(text(html), /North has the deepest base in Utah right now at 24–36 inches \(resort-reported\)/);
  assert.doesNotMatch(about(html), /every snow figure|are sensor readings/);
});

// ── A scored hub ─────────────────────────────────────────────

test("the table's last column is the Snow Score, deepest base first as before", async (t) => {
  const { header, cells } = table(await page(t, "utah", UTAH, async () => UTAH_SCORES));
  assert.equal(header, "Snow Score");
  assert.deepEqual(
    cells.map((cell) => [cell.name, cell.text]),
    [
      // The mobile row repeats its header alongside the chip.
      ["Alta", "Snow Score 72 GOOD"],
      ["Snowbird", "Snow Score 81 GREAT"],
      ["Brighton", "Snow Score 62 GOOD"],
      // No usable score: the fallback says which rating it is, and is not a chip.
      ["Brian Head", "Conditions: Fair"],
    ],
  );
  assert.match(cells[1].html, /title="PeakCam Snow Score 81 of 100 \(great\), as of 2026-12-09\. [^"]* Conditions rating from today(&#x27;|')s snow report: Fair\."/);
  assert.doesNotMatch(cells[3].html, /rounded-full|condition-badge/);
});

test("the strip's tile is the hub's highest Snow Score with the resort that has it", async (t) => {
  const top = tile(await page(t, "utah", UTAH, async () => UTAH_SCORES));
  assert.equal(top.label, "Top Snow Score");
  assert.equal(top.text, "81 GREAT Snowbird");
  assert.match(top.html, /<a [^>]*href="\/resorts\/snowbird"[^>]*>Snowbird<\/a>/);
});

test("the featured cams come from the highest Snow Scores, and the caption says so", async (t) => {
  const cams = featured(await page(t, "utah", UTAH, async () => UTAH_SCORES));
  assert.deepEqual(cams.slugs, ["snowbird", "alta", "brighton"]);
  assert.match(cams.text, /The first live YouTube cam from the resorts with the highest Snow Score that have one\. Nothing plays until you ask\./);
  assert.doesNotMatch(cams.text, /best-rated/);
});

test("the About text counts the Snow Score's words, not the conditions rating's", async (t) => {
  const copy = about(await page(t, "utah", UTAH, async () => UTAH_SCORES));
  assert.match(copy, /The Snow Score is great at 1 resort and good at 2 resorts\./);
  assert.doesNotMatch(copy, /Conditions rate/);
});

test("a score that counted a mountain that is not open says so in the table and the tile", async (t) => {
  const scores = scoreIndex({ alta: [72, "good"], snowbird: [81, "great", { status: { value: "PRE_SEASON", source: "profile" } }] });
  const html = await page(t, "utah", UTAH, async () => scores);
  assert.equal(table(html).cells[1].text, "Snow Score 81 GREAT Pre-season");
  // The tile is the table's highest number, with the same note beside it.
  assert.equal(tile(html).text, "81 GREAT Pre-season Snowbird");
});

test("a row with no base depth shows its score, and no conditions rating when it has none", async (t) => {
  const resorts = [resort("alta", "Alta", 40), resort("snowbird", "Snowbird", null), resort("brighton", "Brighton", null)];
  const { cells } = table(await page(t, "utah", resorts, async () => scoreIndex({ alta: [72, "good"], snowbird: [58, "good"] })));
  const byName = Object.fromEntries(cells.map((cell) => [cell.name, cell]));
  assert.equal(byName.Snowbird.text, "Snow Score 58 GOOD");
  // The engine rates a missing depth "poor"; lib/hub-lifts.ts hubDisplayRating keeps that off the table, tooltip included.
  assert.doesNotMatch(byName.Snowbird.html, /Conditions rating from today/);
  assert.equal(byName.Brighton.text, "Snow Score —");
  assert.match(byName.Brighton.html, /aria-label="No Snow Score yet"/);
  // The tile above the table follows the same rule when that resort has the top score.
  const top = tile(await page(t, "utah", resorts, async () => scoreIndex({ alta: [55, "good"], snowbird: [58, "good"] })));
  assert.equal(top.text, "58 GOOD Snowbird");
  assert.doesNotMatch(top.html, /Conditions rating from today/);
});

// ── No scores ────────────────────────────────────────────────

test("with no scores the hub shows the conditions rating under its own name, everywhere", async (t) => {
  const logged = t.mock.method(console, "error", () => {});
  const resorts = [resort("alta", "Alta", 40), resort("snowbird", "Snowbird", 30, { cond_rating: "great" })];
  const indexes: Array<() => Promise<Record<string, ResortScoreRow>>> = [
    async () => ({}),
    async () => {
      throw new Error("fetch failed");
    },
  ];
  for (const scores of indexes) {
    const html = await page(t, "utah", resorts, scores);
    const { header, cells } = table(html);
    assert.equal(header, "Conditions");
    assert.deepEqual(cells.map((cell) => cell.text), ["Conditions Fair", "Conditions Great"]);
    assert.deepEqual([tile(html).label, tile(html).text], ["Best conditions", "Great"]);
    assert.deepEqual(featured(html).slugs, ["snowbird", "alta"]);
    assert.match(featured(html).text, /best-rated resorts that have one/);
    assert.match(about(html), /Conditions rate great at 1 resort\./);
    assert.doesNotMatch(text(html), /Snow Score/);
  }
  assert.equal(logged.mock.callCount(), 1, "only the failed read is logged");
});

// ── Off-season ───────────────────────────────────────────────

test("an off-season hub shows no verdict, whatever its resorts score", async (t) => {
  const chile = { state: "Chile", country: "CL", region: "Central Andes", lat: -33.3, snotel_station_id: null, cond_rating: "poor" } as Partial<ResortWithData>;
  const resorts = [resort("la-parva", "La Parva", 0, chile), resort("portillo", "Portillo", 0, chile)];
  const html = await page(t, "chile", resorts, async () => scoreIndex({ "la-parva": [12, "poor"], portillo: [37, "fair"] }));
  const { header, cells } = table(html);
  assert.equal(header, "Conditions");
  assert.deepEqual(cells.map((cell) => cell.text), ["Conditions Off-season", "Conditions Off-season"]);
  assert.deepEqual([tile(html).label, tile(html).text], ["Best conditions", "Off-season"]);
  // The closed resort with the higher score does not jump the curated order.
  assert.deepEqual(featured(html).slugs, ["la-parva", "portillo"]);
  assert.doesNotMatch(text(html), /Snow Score|37/);
});
