import { test } from "node:test";
import assert from "node:assert/strict";
import type { HeadlineScoreIndex } from "./headline-rating";
import { MODEL_MARKER_PREFIX, isOffSeason, mapListText, metricLabel, metricValue, parseConditionsString, resortsToGeoJSON, seasonalDefaultViewState, type MapMetric } from "./map-utils";
import type { ResortWithData, SnowReportSource } from "./types";

test("isOffSeason and seasonalDefaultViewState use UTC months consistently across month boundaries", () => {
  // 2026-05-01T02:00:00Z is still Apr 30 20:00 MDT locally, but May 1 UTC.
  // UTC guarantees SSR and client browsers agree on the season flip.
  const mayBoundaryUtc = new Date("2026-05-01T02:00:00Z");
  assert.equal(isOffSeason(40, mayBoundaryUtc), true); // Northern hemisphere enters May off-season
  assert.equal(isOffSeason(-33, mayBoundaryUtc), false); // Southern hemisphere enters May ski season
  assert.equal(seasonalDefaultViewState(mayBoundaryUtc).latitude < 0, true);
});

test("parseConditionsString splits tags and narrative without ever leaking raw delimiters", () => {
  assert.deepEqual(parseConditionsString(null), { tags: [], narrative: "" });
  assert.deepEqual(parseConditionsString("Packed Powder"), { tags: [], narrative: "Packed Powder" });
  assert.deepEqual(parseConditionsString("Packed,Groomed||"), {
    tags: ["Packed", "Groomed"],
    narrative: "",
  });
  assert.deepEqual(parseConditionsString("Powder,Tree Run||10 in overnight"), {
    tags: ["Powder", "Tree Run"],
    narrative: "10 in overnight",
  });
});

test("resortsToGeoJSON flags the markers whose snow numbers are a weather-model estimate", () => {
  const resort = (slug: string, source: SnowReportSource | null) =>
    ({
      slug,
      name: slug,
      state: "BC",
      region: "Coast Mountains",
      lat: 54.5,
      lng: -128.9,
      cond_rating: "good",
      cams: [],
      snow_report: source ? { base_depth: 68, new_snow_24h: 10, new_snow_48h: 12, source, conditions: null } : null,
    }) as unknown as ResortWithData;
  const { features } = resortsToGeoJSON(
    [resort("model", "open_meteo"), resort("station", "snotel"), resort("manual", "manual"), resort("none", null)],
    new Date("2026-12-09T18:00:00Z"),
  );
  assert.deepEqual(
    features.map((f) => [f.properties.slug, f.properties.modelEstimate]),
    [["model", true], ["station", false], ["manual", false], ["none", false]],
  );
  // The numbers themselves are untouched: the flag only tells the marker to print the prefix.
  assert.equal(features[0].properties.baseDepth, 68);
  assert.equal(features[0].properties.snow24h, 10);
  assert.equal(MODEL_MARKER_PREFIX, "~");
});

// ── The headline verdict on the map ──────────────────────────

const DECEMBER = new Date("2026-12-09T18:00:00Z");

function mapResort(id: string, over: Record<string, unknown> = {}): ResortWithData {
  return { id, slug: id, name: id, state: "UT", region: "Wasatch", lat: 40.6, lng: -111.6, cond_rating: "fair", cams: [], snow_report: null, ...over } as unknown as ResortWithData;
}

test("resortsToGeoJSON gives each marker its headline rating, and the Snow Score when that is the verdict", () => {
  const resorts = [
    mapResort("scored"),
    mapResort("unscored", { cond_rating: "good" }),
    // Storm morning: the conditions rating is ahead of the week-scale score. The score still leads.
    mapResort("storm", { cond_rating: "great" }),
    // A Chilean resort in December keeps its computed verdict; `offSeason` is what the paint checks first.
    mapResort("andes", { lat: -33.4, cond_rating: "poor" }),
    // A row the helper cannot use (no finite number) is not a verdict.
    mapResort("broken"),
  ];
  const scores: HeadlineScoreIndex = {
    scored: { date: "2026-12-09", score: 81, rating: "great" },
    storm: { date: "2026-12-09", score: 44, rating: "fair" },
    andes: { date: "2026-12-09", score: 62, rating: "good", status: "OFF_SEASON" },
    broken: { date: "2026-12-09", score: Number.NaN, rating: "great" },
  };
  const rows = (index?: HeadlineScoreIndex | null) =>
    resortsToGeoJSON(resorts, DECEMBER, index).features.map(({ properties: p }) => [p.slug, p.condRating, p.headlineRating, p.snowScore, p.offSeason]);

  assert.deepEqual(rows(scores), [
    ["scored", "fair", "great", 81, false],
    ["unscored", "good", "good", null, false],
    ["storm", "great", "fair", 44, false],
    ["andes", "poor", "good", 62, true],
    ["broken", "fair", "fair", null, false],
  ]);

  // No index, or an empty one: every verdict is the conditions rating, which is what the map painted before.
  for (const none of [undefined, null, {}]) {
    for (const [slug, condRating, headline, snowScore] of rows(none)) {
      assert.equal(headline, condRating, `${slug} headline`);
      assert.equal(snowScore, null, `${slug} score`);
    }
  }
});

test("the verdict pill is named for the system the map's verdicts come from", () => {
  assert.equal(metricLabel("headline", "score"), "Snow Score");
  assert.equal(metricLabel("headline", "conditions"), "Conditions");
  // The two snow metrics are the same whichever rating leads.
  for (const basis of ["score", "conditions"] as const) {
    assert.deepEqual((["baseDepth", "snow24h"] as MapMetric[]).map((metric) => metricLabel(metric, basis)), ["Base Depth", "24h Snow"]);
  }

  const [scored, unscored] = resortsToGeoJSON([mapResort("scored"), mapResort("unscored")], DECEMBER, { scored: { score: 81, rating: "great" } }).features;
  assert.equal(metricValue(scored.properties, "headline"), "81");
  assert.equal(metricValue(unscored.properties, "headline"), "Fair");
});

test("the screen-reader list says what the pin and the popup show", () => {
  const snow = (over: Record<string, unknown> = {}) => ({ snow_report: { base_depth: 31, new_snow_24h: 0, source: "snotel", ...over } });
  const score = (over: Partial<HeadlineScoreIndex[string]> = {}): HeadlineScoreIndex => ({ alta: { date: "2026-12-09", score: 72, rating: "good", ...over } });
  const text = (resort: ResortWithData, scores?: HeadlineScoreIndex | null) => mapListText(resort, DECEMBER, scores);

  assert.equal(text(mapResort("alta", snow()), score()), "Snow Score 72 of 100, good. 31 inch base.");
  assert.equal(text(mapResort("alta", snow({ source: "open_meteo" })), score()), "Snow Score 72 of 100, good. 31 inch base (model estimate).");
  assert.equal(text(mapResort("alta"), score()), "Snow Score 72 of 100, good.");
  // A score of 0 is a score.
  assert.equal(text(mapResort("alta"), score({ score: 0, rating: "poor" })), "Snow Score 0 of 100, poor.");
  // HeadlineBadge's two additions: the status the score counted, and the conditions rating only when it is ahead.
  assert.equal(text(mapResort("alta", snow()), score({ score: 87, rating: "great", status: "PRE_SEASON" })), "Snow Score 87 of 100, great, pre-season. 31 inch base.");
  assert.equal(text(mapResort("alta", { ...snow(), cond_rating: "great" }), score({ score: 44, rating: "fair" })), "Snow Score 44 of 100, fair. Conditions today: Great. 31 inch base.");

  // No usable score: the sentence the list had before, whatever the reason.
  const absent: (HeadlineScoreIndex | null | undefined)[] = [undefined, null, {}, { other: { score: 81, rating: "great" } }];
  for (const none of absent) {
    assert.equal(text(mapResort("alta", snow()), none), "fair conditions, 31 inch base.");
    assert.equal(text(mapResort("alta", snow({ source: "open_meteo" })), none), "fair conditions, 31 inch base (model estimate).");
    assert.equal(text(mapResort("alta"), none), "fair conditions.");
  }

  // Off-season wins over any verdict.
  assert.equal(text(mapResort("alta", { ...snow(), lat: -33.4 }), score({ status: "OFF_SEASON" })), "Off-season.");
});

test("resortsToGeoJSON and mapListText hide nonpositive model base depth and invalid values while keeping station zero", () => {
  const resorts = [
    mapResort("model-zero", { snow_report: { base_depth: 0, new_snow_24h: 2, new_snow_48h: 4, source: "open_meteo", conditions: null } }),
    mapResort("model-neg", { snow_report: { base_depth: -2, new_snow_24h: 2, new_snow_48h: 4, source: "open_meteo", conditions: null } }),
    mapResort("station-zero", { snow_report: { base_depth: 0, new_snow_24h: 0, new_snow_48h: 0, source: "snotel", conditions: null } }),
    mapResort("station-nan", { snow_report: { base_depth: Number.NaN, new_snow_24h: 0, new_snow_48h: 0, source: "snotel", conditions: null } }),
  ];
  const { features } = resortsToGeoJSON(resorts, DECEMBER);
  assert.deepEqual(
    features.map((f) => [f.properties.slug, f.properties.baseDepth]),
    [
      ["model-zero", null],
      ["model-neg", null],
      ["station-zero", 0],
      ["station-nan", null],
    ],
  );
  assert.equal(mapListText(resorts[0], DECEMBER), "fair conditions.");
  assert.equal(mapListText(resorts[1], DECEMBER), "fair conditions.");
  assert.equal(mapListText(resorts[2], DECEMBER), "fair conditions, 0 inch base.");
  assert.equal(mapListText(resorts[3], DECEMBER), "fair conditions.");
});

test("depth pins show the complete operator range independent of the snowfall model", () => {
  const resort = { name: "Bear Mountain", slug: "bear-mountain", cams: [], lat: 34, lng: -116,
    cond_rating: "good", snow_report: { source: "open_meteo", base_depth: null, new_snow_24h: 1,
      official_depth: { minIn: 12, maxIn: 18, observedAt: "2026-12-29T16:12:25Z", label: "Base", url: "https://example.com/mountain" } },
  } as unknown as ResortWithData;
  const now = new Date("2026-12-29T20:00:00Z");
  const props = resortsToGeoJSON([resort], now).features[0].properties;
  assert.equal(props.modelEstimate, true);
  assert.equal(props.baseEstimated, false);
  assert.equal(props.baseDepth, 12);
  assert.equal(metricValue(props, "baseDepth"), "12–18″");
  assert.match(mapListText(resort, now), /12–18 inch base \(resort-reported\)/);
});
