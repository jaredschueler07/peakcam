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
//
// MapView loads MapLibre and cannot be rendered here, so its expressions are
// read from the source (lib/map-utils.test.ts covers the properties they
// read). The controls and the legend's key are rendered.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import MapControls from "../components/map/MapControls";
import MapLegend, { MapLegendKey } from "../components/map/MapLegend";
import { conditionColor } from "../lib/map-utils";
import { SCORE_RATING_LADDER } from "../lib/score";
import type { ConditionRating } from "../lib/types";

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
  assert.match(view, /resortsToGeoJSON\(resorts, undefined, headlineScores\)/);
  assert.match(view, /const basis = useMemo\(\(\) => headlineBasis\(headlineScores\), \[headlineScores\]\);/);
  assert.match(view, /<MapLegend metric=\{metric\} basis=\{basis\} unscoredPins=\{unscoredPins\} \/>/);
  assert.match(view, /<MapControls\s+metric=\{metric\}\s+onMetricChange=\{setMetric\}\s+basis=\{basis\}/);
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
  const rule = "A cluster takes the colour of the rating most of its resorts have.";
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
