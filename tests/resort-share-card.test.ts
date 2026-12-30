// The resort share card (app/resorts/[slug]/opengraph-image.tsx) states one
// verdict: the Snow Score, dated, or the captioned conditions rating for a
// resort with no usable score.
//
// The route draws its element with next/og and reads through lib/supabase.ts.
// Both are replaced here before it loads, so each test renders the card's own
// markup from rows written below and nothing reaches the network.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadRoute, replaceModule } from "./helpers/load-route";
import { computeScore, type ScoreInput } from "../lib/score";
import type { ResortScoreRow, ResortWithData } from "../lib/types";

/** Off-season is decided off the clock: 9 December, winter in the north. */
const DECEMBER = Date.parse("2026-12-09T18:00:00Z");

const reads: { resort: ResortWithData | null; scores: () => Promise<Record<string, ResortScoreRow>> } = { resort: null, scores: async () => ({}) };

replaceModule("next/og", {
  ImageResponse: class {
    constructor(readonly element: ReactElement) {}
  },
});
replaceModule("./lib/supabase.ts", {
  getResortBySlug: async () => reads.resort,
  getLatestSnowpackDays: async () => ({ readAt: null, byResort: {} }),
  getLatestArchivedStill: async () => null,
  getLatestScoresIndex: () => reads.scores(),
});
const OgImage = loadRoute<{ params: Promise<{ slug: string }> }>("app/resorts/[slug]/opengraph-image.tsx");

function resort(over: Partial<ResortWithData> = {}): ResortWithData {
  return {
    id: "r",
    name: "Snowbird",
    slug: "snowbird",
    state: "UT",
    region: "Wasatch Range",
    lat: 40.58,
    cond_rating: "fair",
    cams: [],
    snow_report: { base_depth: 34, new_snow_24h: 0, source: "snotel", updated_at: "2026-12-09T12:00:00Z", conditions: "Bluebird||Expect clear bluebird skies today." },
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

/** The stored row scripts/score-sync.ts writes for INPUT, with its number and word pinned. */
function stored(score: number, rating: string, over: Partial<ScoreInput> = {}): ResortScoreRow {
  const { date, components, scoredBy } = computeScore({ ...INPUT, ...over });
  return JSON.parse(JSON.stringify({ resort_id: "r", date, score, rating, components, scored_by: scoredBy })) as ResortScoreRow;
}

/** The card's markup. */
async function card(): Promise<string> {
  const image = (await OgImage({ params: Promise.resolve({ slug: "snowbird" }) })) as { element: ReactElement };
  return renderToStaticMarkup(image.element);
}

/** The card's text nodes in order. */
function words(html: string): string[] {
  return [...html.matchAll(/>([^<]+)</g)].map((m) => m[1].replace(/&quot;/g, '"').trim()).filter(Boolean);
}

/** The footer row: from the verdict to the end of the card. */
function footer(html: string): string[] {
  const all = words(html);
  const name = all.findIndex((word) => /\bwebcams?\b/.test(word));
  assert.ok(name >= 0, "the subtitle moved: update this test");
  return all.slice(name + 1);
}

beforeEach((t) => {
  (t as unknown as import("node:test").TestContext).mock.timers.enable({ apis: ["Date"], now: DECEMBER });
  reads.resort = resort();
  reads.scores = async () => ({});
});

test("the share card leads with the Snow Score and the day it is from", async () => {
  // Two days older than the clock and the report (both Dec 9): the day printed is the score's own.
  reads.scores = async () => ({ r: stored(81, "great", { date: "2026-12-07" }) });
  const html = await card();
  assert.deepEqual(footer(html), ["SNOW SCORE · DEC 7", "81 GREAT", "BASE", "34\"", "TODAY", "Expect clear bluebird skies today."]);
  // Its one verdict: the conditions rating (Fair) is not on the card, and nothing is headed CONDITIONS.
  assert.doesNotMatch(words(html).join("\n"), /FAIR|CONDITIONS/);
  // The chip takes the score word's colour.
  assert.match(html, /color:#2ECC8F[^>]*>81 GREAT</);
});

test("stale telemetry and its score stay off the share card, while a current resort range survives", async () => {
  const row = resort();
  const snow = { ...row.snow_report!, observed_date: "2026-12-06", new_snow_24h: 5 };
  reads.resort = { ...row, snow_report: snow };
  reads.scores = async () => ({ r: stored(81, "great") });
  const stale = await card();
  assert.ok(words(stale).some((w) => w.includes("Snowbird")));
  assert.doesNotMatch(stale, /81 GREAT|FAIR|BASE|TODAY|Bluebird|SNOTEL station snow report/);
  reads.resort = { ...row, snow_report: { ...snow, official_depth: {
    minIn: 40, maxIn: 51, label: "Base", observedAt: "2026-12-09T14:00:00Z", url: "https://example.com/snow",
  } } };
  const refreshed = words(await card()).join(" ");
  assert.match(refreshed, /BASE · RESORT 40–51"/);
  assert.doesNotMatch(refreshed, /34"|5"|81 GREAT/);
});

test("a score that counted a closed mountain says so on a line of its own", async () => {
  for (const [value, line] of [["PRE_SEASON", "PRE-SEASON"], ["OFF_SEASON", "CLOSED FOR THE SEASON"]] as const) {
    reads.scores = async () => ({ r: stored(61, "good", { status: { value, source: "profile" } }) });
    assert.deepEqual(footer(await card()).slice(0, 3), ["SNOW SCORE · DEC 9", line, "61 GOOD"]);
  }
});

test("with no usable score the share card shows the captioned conditions rating, and an unreadable index is not an error", async (t) => {
  const logged = t.mock.method(console, "error", () => {});
  const noReport = stored(22, "poor", {
    depth: { baseDepthIn: null, pctOfNormal: null, source: "none" },
    recent: { newSnow7dIn: null, newSnow24hIn: null, newSnow48hIn: null, daysSinceSnow: null, source: "none" },
  });
  const indexes: Array<() => Promise<Record<string, ResortScoreRow>>> = [
    async () => ({}),
    async () => ({ r: noReport }),
    async () => ({ other: stored(81, "great") }),
    async () => {
      throw new Error("fetch failed");
    },
  ];
  for (const scores of indexes) {
    reads.scores = scores;
    const html = await card();
    // No date: the rating is today's snow report, which the subtitle dates.
    assert.deepEqual(footer(html).slice(0, 2), ["CONDITIONS", "FAIR"]);
    assert.doesNotMatch(words(html).join("\n"), /SNOW SCORE/);
    assert.match(html, /color:#F59E0B[^>]*>FAIR</);
  }
  assert.equal(logged.mock.callCount(), 1, "only the failed read is logged");
});

test("off-season the share card gives no verdict, whatever the score", async () => {
  reads.resort = resort({ lat: -32.8 });
  reads.scores = async () => ({ r: stored(37, "fair") });
  const html = await card();
  assert.deepEqual(footer(html).slice(0, 2), ["OFF-SEASON", "BASE"]);
  assert.doesNotMatch(words(html).join("\n"), /SNOW SCORE|CONDITIONS|FAIR|37/);
});

test("the share card for an unknown resort still draws", async () => {
  reads.resort = null;
  assert.ok(words(await card()).includes("LIVE CAMS"));
});

test("the narrative gives way to the wider score caption instead of leaving the card", async () => {
  reads.scores = async () => ({ r: stored(81, "great") });
  const html = await card();
  // next/og lays out with Yoga, where a column does not shrink unless it says so.
  assert.match(html, /<div style="[^"]*flex-shrink:1[^"]*"><div style="[^"]*">TODAY</);
});
