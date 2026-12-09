import { test } from "node:test";
import assert from "node:assert/strict";
import { MODEL_MARKER_PREFIX, isOffSeason, parseConditionsString, resortsToGeoJSON, seasonalDefaultViewState } from "./map-utils";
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
