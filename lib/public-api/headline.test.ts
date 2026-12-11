import { test } from "node:test";
import assert from "node:assert/strict";
import type { Cam, ConditionRating, ResortScoreRow, ResortWithData, SnowReport } from "@/lib/types";
import { headlineRating } from "@/lib/headline-rating";
import { toHeadlineScore } from "@/lib/headline-score-rows";
import { buildJsonSchemas, buildSchemaIndex } from "./json-schemas";
import { buildOpenApiDocument } from "./openapi";
import { serializeConditions } from "./conditions";
import { HeadlineSchema, HeadlineSystemSchema, PUBLIC_API_VERSION, ResortConditionsSchema, ResortLightSchema, ResortSchema, publicApiRegistry } from "./schema";
import { conditionsRatingOf, headlineFor, rankPowder, serializeHeadline, serializeResort, serializeResortLight, serializeResortList, serializeScoreLight } from "./serialize";
import { serializeSnowReportList } from "./score";

// `headline` is the one additive field of API 1.3.0: the rating peakcam.io
// leads with, decided by the helper the pages ask (lib/headline-rating.ts over
// lib/headline-score-rows.ts). These tests pin that it is the same decision,
// that it rides only where `score` does, and that `rating`, `snow.rating` and
// `score` keep the values they had before it existed.

const NOW = new Date("2026-12-09T18:00:00Z");

function report(over: Partial<SnowReport> = {}): SnowReport {
  return {
    id: "sr", resort_id: "id-snowbird", base_depth: 32, new_snow_24h: 0, new_snow_48h: 0, trails_open: null, trails_total: null, lifts_open: null, lifts_total: null,
    conditions: "Packed Powder||Firm and fast.", source: "snotel", updated_at: "2026-12-09T18:15:00Z", swe_in: 9, pct_of_normal: 108, trend_7d: "stable", outlook: "stable", auto_cond_rating: "fair", snowing_now: false,
    ...over,
  };
}

function cam(): Cam {
  return { id: "cam-1", resort_id: "id-snowbird", name: "Summit", elevation: null, embed_type: "image", embed_url: "https://example.com/cam.jpg", youtube_id: null, is_active: true, auto_disabled: false, consecutive_failures: 0, last_checked_at: "2026-12-09T17:00:00Z", created_at: "2026-01-01T00:00:00Z" } as Cam;
}

function resort(over: Partial<ResortWithData> = {}): ResortWithData {
  return {
    id: "id-snowbird", name: "Snowbird", slug: "snowbird", state: "UT", region: "Wasatch", country: "US", lat: 40.58, lng: -111.66, snotel_station_id: "766:UT:SNTL", cond_rating: "fair", is_active: true, website_url: null,
    snow_report: report(), cams: [cam()],
    ...over,
  } as ResortWithData;
}

const COMPONENTS = {
  depthVsNormal: { points: 25.2, max: 30, basis: "snowpack 108% of the station's 1991–2020 median for today (SNOTEL), base 32 in.", source: "snotel" },
  recentSnow7d: { points: 21, max: 25, basis: "18 in. of new snow in the last 7 days (SNOTEL)", source: "snotel" },
  forecast7d: { points: 12, max: 20, basis: "8 in. forecast over the next 7 days (median of 7 models, Open-Meteo)", source: "model" },
  snowQuality: { points: 12.8, max: 15, basis: "snow 2 days ago, 3-day high 27°F (SNOTEL)", source: "derived" },
  operatingStatus: { points: 10, max: 10, basis: "open (operator feed or confirmed date)", source: "operator" },
};

// Snowbird on 2026-12-09: conditions fair (no new snow today), Snow Score 81 great.
const ROW: ResortScoreRow = { resort_id: "id-snowbird", date: "2026-12-09", score: 81, rating: "great", components: COMPONENTS, scored_by: "algorithmic" };

/** A row the scorer wrote with no snow report on file: forecast and status points only. */
const NO_REPORT_ROW: ResortScoreRow = {
  ...ROW,
  score: 22,
  rating: "poor",
  components: {
    ...COMPONENTS,
    depthVsNormal: { points: 0, max: 30, basis: "no snow report", source: "none" },
    recentSnow7d: { points: 0, max: 25, basis: "no snow report", source: "none" },
    snowQuality: { points: 0, max: 15, basis: "no snow report", source: "none" },
  },
};

const UNRATED = { cond_rating: null as unknown as ConditionRating, snow_report: report({ auto_cond_rating: null }) };

test("a scored resort's headline is its Snow Score: the number, word and day `score` carries", () => {
  const doc = ResortSchema.parse(serializeResort(resort(), { now: NOW, score: ROW }));
  assert.deepEqual(doc.headline, { system: "snow_score", rating: "great", score: 81, date: "2026-12-09" });
  assert.deepEqual([doc.headline?.score, doc.headline?.rating, doc.headline?.date], [doc.score?.score, doc.score?.rating, doc.score?.date]);

  const row = ResortLightSchema.parse(serializeResortLight(resort(), { now: NOW, score: ROW }));
  assert.deepEqual(row.headline, doc.headline, "the list row and the resort document name the same verdict");
  assert.deepEqual(row.headline && { date: row.headline.date, score: row.headline.score, rating: row.headline.rating }, row.score);
  // The index form, keyed by resort id, gives the same answer as the single row.
  assert.deepEqual(serializeResortLight(resort(), { now: NOW, scores: { "id-snowbird": ROW } }).headline, doc.headline);
});

test("the fields that existed before keep their values beside it: rating and snow.rating stay the conditions rating", () => {
  const scored = serializeResort(resort(), { now: NOW, score: ROW });
  const unscored = serializeResort(resort(), { now: NOW, score: null });
  const bare = serializeResort(resort(), { now: NOW });
  // The conditions rating does not move when a score leads, when none exists, or when none was loaded.
  for (const doc of [scored, unscored, bare]) assert.equal(doc.snow?.rating, "fair");
  for (const options of [{ now: NOW, score: ROW }, { now: NOW, score: null }, { now: NOW }]) assert.equal(serializeResortLight(resort(), options).rating, "fair");
  // `score` is the object it was, with `cap` added in 1.4.0: the headline is a sibling key, never a rewrite of it.
  assert.deepEqual(serializeResortLight(resort(), { now: NOW, score: ROW }).score, serializeScoreLight(ROW));
  assert.deepEqual(scored.score && Object.keys(scored.score), ["date", "score", "rating", "tagline", "components", "cap", "scoredBy", "version"]);
  // Nothing removed or renamed: the 1.2.0 key sets, with `headline` added beside the score it repeats.
  assert.deepEqual(Object.keys(scored), ["slug", "name", "canonicalUrl", "apiUrl", "location", "profile", "snow", "season", "cams", "score", "headline", "websiteUrl", "attribution", "license", "updatedAt"]);
  assert.deepEqual(Object.keys(serializeResortLight(resort(), { now: NOW, score: ROW })), ["slug", "name", "canonicalUrl", "apiUrl", "location", "snow", "rating", "score", "headline", "seasonStatus", "operatingStatus", "camCount", "liveCamCount"]);
  // Without the key a scored document is, value for value, the one a caller got before it existed.
  const { headline, ...before } = scored;
  assert.ok(headline);
  assert.deepEqual(before, { ...serializeResort(resort(), { now: NOW }), score: scored.score });
});

test("no usable score: the conditions rating stands in, under its own name", () => {
  const doc = ResortSchema.parse(serializeResort(resort(), { now: NOW, score: null }));
  assert.equal(doc.score, null);
  assert.deepEqual(doc.headline, { system: "conditions", rating: "fair", score: null, date: null });
  const row = serializeResortLight(resort(), { now: NOW, scores: {} });
  assert.deepEqual(row.headline, { system: "conditions", rating: row.rating, score: null, date: null });
  // The fallback word is the one `rating` publishes: the report's own rating first, then the resort column.
  const drifted = resort({ cond_rating: "good", snow_report: report({ auto_cond_rating: "poor" }) });
  assert.equal(serializeResortLight(drifted, { now: NOW, score: null }).rating, "poor");
  assert.equal(serializeResortLight(drifted, { now: NOW, score: null }).headline?.rating, "poor");
  assert.equal(conditionsRatingOf(drifted), "poor");
  assert.equal(conditionsRatingOf(resort({ snow_report: null })), "fair");
});

test("a score written with no snow report does not lead: `score` is still served and the headline falls back", () => {
  // At most 30 points (forecast and status only): it would read "poor snow" when it means "no data".
  const doc = ResortSchema.parse(serializeResort(resort(), { now: NOW, score: NO_REPORT_ROW }));
  assert.equal(doc.score?.score, 22);
  assert.equal(doc.score?.rating, "poor");
  assert.deepEqual(doc.headline, { system: "conditions", rating: "fair", score: null, date: null });
});

test("neither a usable score nor a conditions rating: the key is there and null", () => {
  const doc = ResortSchema.parse(serializeResort(resort(UNRATED), { now: NOW, score: null }));
  assert.ok("headline" in doc);
  assert.equal(doc.headline, null);
  assert.equal(ResortLightSchema.parse(serializeResortLight(resort(UNRATED), { now: NOW, score: NO_REPORT_ROW })).headline, null);
});

test("the key is left off wherever `score` is: a caller that loaded no scores publishes no verdict", () => {
  // Emitting "conditions" here would tell every client the scores are missing when they were only not read.
  for (const doc of [serializeResort(resort(), { now: NOW }), serializeResortLight(resort(), { now: NOW })]) {
    assert.ok(!("score" in doc));
    assert.ok(!("headline" in doc));
  }
  const list = serializeResortList([resort()], { now: NOW });
  assert.ok(!("headline" in list.resorts[0]));
  assert.equal(headlineFor(resort(), { now: NOW }), undefined);
  assert.deepEqual(headlineFor(resort(), { now: NOW, score: null }), { system: "conditions", rating: "fair", score: null, date: null });
  // Lists and the snow-report table carry it on every row once the index is passed.
  const scores = { "id-snowbird": ROW };
  const other = resort({ id: "id-alta", slug: "alta", name: "Alta" });
  assert.deepEqual(serializeResortList([resort(), other], { now: NOW, scores }).resorts.map((r) => r.headline?.system), ["conditions", "snow_score"]);
  assert.deepEqual(serializeSnowReportList([resort(), other], { sort: "score" }, { now: NOW, scores }).resorts.map((r) => [r.slug, r.headline?.system]), [["snowbird", "snow_score"], ["alta", "conditions"]]);
  // A powder entry has a score and no conditions rating beside it, so nothing competes and no headline is added.
  assert.ok(!("headline" in rankPowder([resort({ snow_report: report({ new_snow_24h: 4 }) })], {}, { now: NOW, scores }).results[0]));
});

test("the API's headline is the site's verdict, row for row: one helper decides both", () => {
  const rows: Array<ResortScoreRow | null> = [
    ROW,
    NO_REPORT_ROW,
    null,
    { ...ROW, score: "61" as unknown as number, rating: null },
    { ...ROW, score: 140 },
    { ...ROW, score: -3, rating: "poor" },
    { ...ROW, score: null as unknown as number },
    { ...ROW, rating: "superb" as unknown as ConditionRating },
    { ...ROW, components: {} },
    { ...ROW, components: { ...COMPONENTS, operatingStatus: { points: 5, max: 10, basis: "pre-season (projected date)", source: "profile" } } },
  ];
  const resorts = [resort(), resort({ cond_rating: "great", snow_report: report({ auto_cond_rating: "great" }) }), resort(UNRATED), resort({ snow_report: null })];
  for (const r of resorts) {
    for (const row of rows) {
      const site = headlineRating({ cond_rating: conditionsRatingOf(r) }, row ? toHeadlineScore(row) : null);
      const api = serializeHeadline(r, row);
      const label = `${conditionsRatingOf(r)} / ${row ? `${row.score} ${row.rating}` : "no row"}`;
      if (!site) assert.equal(api, null, label);
      else if (site.kind === "score") assert.deepEqual(api, { system: "snow_score", rating: site.rating, score: site.score, date: site.date }, label);
      else assert.deepEqual(api, { system: "conditions", rating: site.rating, score: null, date: null }, label);
      if (api) HeadlineSchema.parse(api);
    }
  }
  // The clamp and the ladder are the score object's own: 140 reads 100, a row without a word gets one.
  assert.equal(serializeHeadline(resort(), rows[4])?.score, 100);
  assert.deepEqual(serializeHeadline(resort(), rows[3]), { system: "snow_score", rating: "good", score: 61, date: "2026-12-09" });
  // A status the score counted is not part of the wire object (the site captions it; the row carries `operatingStatus`).
  assert.deepEqual(Object.keys(serializeHeadline(resort(), rows[9]) ?? {}), ["system", "rating", "score", "date"]);
});

test("the conditions envelope carries the headline at its top level, never inside `data`", () => {
  const scored = ResortConditionsSchema.parse(serializeConditions(resort(), { now: NOW, score: ROW, observationStations: [] }));
  assert.deepEqual(scored.headline, { system: "snow_score", rating: "great", score: 81, date: "2026-12-09" });
  assert.ok(!("headline" in scored.data));
  assert.deepEqual(Object.keys(scored), ["schemaVersion", "schemaUrl", "slug", "name", "canonicalUrl", "apiUrl", "sentence", "headline", "meta", "data", "measuredNow", "attribution", "license"]);
  assert.equal(scored.schemaVersion, "1.0.0", "an additive top-level key does not move the contract version");
  const unscored = serializeConditions(resort(), { now: NOW, score: null, observationStations: [] });
  assert.deepEqual(unscored.headline, { system: "conditions", rating: "fair", score: null, date: null });
  const notLoaded = serializeConditions(resort(), { now: NOW, observationStations: [] });
  assert.ok(!("headline" in notLoaded));
  // The verdict it sits beside is unchanged by it: the same `data` with and without scores.
  assert.deepEqual(scored.data, notLoaded.data);
  assert.deepEqual(unscored.data, notLoaded.data);
});

test("the published schemas carry Headline and HeadlineSystem with their descriptions, and keep `headline` optional", () => {
  assert.equal(PUBLIC_API_VERSION, "1.4.0");
  const openapi = buildOpenApiDocument() as unknown as {
    info: { version: string };
    components: { schemas: Record<string, { description?: string; enum?: string[]; required?: string[]; properties?: Record<string, { description?: string; anyOf?: Array<{ $ref?: string; type?: string }> }> }> };
  };
  assert.equal(openapi.info.version, "1.4.0");
  const schemas = openapi.components.schemas;
  assert.deepEqual(schemas.HeadlineSystem.enum, ["snow_score", "conditions"]);
  assert.deepEqual(Object.keys(schemas.Headline.properties ?? {}), ["system", "rating", "score", "date"], "no label string and no sourceKind: the object repeats, it does not measure");
  assert.deepEqual(schemas.Headline.required, ["system", "rating", "score", "date"]);

  const files = buildJsonSchemas() as Record<string, { description?: string }>;
  const index = new Map(buildSchemaIndex().schemas.map((entry) => [entry.id, entry]));
  for (const [id, stem, schema] of [["Headline", "headline", HeadlineSchema], ["HeadlineSystem", "headline-system", HeadlineSystemSchema]] as const) {
    const registered = publicApiRegistry.get(schema)?.description ?? "";
    assert.ok(registered.length > 40, `${id} has a registry description`);
    assert.equal(schemas[id].description, registered, `${id}: components.schemas carries the description`);
    assert.equal(files[stem].description, registered, `${id}: /.well-known/schemas/${stem}.json carries the description`);
    assert.equal(index.get(id)?.description, registered, `${id}: the schema index carries the description`);
    assert.equal(index.get(id)?.file, `${stem}.json`);
  }
  for (const value of schemas.HeadlineSystem.enum ?? []) assert.ok(schemas.HeadlineSystem.description?.includes(`\`${value}\``), `\`${value}\` is not explained`);
  assert.match(schemas.Headline.description ?? "", /adds no measurement/);

  for (const id of ["Resort", "ResortLight", "ResortConditions"]) {
    const field = schemas[id].properties?.headline;
    assert.ok(field, `${id}.headline is documented`);
    assert.ok(!schemas[id].required?.includes("headline"), `${id}.headline is not required: an edge-cached body may predate it`);
    assert.ok(field.anyOf?.some((variant) => variant.$ref === "#/components/schemas/Headline"), `${id}.headline points at the Headline component`);
    assert.ok(field.anyOf?.some((variant) => variant.type === "null"), `${id}.headline may be null`);
    assert.match(field.description ?? "", /The rating peakcam\.io leads with for this resort/);
    assert.match(field.description ?? "", /else the conditions rating; null when the resort has neither/);
    // Off season the site shows a chip of its own; the field keeps the computed value, as `rating` always has.
    assert.match(field.description ?? "", /Always the computed value: during a resort's local warm half of the year the site shows an off-season chip in its place\./);
  }
  assert.match(schemas.ResortConditions.properties?.headline.description ?? "", /Carried beside `data`, never inside it: `data\.recommendableToday` does not read it\.$/);
  assert.ok(!("headline" in (schemas.ConditionsContract.properties ?? {})), "the keys of `data` are the versioned contract");
  assert.ok(!("headline" in (schemas.PowderEntry.properties ?? {})));
});
