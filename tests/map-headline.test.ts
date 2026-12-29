// The map shows the headline verdict (lib/headline-rating.ts): a resort's Snow
// Score, or its conditions rating when it has no usable score.
//
//  - Clusters are painted by the plurality of the headline rating in every
//    metric mode, and the legend has a key that says so and names the system.
//  - The third metric pill is "Snow Score": the pin prints the number on its
//    tier's colour; an unscored pin keeps the conditions colour and word.
//  - The map opens on Base Depth, as before.
//  - With no score index (the `headlineScores` prop absent or empty) every
//    surface is the conditions-rating map it was.
//  - The popup card and the phone sheet show the verdict through HeadlineBadge.
//
// MapView loads MapLibre and cannot be rendered here, so its expressions are
// read from the source (lib/map-utils.test.ts covers the properties they
// read). The controls, the legend's key, the popup and the sheet are rendered.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import MapBottomSheet from "../components/map/MapBottomSheet";
import MapControls from "../components/map/MapControls";
import MapLegend, { MapLegendKey } from "../components/map/MapLegend";
import MapPopupCard from "../components/map/MapPopupCard";
import type { HeadlineScoreIndex } from "../lib/headline-rating";
import { conditionColor } from "../lib/map-utils";
import { SCORE_RATING_LADDER } from "../lib/score";
import type { ConditionRating, ResortWithData } from "../lib/types";

const TIERS: ConditionRating[] = ["great", "good", "fair", "poor"];

/** Markup with the tags and attributes removed: what a reader sees. */
function visibleText(html: string): string {
  return html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

/** A source file without its comments. */
function code(file: string): string {
  return readFileSync(file, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
}

// ── MapView: what the pins and the clusters read ─────────────

test("clusters count the headline rating of their in-season resorts, one counter per tier", () => {
  const view = code("components/map/MapView.tsx");
  for (const tier of TIERS) {
    assert.ok(
      view.includes(`${tier}: ["+", ["case", ["all", ["!", ["get", "offSeason"]], ["==", ["get", "headlineRating"], "${tier}"]], 1, 0]],`),
      `the ${tier} counter does not read headlineRating`,
    );
  }
  // The fill is still the plurality ladder, ties to the better tier: great needs to match or beat each of the others, and so on down.
  assert.match(view, /\[">=", \["var", "g"\], \["var", "o"\]\],\s*\[">=", \["var", "g"\], \["var", "f"\]\],\s*\[">=", \["var", "g"\], \["var", "p"\]\]\], "#3c5a3a"/);
  assert.match(view, /\[">=", \["var", "o"\], \["var", "f"\]\],\s*\[">=", \["var", "o"\], \["var", "p"\]\]\], "#5a753c"/);
  assert.match(view, /\[">=", \["var", "f"\], \["var", "p"\]\], "#e2a740"/);
});

test("nothing the map paints reads the conditions rating directly", () => {
  // `condRating` stays on the feature (lib/map-utils.ts), but every expression
  // goes through `headlineRating`, which is the conditions rating only for a
  // resort with no usable score.
  const view = code("components/map/MapView.tsx");
  assert.doesNotMatch(view, /condRating/);
  assert.match(view, /"match", \["get", "headlineRating"\],\s*"great", "#3c5a3a", "good", "#5a753c", "fair", "#e2a740", "poor", "#a93f20",/);
  assert.match(view, /metric === "headline"\s*\? ratingColor/);
});

test("an off-season pin stays blank and bark whatever its score", () => {
  const view = code("components/map/MapView.tsx");
  assert.match(view, /return \["case", \["get", "offSeason"\], "", forMetric\];/);
  assert.match(view, /return \["case", \["get", "offSeason"\], OFF_SEASON_COLOR, byMetric\];/);
});

test("the map still opens on Base Depth, and the verdict is the third pill", () => {
  assert.match(code("components/map/MapView.tsx"), /useState<MapMetric>\("baseDepth"\)/);
  assert.match(code("components/map/MapControls.tsx"), /const METRICS: MapMetric\[\] = \["baseDepth", "snow24h", "headline"\];/);
});

test("MapView takes one optional score index and derives everything else from it", () => {
  const view = code("components/map/MapView.tsx");
  assert.match(view, /headlineScores\?: HeadlineScoreIndex;/);
  assert.match(view, /resortsToGeoJSON\(resorts, depthNow, headlineScores\)/);
  assert.match(view, /const basis = useMemo\(\(\) => headlineBasis\(headlineScores\), \[headlineScores\]\);/);
  assert.match(view, /<MapLegend metric=\{metric\} basis=\{basis\} unscoredPins=\{unscoredPins\} \/>/);
  assert.match(view, /<MapControls\s+metric=\{metric\}\s+onMetricChange=\{setMetric\}\s+basis=\{basis\}/);
  assert.match(view, /<MapPopupCard\s+resort=\{selectedResort\}\s+headlineScores=\{headlineScores\}/);
});

// ── MapControls: the pill's name ─────────────────────────────

function pills(basis?: "score" | "conditions"): string[] {
  const html = renderToStaticMarkup(
    createElement(MapControls, {
      metric: "baseDepth",
      onMetricChange() {},
      ...(basis ? { basis } : {}),
      weatherLayer: "off",
      onWeatherLayerChange() {},
      radarAvailable: false,
      inSeasonOnly: false,
      onToggleInSeason() {},
      variant: "fullpage",
    }),
  );
  const row = html.match(/<div class="flex bg-cream-50[^"]*">([\s\S]*?)<\/div>/);
  assert.ok(row, "the metric pill row moved: update this test");
  return [...row[1].matchAll(/<button\b[^>]*>([^<]*)<\/button>/g)].map((m) => m[1]);
}

test("the third pill reads Snow Score once any resort has one, and Conditions otherwise", () => {
  assert.deepEqual(pills("score"), ["Base Depth", "24h Snow", "Snow Score"]);
  assert.deepEqual(pills("conditions"), ["Base Depth", "24h Snow", "Conditions"]);
  // No basis handed in: the map before the page passes scores.
  assert.deepEqual(pills(), ["Base Depth", "24h Snow", "Conditions"]);
});

// ── MapLegend: the key ───────────────────────────────────────

const key = (props: Parameters<typeof MapLegendKey>[0]) => renderToStaticMarkup(createElement(MapLegendKey, props));

/** One `data-testid` block of the key, as text. */
function block(html: string, id: string): string | null {
  const at = html.indexOf(`data-testid="${id}"`);
  if (at < 0) return null;
  const start = html.lastIndexOf("<", at);
  const tag = html.slice(start + 1, html.indexOf(" ", start));
  // The blocks are not nested inside one another, and none holds its own tag name deeper than its rows: cut at the matching close.
  let depth = 0;
  const walk = new RegExp(`<(/?)${tag}\\b`, "g");
  walk.lastIndex = start;
  for (let m = walk.exec(html); m; m = walk.exec(html)) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) return visibleText(html.slice(start, m.index));
  }
  return visibleText(html.slice(start));
}

test("in the verdict mode the legend is headed Snow Score and gives each word its range", () => {
  const html = key({ metric: "headline", basis: "score" });
  const { great, good, fair } = SCORE_RATING_LADDER;
  // The ranges are literals in the component; this binds them to the ladder the score is cut at.
  assert.equal(
    block(html, "map-legend-ratings"),
    `Snow Score Great ${great}–100 Good ${good}–${great - 1} Fair ${fair}–${good - 1} Poor 0–${fair - 1} Off-season`,
  );
  assert.equal(block(html, "map-legend-ratings"), "Snow Score Great 75–100 Good 55–74 Fair 35–54 Poor 0–34 Off-season");
  assert.equal(block(html, "map-legend-unscored"), null);
});

test("with no scores the legend is the conditions-rating legend, with no ranges", () => {
  for (const html of [key({ metric: "headline", basis: "conditions" }), key({ metric: "headline" })]) {
    assert.equal(block(html, "map-legend-ratings"), "Conditions rating Great Good Fair Poor Off-season");
    assert.doesNotMatch(visibleText(html), /Snow Score|\d/);
  }
});

test("every mode has a cluster key that names the system and the rule", () => {
  const rule = "The number on a cluster is how many resorts it holds. Its color is their most common rating; a tie goes to the better one.";
  for (const metric of ["baseDepth", "snow24h"] as const) {
    // A ramp mode: the four rating colours are on the map only as clusters, so the key carries the swatches.
    const scored = key({ metric, basis: "score" });
    assert.equal(block(scored, "map-legend-clusters"), `Clusters · Snow Score Great Good Fair Poor ${rule}`);
    const clusters = scored.slice(scored.indexOf('data-testid="map-legend-clusters"'));
    assert.deepEqual([...clusters.matchAll(/background-color:(#[0-9a-f]{6})/g)].map((m) => m[1]), TIERS.map(conditionColor));

    const unscored = key({ metric, basis: "conditions" });
    assert.equal(block(unscored, "map-legend-clusters"), `Clusters · Conditions rating Great Good Fair Poor ${rule}`);
    assert.doesNotMatch(visibleText(unscored), /Snow Score/);
    // The ramp's own key is still there, model prefix included.
    assert.match(visibleText(scored), /^(Base depth|24h snow) 0″ \d+″\+ Off-season ~ model estimate Clusters/);
    assert.equal(block(scored, "map-legend-ratings"), null);
  }
  // The verdict mode: the swatches are right above, so the key is the name and the rule.
  assert.equal(block(key({ metric: "headline", basis: "score" }), "map-legend-clusters"), `Clusters · Snow Score ${rule}`);
  assert.equal(block(key({ metric: "headline", basis: "conditions" }), "map-legend-clusters"), `Clusters · Conditions rating ${rule}`);
});

test("the legend explains a pin that shows a word among pins that show numbers, in the verdict mode only", () => {
  const line = "A word in place of a number: no Snow Score yet, so the pin shows the conditions rating.";
  assert.equal(block(key({ metric: "headline", basis: "score", unscoredPins: true }), "map-legend-unscored"), line);
  assert.equal(block(key({ metric: "headline", basis: "score", unscoredPins: false }), "map-legend-unscored"), null);
  // A ramp pin prints a depth either way.
  assert.equal(block(key({ metric: "baseDepth", basis: "score", unscoredPins: true }), "map-legend-unscored"), null);
  // MapView raises the flag only on the score basis, for an in-season pin without a score.
  assert.match(
    code("components/map/MapView.tsx"),
    /basis === "score" && geojson\.features\.some\(\(f\) => !f\.properties\.offSeason && f\.properties\.snowScore == null\)/,
  );
});

test("the legend opens from a button and is closed at first", () => {
  const html = renderToStaticMarkup(createElement(MapLegend, { metric: "headline", basis: "score" }));
  assert.equal(visibleText(html), "Legend");
  assert.doesNotMatch(html, /map-legend-/);
});

// ── Popup card and phone sheet: the verdict ──────────────────

/** 9 December: in season north of the equator, off-season south of it (lib/map-utils.ts isOffSeason). */
const DECEMBER = Date.parse("2026-12-09T18:00:00Z");

function mapResort(over: Record<string, unknown> = {}): ResortWithData {
  return {
    id: "id-alta",
    slug: "alta",
    name: "Alta",
    state: "UT",
    country: "US",
    region: "Wasatch",
    lat: 40.59,
    lng: -111.64,
    cond_rating: "fair",
    cams: [],
    snow_report: { base_depth: 36, new_snow_24h: 4, new_snow_48h: 6, trails_open: null, trails_total: null, conditions: null, snowing_now: false, source: "snotel", updated_at: "2026-12-09T12:00:00Z" },
    ...over,
  } as unknown as ResortWithData;
}

const SURFACES = [
  {
    name: "popup",
    render: (resort: ResortWithData, headlineScores?: HeadlineScoreIndex) => renderToStaticMarkup(createElement(MapPopupCard, { resort, headlineScores })),
    /** The header: everything before the stat strip. */
    header: /^Alta Wasatch · UT (.*?) 36″ Station \(SNOTEL station snow depth\) /,
  },
  {
    name: "sheet",
    render: (resort: ResortWithData, headlineScores?: HeadlineScoreIndex) => renderToStaticMarkup(createElement(MapBottomSheet, { resort, headlineScores, onClose() {}, onViewResort() {} })),
    header: /^Alta Wasatch · UT (.*?) 36″ Station \(SNOTEL station snow depth\) /,
  },
];

function verdict(t: TestContext, surface: (typeof SURFACES)[number], resort: ResortWithData, headlineScores?: HeadlineScoreIndex) {
  t.mock.timers.enable({ apis: ["Date"], now: DECEMBER });
  const html = surface.render(resort, headlineScores);
  t.mock.timers.reset();
  const header = visibleText(html).match(surface.header);
  assert.ok(header, `${surface.name}: the header moved: ${visibleText(html)}`);
  const title = html.match(/<span class="[^"]*(?<![\w-])bg-(?:great|good|fair|poor)(?![\w/-])[^"]*" title="([^"]*)">/);
  return { html, text: header[1], system: html.match(/data-rating-system="(score|conditions)"/)?.[1] ?? null, title: title?.[1].replace(/&#x27;/g, "'") ?? null };
}

for (const surface of SURFACES) {
  test(`the map ${surface.name} leads with the Snow Score, captioned, and keeps the conditions rating in the tooltip`, (t) => {
    const scored = verdict(t, surface, mapResort(), { "id-alta": { date: "2026-12-09", score: 81, rating: "great" } });
    assert.equal(scored.text, "Snow Score 81 GREAT");
    assert.equal(scored.system, "score");
    // The conditions rating (Fair) is the lower word: no second line, no second chip.
    assert.doesNotMatch(visibleText(scored.html), /Conditions|FAIR|Fair/);
    assert.ok(scored.title?.startsWith("PeakCam Snow Score 81 of 100 (great), as of 2026-12-09. "), scored.title ?? "no chip");
    assert.ok(scored.title?.endsWith(" Conditions rating from today's snow report: Fair."), scored.title ?? "no chip");
    assert.equal(scored.html.match(/(?<![\w-])bg-(great|good|fair|poor)(?![\w/-])/g)?.length, 1, "one rating chip");
  });

  test(`the map ${surface.name} adds Conditions today only when that rating is ahead of the score, and the status the score counted`, (t) => {
    const storm = verdict(t, surface, mapResort({ cond_rating: "great" }), { "id-alta": { date: "2026-12-09", score: 44, rating: "fair" } });
    assert.equal(storm.text, "Snow Score 44 FAIR Conditions today: Great");
    assert.match(storm.html, /data-testid="conditions-today"/);

    const preSeason = verdict(t, surface, mapResort(), { "id-alta": { date: "2026-12-09", score: 87, rating: "great", status: "PRE_SEASON" } });
    assert.equal(preSeason.text, "Snow Score · Pre-season 87 GREAT");
  });

  test(`the map ${surface.name} falls back to the conditions rating, captioned Conditions, without a usable score`, (t) => {
    const others: HeadlineScoreIndex = { "id-snowbird": { date: "2026-12-09", score: 81, rating: "great" } };
    for (const headlineScores of [undefined, {}, others]) {
      const fallback = verdict(t, surface, mapResort(), headlineScores);
      assert.equal(fallback.text, "Conditions FAIR");
      assert.equal(fallback.system, "conditions");
      assert.ok(fallback.title?.startsWith("Conditions rating: Fair. "), fallback.title ?? "no chip");
      assert.doesNotMatch(visibleText(fallback.html), /Snow Score|\d+ (GREAT|GOOD|FAIR|POOR)/);
    }
  });

  test(`the map ${surface.name} shows Off-season in place of any verdict`, (t) => {
    // A Chilean resort in December, with a score row on file.
    const andes = mapResort({ lat: -33.35, lng: -70.25, cond_rating: "poor" });
    const off = verdict(t, surface, andes, { "id-alta": { date: "2026-12-09", score: 62, rating: "good", status: "OFF_SEASON" } });
    assert.equal(off.text, "Off-season");
    assert.equal(off.system, null);
    assert.doesNotMatch(visibleText(off.html), /Snow Score|Conditions|62|GOOD|POOR|Closed for the season/);
  });
}

test("the popup and the sheet draw their chip with the shared badge, not a palette of their own", () => {
  for (const file of ["components/map/MapPopupCard.tsx", "components/map/MapBottomSheet.tsx"]) {
    const source = code(file);
    assert.match(source, /<HeadlineBadge headline=\{headline\} conditionsRating=\{resort\.cond_rating\} \/>/, file);
    assert.match(source, /const headline = headlineRating\(resort, headlineScores\?\.\[resort\.id\]\);/, file);
    assert.doesNotMatch(source, /bg-(great|good|fair|poor)\b/, file);
    // The off-season branch comes first: the badge is never asked to render in the local summer.
    assert.match(source, /\{offSeason \? \([\s\S]*?Off-season[\s\S]*?\) : headline \? \(/, file);
  }
});

// ── /map: the page hands every surface the same index ────────

test("/map reads the scores once, fail soft, and hands the light index to the list, the map and the sheet", () => {
  const page = code("app/map/page.tsx");
  // loadHeadlineScores() catches its own failure: a score outage must not fail the page the way a resort outage does.
  assert.match(page, /const \[resorts, radarFrames, headlineScores\] = await Promise\.all\(\[\s*getAllResorts\(\{ observedDates: true \}\),\s*getRadarFrames\(\)\.catch\(\(\) => \[\]\),\s*loadHeadlineScores\(\),\s*\]\);/);
  assert.match(page, /\{mapListText\(r, now, headlineScores\)\}/);
  assert.match(page, /<FullPageMap resorts=\{resorts\} radarFrames=\{radarFrames\} headlineScores=\{headlineScores\} \/>/);
  // The raw rows (components jsonb, about 250 KB) never reach a client component.
  assert.doesNotMatch(page, /getLatestScoresIndex/);

  const wrapper = code("app/map/FullPageMap.tsx");
  assert.match(wrapper, /<MapView\b(?:(?!\/>)[\s\S])*\bheadlineScores=\{headlineScores\}/);
  assert.match(wrapper, /<MapBottomSheet\b(?:(?!\/>)[\s\S])*\bheadlineScores=\{headlineScores\}/);
});

test("the metric pills are tighter on a touch phone, where they share a row with the zoom buttons", () => {
  // Checked in a browser at 390 and 320 px; this keeps the two steps and the 44px target from being dropped by accident.
  const source = code("components/map/MapControls.tsx");
  assert.match(source, /min-h-11 pointer-coarse:px-4 max-\[420px\]:pointer-coarse:px-2 max-\[340px\]:pointer-coarse:px-1 /);
});
