import { test } from "node:test";
import assert from "node:assert/strict";
import type { Cam, OperatorStatusRow, ResortWithData, SnowReport } from "@/lib/types";
import type { OfficialDepth } from "@/lib/depth/public";
import type { ResortOpening } from "@/lib/openings";
import { PCT_OF_NORMAL_STATUSES, SNOW_PCT_OF_NORMAL_STATUSES, pctOfNormalStatus } from "@/lib/resort-copy";
import {
  CamListSchema,
  TimelapseListSchema,
  PowderListSchema,
  ResortListSchema,
  ResortSchema,
  ResortLightSchema,
} from "./schema";
import {
  camLive,
  clampPctOfNormal,
  conditionsTags,
  rankPowder,
  serializeCam,
  serializeCams,
  serializeResort,
  serializeResortLight,
  serializeTimelapses,
  serializeResortList,
  serializeSeason,
  toIsoInstant,
} from "./serialize";
import {
  PUBLIC_API_ATTRIBUTION,
  PUBLIC_API_LICENSE_URL,
  publicApiHeaders,
  publicCatalogJson,
  publicError,
  publicJson,
  publicOptions,
  withPublicHeaders,
} from "./headers";
import { buildOpenApiDocument } from "./openapi";

// ── Fixtures ─────────────────────────────────────────────────

const NOW = new Date("2026-12-20T18:00:00Z"); // 10:00 Pacific, 2026-12-20

let seq = 0;

function report(over: Partial<SnowReport> & { official_depth?: OfficialDepth | null } = {}): SnowReport & { official_depth?: OfficialDepth | null } {
  return {
    id: `sr-${++seq}`,
    resort_id: "r",
    base_depth: 42,
    new_snow_24h: 6,
    new_snow_48h: 11,
    trails_open: null,
    trails_total: null,
    lifts_open: null,
    lifts_total: null,
    conditions: "powder,fresh||Expect clear skies today.",
    source: "snotel",
    updated_at: "2026-12-20 12:00:00+00",
    swe_in: 9.5,
    pct_of_normal: 118,
    trend_7d: "rising",
    outlook: "more_snow",
    auto_cond_rating: "great",
    snowing_now: false,
    ...over,
  };
}

function cam(over: Partial<Cam> = {}): Cam {
  const id = `cam-${++seq}`;
  return {
    id,
    resort_id: "r",
    name: "Summit",
    elevation: "11,000 ft",
    embed_type: "image",
    embed_url: "https://cams.example.com/summit.jpg",
    youtube_id: null,
    is_active: true,
    consecutive_failures: 0,
    auto_disabled: false,
    last_checked_at: "2026-12-20T11:00:00Z",
    created_at: "2026-01-01T00:00:00Z",
    ...over,
  };
}

function resort(over: Partial<ResortWithData> = {}): ResortWithData {
  const slug = over.slug ?? `resort-${++seq}`;
  return {
    id: over.id ?? `id-${slug}`,
    name: "Vail Mountain",
    slug,
    state: "CO",
    country: "US",
    region: "Colorado Rockies",
    lat: 39.6433,
    lng: -106.3781,
    website_url: "https://www.vail.com",
    cam_page_url: null,
    cond_rating: "good",
    snotel_station_id: "842:CO:SNTL",
    x_url: null,
    facebook_url: null,
    instagram_url: null,
    is_active: true,
    created_at: "2026-01-01T00:00:00Z",
    snow_report: report(),
    cams: [cam()],
    ...over,
  };
}

function opening(over: Partial<ResortOpening> = {}): ResortOpening {
  return {
    id: "o",
    resort_id: "r",
    season: "2026-27",
    projected_open: null,
    confirmed_open: null,
    closing_date: null,
    source_url: "https://example.com/opening",
    notes: null,
    updated_at: "2026-10-01T00:00:00Z",
    ...over,
  };
}

// ── Shapes ───────────────────────────────────────────────────

test("serializeResort output parses against the published schema", () => {
  const doc = serializeResort(resort(), { now: NOW, opening: opening({ confirmed_open: "2026-11-13" }), elevation: { baseFt: 8120 } });
  const parsed = ResortSchema.parse(doc);
  assert.equal(parsed.slug, doc.slug);
  assert.equal(parsed.canonicalUrl, `https://www.peakcam.io/resorts/${doc.slug}`);
  assert.equal(parsed.apiUrl, `https://www.peakcam.io/api/v1/resorts/${doc.slug}`);
  assert.equal(parsed.location.baseElevationFt, 8120);
  assert.equal(parsed.location.lon, -106.3781);
  assert.equal(parsed.attribution, PUBLIC_API_ATTRIBUTION);
  assert.equal(parsed.license, PUBLIC_API_LICENSE_URL);
  assert.equal(parsed.websiteUrl, "https://www.vail.com");
});

test("light row, cam list and powder list all parse", () => {
  const r = resort();
  ResortLightSchema.parse(serializeResortLight(r, { now: NOW }));
  CamListSchema.parse(serializeCams(r, { now: NOW }));
  ResortListSchema.parse(serializeResortList([r, resort({ name: "Alta" })], { now: NOW }));
  PowderListSchema.parse(rankPowder([r], {}, { now: NOW }));
});

test("a resort with no report has snow: null and an updatedAt from its cams", () => {
  const doc = serializeResort(resort({ snow_report: null }), { now: NOW });
  assert.equal(doc.snow, null);
  assert.equal(doc.updatedAt, "2026-12-20T11:00:00.000Z");
  ResortSchema.parse(doc);
});

test("a custom base URL rewrites every absolute URL", () => {
  const doc = serializeResort(resort({ slug: "alta" }), { now: NOW, baseUrl: "http://localhost:3200" });
  assert.equal(doc.canonicalUrl, "http://localhost:3200/resorts/alta");
  assert.equal(doc.apiUrl, "http://localhost:3200/api/v1/resorts/alta");
  assert.equal(doc.cams[0].pageUrl, "http://localhost:3200/resorts/alta");
});

// ── Provenance per field ─────────────────────────────────────

test("every snow field carries the report's source, instant and (for SNOTEL) the station", () => {
  const doc = serializeResort(resort(), { now: NOW });
  const snow = doc.snow!;
  for (const key of ["baseDepth", "newSnow24h", "newSnow48h", "swe", "pctOfNormal"] as const) {
    assert.equal(snow[key].source, "snotel", key);
    assert.equal(snow[key].measuredAt, "2026-12-20T12:00:00.000Z", key);
    assert.deepEqual(snow[key].station, { id: "842:CO:SNTL", name: "Vail Mountain", elevationFt: 10290 }, key);
  }
  assert.equal(snow.baseDepth.unit, "in");
  assert.equal(snow.pctOfNormal.unit, "percent");
  assert.equal(snow.trend7d.value, "rising");
  assert.equal(snow.trend7d.station?.id, "842:CO:SNTL");
  assert.equal(snow.source, "snotel");
  assert.equal(snow.reportedAt, "2026-12-20T12:00:00.000Z");
});

test("a model-estimate resort says open_meteo on every field and names no station", () => {
  const r = resort({ snotel_station_id: null, snow_report: report({ source: "open_meteo", pct_of_normal: null }) });
  const snow = serializeResort(r, { now: NOW }).snow!;
  for (const key of ["baseDepth", "newSnow24h", "newSnow48h", "swe", "pctOfNormal"] as const) {
    assert.equal(snow[key].source, "open_meteo", key);
    assert.equal("station" in snow[key], false, key);
  }
  assert.equal(snow.trend7d.station, undefined);
});

// audit #4: measuredAt / reportedAt are the sync's write time. The reading's
// own day rides on the report as observed_date (lib/provenance.ts) and is
// served as observedAt; fetchedAt names the write time for what it is.
test("observedAt is the station reading's day and fetchedAt the sync instant, on every field, the trend, the report, the light row and powder", () => {
  const AT = "2026-12-20T12:00:00.000Z";
  const DAY = "2026-12-19T23:59:59.000Z";
  const r = resort({ snow_report: report({ observed_date: "2026-12-19" }) });
  const doc = serializeResort(r, { now: NOW });
  const snow = doc.snow!;
  for (const key of ["baseDepth", "newSnow24h", "newSnow48h", "swe", "pctOfNormal"] as const) {
    assert.equal(snow[key].measuredAt, AT, `${key}.measuredAt keeps its value`);
    assert.equal(snow[key].fetchedAt, AT, `${key}.fetchedAt`);
    assert.equal(snow[key].observedAt, DAY, `${key}.observedAt`);
  }
  assert.deepEqual([snow.trend7d.measuredAt, snow.trend7d.fetchedAt, snow.trend7d.observedAt], [AT, AT, DAY]);
  assert.equal(snow.reportedAt, AT);
  assert.equal(snow.observedAt, DAY);
  const light = serializeResortLight(r, { now: NOW }).snow!;
  assert.deepEqual([light.measuredAt, light.fetchedAt, light.observedAt], [AT, AT, DAY]);
  const powder = rankPowder([r], {}, { now: NOW }).results[0];
  assert.deepEqual([powder.newSnow24h.fetchedAt, powder.newSnow24h.observedAt, powder.baseDepth.observedAt], [AT, DAY, DAY]);
  ResortSchema.parse(doc);
  ResortLightSchema.parse(serializeResortLight(r, { now: NOW }));
});

test("a model estimate observes nothing, and a station report whose day is not known says null: the keys are always present", () => {
  const AT = "2026-12-20T12:00:00.000Z";
  // Even a stray day on a model row is not served: nothing was measured.
  const model = resort({ snotel_station_id: null, snow_report: report({ source: "open_meteo", pct_of_normal: null, observed_date: "2026-12-19" }) });
  const unknown = resort();
  for (const r of [model, unknown]) {
    const snow = serializeResort(r, { now: NOW }).snow!;
    for (const key of ["baseDepth", "newSnow24h", "newSnow48h", "swe", "pctOfNormal"] as const) {
      assert.equal(snow[key].observedAt, null, key);
      assert.equal(snow[key].fetchedAt, AT, key);
      assert.ok("observedAt" in snow[key] && "fetchedAt" in snow[key], key);
    }
    assert.equal(snow.trend7d.observedAt, null);
    assert.equal(snow.observedAt, null);
    assert.ok("observedAt" in snow);
    const light = serializeResortLight(r, { now: NOW }).snow!;
    assert.equal(light.observedAt, null);
    assert.equal(light.fetchedAt, AT);
  }
});

test("the published schemas document measuredAt as the fetch time and keep the additive time fields out of `required`", () => {
  const doc = buildOpenApiDocument() as { info: { version: string }; components: { schemas: Record<string, { required?: string[]; properties: Record<string, { description?: string; properties?: Record<string, { description?: string }>; anyOf?: Array<{ required?: string[]; properties?: Record<string, { description?: string }> }> }> }> } };
  assert.equal(doc.info.version, "1.5.0");
  for (const id of ["Measurement", "TrendMeasurement"]) {
    const schema = doc.components.schemas[id];
    assert.ok(schema.required?.includes("measuredAt"), `${id} still requires measuredAt`);
    for (const added of ["fetchedAt", "observedAt"]) {
      assert.ok(added in schema.properties, `${id}.${added} is documented`);
      assert.ok(!schema.required?.includes(added), `${id}.${added} is not required: an edge-cached body may predate it`);
    }
    assert.match(schema.properties.measuredAt.description ?? "", /Not the sensor's reading time/);
    assert.match(schema.properties.observedAt.description ?? "", /Null for model estimates/);
  }
  const snow = doc.components.schemas.Snow;
  assert.ok("observedAt" in snow.properties && !snow.required?.includes("observedAt"));
  assert.match(snow.properties.reportedAt.description ?? "", /written by the sync/);
  // The list row's snow object is nested (`snow: {...} | null`), so its additive fields are checked on that
  // object's own `required`. (This used to read ResortLight.required, the row's top level, which can never
  // name a field of `snow`: the assertion could not fail.)
  const lightSnow = doc.components.schemas.ResortLight.properties.snow.anyOf?.find((variant) => variant.properties);
  assert.ok(lightSnow?.properties && lightSnow.required, "ResortLight.snow is an object schema with its own required list");
  assert.ok(lightSnow.required.includes("measuredAt"), "ResortLight.snow still requires measuredAt");
  for (const added of ["fetchedAt", "observedAt", "sourceKind"]) {
    assert.ok(added in lightSnow.properties, `ResortLight.snow.${added} is documented`);
    assert.ok(!lightSnow.required.includes(added), `ResortLight.snow.${added} is not required: an edge-cached body may predate it`);
  }
});

// audit #5: `source` names the feed and differs by object (open_meteo on the
// snow report, model on a score component). `sourceKind` is the one word a
// client can compare across them.
test("sourceKind is the shared word: station for a SNOTEL report, model for Open-Meteo, on every field, the trend, the report, the light row and powder", () => {
  const cases: Array<[ResortWithData, string, string]> = [
    [resort(), "snotel", "station"],
    [resort({ snotel_station_id: null, snow_report: report({ source: "open_meteo", pct_of_normal: null }) }), "open_meteo", "model"],
    [resort({ snow_report: report({ source: "resort" }) }), "resort", "operator"],
    [resort({ snow_report: report({ source: "pipeline" }) }), "pipeline", "derived"],
    // A SNOTEL-labelled report on a resort with no station is not a station reading (the same split the score and the contract make).
    [resort({ snotel_station_id: null }), "snotel", "derived"],
  ];
  for (const [r, source, kind] of cases) {
    const snow = serializeResort(r, { now: NOW }).snow!;
    for (const key of ["baseDepth", "newSnow24h", "newSnow48h", "swe", "pctOfNormal"] as const) {
      assert.equal(snow[key].source, source, `${source} ${key}.source is not remapped`);
      assert.equal(snow[key].sourceKind, kind, `${source} ${key}.sourceKind`);
    }
    assert.equal(snow.trend7d.sourceKind, kind);
    assert.deepEqual([snow.source, snow.sourceKind], [source, kind]);
    assert.equal(serializeResortLight(r, { now: NOW }).snow!.sourceKind, kind);
    assert.equal(rankPowder([r], {}, { now: NOW }).results[0].newSnow24h.sourceKind, kind);
    ResortSchema.parse(serializeResort(r, { now: NOW }));
  }
  // A source the API does not document is served as null on both.
  const odd = serializeResort(resort({ snow_report: report({ source: "mystery" as SnowReport["source"] }) }), { now: NOW }).snow!;
  assert.deepEqual([odd.source, odd.sourceKind, odd.baseDepth.sourceKind], [null, null, null]);
});

test("the published schemas register SourceKind once and keep sourceKind out of `required`", () => {
  const doc = buildOpenApiDocument() as { components: { schemas: Record<string, { enum?: string[]; required?: string[]; properties?: Record<string, unknown> }> } };
  assert.deepEqual(doc.components.schemas.SourceKind.enum, ["station", "model", "operator", "derived", "profile"]);
  for (const id of ["Measurement", "TrendMeasurement", "Snow", "ScoreComponent", "LeaderboardEntry"]) {
    const schema = doc.components.schemas[id];
    assert.ok(schema.properties && "sourceKind" in schema.properties, `${id}.sourceKind is documented`);
    assert.ok(!schema.required?.includes("sourceKind"), `${id}.sourceKind is not required`);
  }
  // The feed enums are unchanged: nothing was renamed or remapped.
  assert.deepEqual(doc.components.schemas.MeasurementSource.enum, ["snotel", "open_meteo", "pipeline", "manual", "resort"]);
  assert.deepEqual(doc.components.schemas.ScoreSource.enum, ["snotel", "model", "operator", "profile", "derived", "none"]);
});

test("stations[].source is documented with the network ids the API really serves", () => {
  const doc = buildOpenApiDocument() as { components: { schemas: Record<string, { enum?: string[]; properties?: Record<string, { description?: string }> }> } };
  const description = doc.components.schemas.ObservationStation.properties?.source.description ?? "";
  // The same words as measuredNow[].source (StationSource), not provider names the column never holds.
  for (const id of doc.components.schemas.StationSource.enum ?? []) assert.ok(description.includes(`\`${id}\``), `names ${id}`);
  assert.doesNotMatch(description, /nrcs|udot/);
});

test("an unknown station id still gets an id with null name/elevation", () => {
  const snow = serializeResort(resort({ snotel_station_id: "999:ZZ:SNTL" }), { now: NOW }).snow!;
  assert.deepEqual(snow.baseDepth.station, { id: "999:ZZ:SNTL", name: null, elevationFt: null });
});

test("tags and narrative are split out of the overloaded conditions string", () => {
  const snow = serializeResort(resort(), { now: NOW }).snow!;
  assert.deepEqual(snow.tags, ["powder", "fresh"]);
  assert.equal(snow.narrative, "Expect clear skies today.");
  assert.deepEqual(conditionsTags("powder, groomed"), ["powder", "groomed"]);
  assert.deepEqual(conditionsTags(null), []);
  assert.equal(serializeResort(resort({ snow_report: report({ conditions: "powder" }) }), { now: NOW }).snow!.narrative, null);
});

test("rating prefers the engine's auto rating and falls back to the resort column", () => {
  assert.equal(serializeResort(resort(), { now: NOW }).snow!.rating, "great");
  assert.equal(serializeResort(resort({ snow_report: report({ auto_cond_rating: null }) }), { now: NOW }).snow!.rating, "good");
});

test("timestamps are normalised to ISO-8601 UTC", () => {
  assert.equal(toIsoInstant("2026-12-20 12:00:00+00"), "2026-12-20T12:00:00.000Z");
  assert.equal(toIsoInstant("2026-12-20T05:00:00-07:00"), "2026-12-20T12:00:00.000Z");
  assert.equal(toIsoInstant("not a date"), null);
  assert.equal(toIsoInstant(null), null);
});

// ── Percent of normal ────────────────────────────────────────

test("pctOfNormal is clamped to the 10–300 band and suppressed under 2 in of SWE or without a station", () => {
  assert.equal(clampPctOfNormal(118, 9.5, true), 118);
  assert.equal(clampPctOfNormal(10, 9.5, true), 10);
  assert.equal(clampPctOfNormal(300, 9.5, true), 300);
  assert.equal(clampPctOfNormal(9, 9.5, true), null);
  assert.equal(clampPctOfNormal(301, 9.5, true), null);
  assert.equal(clampPctOfNormal(118, 1.9, true), null);
  assert.equal(clampPctOfNormal(118, null, true), null);
  assert.equal(clampPctOfNormal(118, 9.5, false), null);
  assert.equal(clampPctOfNormal(null, 9.5, true), null);

  const early = serializeResort(resort({ snow_report: report({ pct_of_normal: 450, swe_in: 0.4 }) }), { now: NOW }).snow!;
  assert.equal(early.pctOfNormal.value, null);
  assert.equal(early.pctOfNormal.source, "snotel", "provenance survives suppression");
});

test("snow.pctOfNormalStatus says why the percentage is or is not there (audit #6b)", () => {
  const snowOf = (r: ResortWithData) => serializeResort(r, { now: NOW }).snow!;
  // The default fixture: a station at 118% on 9.5 in of SWE.
  const published = snowOf(resort());
  assert.equal(published.pctOfNormal.value, 118);
  assert.equal(published.pctOfNormalStatus, "published");
  // A weather-model report.
  const model = snowOf(resort({ snotel_station_id: null, snow_report: report({ source: "open_meteo", swe_in: null, pct_of_normal: null }) }));
  assert.equal(model.pctOfNormal.value, null);
  assert.equal(model.pctOfNormalStatus, "no_station");
  // Copper Mountain on the capture day: a stored 41% on 1.8 in of SWE, withheld.
  const early = snowOf(resort({ snow_report: report({ swe_in: 1.8, pct_of_normal: 41 }) }));
  assert.equal(early.pctOfNormal.value, null);
  assert.equal(early.pctOfNormalStatus, "withheld_low_swe");
  assert.equal(early.pctOfNormal.source, "snotel", "provenance survives withholding");
  // A station too new for a 1991–2020 median: SWE, but no percentage was ever stored.
  const noNormal = snowOf(resort({ snow_report: report({ pct_of_normal: null }) }));
  assert.equal(noNormal.pctOfNormal.value, null);
  assert.equal(noNormal.pctOfNormalStatus, "no_normal");
  // A SCAN site that reports depth but no SWE.
  assert.equal(snowOf(resort({ snow_report: report({ swe_in: null, pct_of_normal: null }) })).pctOfNormalStatus, "no_swe");
  assert.equal(snowOf(resort({ snow_report: report({ pct_of_normal: 450 }) })).pctOfNormalStatus, "withheld_out_of_band");
  for (const doc of [published, model, early, noNormal]) assert.equal(doc.pctOfNormal.value != null, doc.pctOfNormalStatus === "published");
});

test("a stray percentage on a report that is not a station reading is not published", () => {
  // The value and its status come from one helper, so they cannot disagree: a
  // model report on a resort that has a station is `no_station`, value null.
  const stray = serializeResort(resort({ snow_report: report({ source: "open_meteo" }) }), { now: NOW }).snow!;
  assert.equal(stray.pctOfNormal.value, null);
  assert.equal(stray.pctOfNormalStatus, "no_station");
});

test("every status serializeSnow can return is in the published enum, and a resort with no report has no snow object", () => {
  const published = new Set<string>(SNOW_PCT_OF_NORMAL_STATUSES);
  const rows: Array<[Partial<ResortWithData>, string]> = [
    [{}, "published"],
    [{ snotel_station_id: null, snow_report: report({ source: "open_meteo", swe_in: null, pct_of_normal: null }) }, "no_station"],
    [{ snow_report: report({ swe_in: null, pct_of_normal: null }) }, "no_swe"],
    [{ snow_report: report({ swe_in: 6.5, pct_of_normal: null }) }, "no_normal"],
    [{ snow_report: report({ swe_in: 1.5, pct_of_normal: 60 }) }, "withheld_low_swe"],
    [{ snow_report: report({ swe_in: 6, pct_of_normal: 450 }) }, "withheld_out_of_band"],
  ];
  for (const [over, status] of rows) {
    const doc = serializeResort(resort(over), { now: NOW });
    assert.equal(doc.snow!.pctOfNormalStatus, status);
    assert.ok(published.has(doc.snow!.pctOfNormalStatus!), `${status} is a published value`);
    ResortSchema.parse(doc);
  }
  assert.deepEqual(rows.map(([, status]) => status), [...SNOW_PCT_OF_NORMAL_STATUSES], "one fixture per published value");
  // The seventh internal state: the API has no object to put it on.
  const bare = serializeResort(resort({ snow_report: null }), { now: NOW });
  assert.equal(bare.snow, null);
  ResortSchema.parse(bare);
  assert.equal(pctOfNormalStatus(null, true).status, "no_report");
  assert.deepEqual(PCT_OF_NORMAL_STATUSES.filter((status) => status !== "no_report"), [...SNOW_PCT_OF_NORMAL_STATUSES]);
});

test("the Snow schema publishes pctOfNormalStatus as an optional field and lists every null reason", () => {
  const doc = buildOpenApiDocument() as { components: { schemas: Record<string, { properties?: Record<string, { description?: string }>; required?: string[]; enum?: string[] }> } };
  const { Snow, PctOfNormalStatus } = doc.components.schemas;
  // review r2-2: six values, not seven. `no_report` belongs to the page helper; with no report the API serves
  // `snow: null`, so that value could never appear in a response and would have sat in an additive-only enum for good.
  assert.deepEqual(PctOfNormalStatus.enum, ["published", "no_station", "no_swe", "no_normal", "withheld_low_swe", "withheld_out_of_band"]);
  assert.doesNotMatch(JSON.stringify(doc), /no_report/, "the published document does not mention a status it cannot serve");
  assert.match(Snow.properties!.pctOfNormalStatus.description!, /With no snow report on file `snow` itself is null/);
  // review r2-4: `no_station` covers every report that is not an assigned station's reading, not only a model run.
  assert.match(Snow.properties!.pctOfNormalStatus.description!, /`no_station`: the report is not a reading from an assigned NRCS station \(a weather-model estimate, for example\), so there is no station record to compare with;/);
  assert.doesNotMatch(JSON.stringify(doc), /`no_station`: the report is a weather-model estimate/);
  assert.ok(Snow.properties!.pctOfNormalStatus, "Snow.pctOfNormalStatus");
  assert.ok(!Snow.required!.includes("pctOfNormalStatus"), "additive: older documents without the field still validate");
  for (const value of PctOfNormalStatus.enum!) assert.ok(Snow.properties!.pctOfNormalStatus.description!.includes(`\`${value}\``), `${value} is not described`);
  // The value's own description names every reason and points at the status field.
  assert.equal(
    Snow.properties!.pctOfNormal.description,
    "SWE as a percentage of the station's 1991–2020 median for this day of the water year. Null when there is no station, the station reports no SWE or has no median for the date, SWE is under 2 in, or the figure is outside 10–300 %; `pctOfNormalStatus` says which.",
  );
  const before = serializeResort(resort(), { now: NOW });
  delete (before.snow as { pctOfNormalStatus?: unknown }).pctOfNormalStatus;
  ResortSchema.parse(before);
});

// ── Rating basis (audit #6) ──────────────────────────────────

test("snow.ratingBasis names the clause behind the rating, from the stored numbers", () => {
  // A weather-model resort on a 36 in base with no new snow: Fair, with no percent of normal to check.
  const model = serializeResort(
    resort({ snotel_station_id: null, cond_rating: "fair", snow_report: report({ source: "open_meteo", base_depth: 36, new_snow_24h: 0, new_snow_48h: 0, swe_in: null, pct_of_normal: null, auto_cond_rating: "fair" }) }),
    { now: NOW },
  );
  assert.equal(model.snow!.rating, "fair");
  assert.equal(model.snow!.ratingBasis, "base_no_normal");
  ResortSchema.parse(model);

  // The rating reads the stored 60 % although SWE 1.5 in keeps it out of pctOfNormal: Poor on a 22 in base.
  const vetoed = serializeResort(
    resort({ cond_rating: "poor", snow_report: report({ base_depth: 22, new_snow_24h: 0, new_snow_48h: 0, swe_in: 1.5, pct_of_normal: 60, auto_cond_rating: "poor" }) }),
    { now: NOW },
  ).snow!;
  assert.equal(vetoed.pctOfNormal.value, null);
  assert.equal(vetoed.ratingBasis, "base_below_normal_line");

  // The default fixture: 6 in of new snow, rated great.
  assert.equal(serializeResort(resort(), { now: NOW }).snow!.ratingBasis, "new_snow");
  // A stored rating the numbers do not give (reports moved it, or a model value was rounded after rating).
  assert.equal(serializeResort(resort({ snow_report: report({ auto_cond_rating: "good" }) }), { now: NOW }).snow!.ratingBasis, "adjusted");
});

test("snow.ratingBasis explains the same rating the document publishes, and is null without one", () => {
  // No auto rating on the report: `rating` falls back to resorts.cond_rating, and so does the basis.
  const fallback = serializeResort(
    resort({ cond_rating: "fair", snow_report: report({ base_depth: 30, new_snow_24h: 0, new_snow_48h: 0, pct_of_normal: 95, auto_cond_rating: null }) }),
    { now: NOW },
  ).snow!;
  assert.equal(fallback.rating, "fair");
  assert.equal(fallback.ratingBasis, "base_above_normal_line");

  const unrated = serializeResort(
    resort({ cond_rating: null as unknown as ResortWithData["cond_rating"], snow_report: report({ auto_cond_rating: null }) }),
    { now: NOW },
  ).snow!;
  assert.equal(unrated.rating, null);
  assert.equal(unrated.ratingBasis, null);
  assert.equal(serializeResort(resort({ snow_report: null }), { now: NOW }).snow, null);
});

test("the Snow schema publishes ratingBasis as an optional field with the RatingBasis enum", () => {
  const doc = buildOpenApiDocument() as { components: { schemas: Record<string, { properties?: Record<string, unknown>; required?: string[]; enum?: string[]; description?: string }> } };
  const { Snow, RatingBasis } = doc.components.schemas;
  const field = Snow.properties!.ratingBasis as { description?: string };
  assert.ok(field, "Snow.ratingBasis");
  assert.ok(!Snow.required!.includes("ratingBasis"), "additive: older documents without the field still validate");
  assert.deepEqual(RatingBasis.enum, ["new_snow", "new_snow_on_base", "new_snow_on_thin_base", "base_above_normal_line", "base_no_normal", "base_below_normal_line", "thin_base", "adjusted"]);
  // The field's description is where the published document explains each value.
  for (const value of RatingBasis.enum!) assert.ok(field.description!.includes(`\`${value}\``), `${value} is not described`);
  assert.match(field.description!, /`base_no_normal`: fair, a base of 20 in or more with no percent of normal to check\./);
  assert.match(field.description!, /`base_below_normal_line`: poor, a base of 20 in or more at a station below 70 % of normal\./);
  // A document from before the field existed must still parse.
  const before = serializeResort(resort(), { now: NOW });
  delete (before.snow as { ratingBasis?: unknown }).ratingBasis;
  ResortSchema.parse(before);
});

// ── Cams ─────────────────────────────────────────────────────

test("live derives from the health columns and is null until the first check", () => {
  assert.equal(camLive({ auto_disabled: false, consecutive_failures: 0, last_checked_at: null }), null);
  assert.equal(camLive({ auto_disabled: false, consecutive_failures: 0, last_checked_at: "2026-12-20T11:00:00Z" }), true);
  assert.equal(camLive({ auto_disabled: false, consecutive_failures: 2, last_checked_at: "2026-12-20T11:00:00Z" }), false);
  assert.equal(camLive({ auto_disabled: true, consecutive_failures: 0, last_checked_at: null }), false);
});

test("provider stills carry no capturedAt; PeakCam captures carry still_captured_at", () => {
  const r = resort({ slug: "vail" });
  const provider = serializeCam(cam(), r);
  assert.equal(provider.stillUrl, "https://cams.example.com/summit.jpg");
  assert.equal(provider.capturedAt, null);
  assert.equal(provider.embedType, "image");
  assert.equal(provider.pageUrl, "https://www.peakcam.io/resorts/vail");
  assert.equal(provider.sourceUrl, "https://cams.example.com/summit.jpg");

  const yt = serializeCam(cam({ embed_type: "youtube", embed_url: null, youtube_id: "dQw4w9WgXcQ" }), r);
  assert.equal(yt.stillUrl, "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg");
  assert.equal(yt.capturedAt, null);
  assert.equal(yt.sourceUrl, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");

  const captured = serializeCam(
    cam({
      embed_type: "iframe",
      embed_url: "https://player.example.com/embed/abc",
      still_url: "https://owsx.supabase.co/storage/v1/object/public/cam-stills/abc.jpg",
      still_captured_at: "2026-12-20 10:30:00+00",
      still_source: "hls",
    }),
    r,
  );
  assert.equal(captured.stillUrl, "https://owsx.supabase.co/storage/v1/object/public/cam-stills/abc.jpg");
  assert.equal(captured.capturedAt, "2026-12-20T10:30:00.000Z");

  const player = serializeCam(cam({ embed_type: "iframe", embed_url: "https://player.example.com/embed/abc" }), r);
  assert.equal(player.stillUrl, null);
  assert.equal(player.capturedAt, null);
});

test("inactive cams are omitted; names resolve like the site does", () => {
  const r = resort({ cams: [cam({ name: "  Peak 8 " }), cam({ is_active: false }), cam({ name: "", embed_url: "https://cams.example.com/CP/base_lodge.png" })] });
  const list = serializeCams(r, { now: NOW });
  assert.equal(list.cams.length, 2);
  assert.deepEqual(list.cams.map((c) => c.name), ["Peak 8", "base lodge"]);
  assert.equal(list.updatedAt, "2026-12-20T11:00:00.000Z");
});

// ── Season ───────────────────────────────────────────────────

test("season status collapses the openings helper to open / closed / unknown", () => {
  const north = resort();
  assert.equal(serializeSeason(north, { now: NOW, opening: null }).status, "unknown");
  assert.equal(serializeSeason(north, { now: NOW, opening: opening({ projected_open: "2026-11-20" }) }).status, "unknown");
  assert.equal(serializeSeason(north, { now: NOW, opening: opening({ confirmed_open: "2026-12-25" }) }).status, "closed");
  assert.equal(serializeSeason(north, { now: NOW, opening: opening({ confirmed_open: "2026-11-13" }) }).status, "open");

  const confirmed = serializeSeason(north, { now: NOW, opening: opening({ confirmed_open: "2026-11-13", projected_open: "2026-11-10" }) });
  assert.equal(confirmed.openDate, "2026-11-13");
  assert.equal(confirmed.openDateKind, "confirmed");
  assert.equal(confirmed.seasonLabel, "2026-27");
  assert.equal(confirmed.hemisphere, "north");
  assert.equal(confirmed.asOf, "2026-12-20");
  assert.equal(confirmed.source, "resort_openings");
  assert.equal(confirmed.sourceUrl, "https://example.com/opening");

  const projected = serializeSeason(north, { now: NOW, opening: opening({ projected_open: "2026-11-20" }) });
  assert.equal(projected.openDate, "2026-11-20");
  assert.equal(projected.openDateKind, "projected");

  const south = resort({ lat: -32.8, state: "Chile", country: "CL" });
  const andes = serializeSeason(south, { now: NOW, opening: opening({ season: "2026", closing_date: "2026-10-05" }) });
  assert.equal(andes.status, "closed");
  assert.equal(andes.hemisphere, "south");
  assert.equal(andes.closingDate, "2026-10-05");
  assert.equal(serializeSeason(south, { now: new Date("2026-08-01T18:00:00Z"), opening: opening({ closing_date: "2026-10-05" }) }).status, "open");
});

test("the day is read in the resort's own calendar day, so a resort does not read open before its own midnight", () => {
  // 03:00 UTC on Nov 13 is still Nov 12 in Mountain — a Nov 13 confirmed date is not open yet.
  const co = serializeSeason(resort(), { now: new Date("2026-11-13T03:00:00Z"), opening: opening({ confirmed_open: "2026-11-13" }) });
  assert.equal(co.asOf, "2026-11-12");
  assert.equal(co.status, "closed");

  // 05:30 UTC on Nov 13 is 00:30 EST in Vermont (already open) vs 21:30 PST Nov 12 in California (still closed).
  const morningEast = new Date("2026-11-13T05:30:00Z");
  const vt = serializeSeason(resort({ state: "VT", lng: -72.8 }), { now: morningEast, opening: opening({ confirmed_open: "2026-11-13" }) });
  assert.equal(vt.asOf, "2026-11-13");
  assert.equal(vt.status, "open");
  const ca = serializeSeason(resort({ state: "CA", lng: -119.0 }), { now: morningEast, opening: opening({ confirmed_open: "2026-11-13" }) });
  assert.equal(ca.asOf, "2026-11-12");
  assert.equal(ca.status, "closed");
});

// audit #10: the season object used to read resort_openings alone, so a resort
// whose lift feed showed lifts open (and whose score said "open") read
// "unknown" here. It now follows deriveStatus, the function behind
// /conditions, and says what the answer rests on.
function feedRow(over: Partial<OperatorStatusRow> = {}): OperatorStatusRow {
  return {
    resort_id: "r", id: "os", source: "liftie", source_id: "x", observed_at: "2026-12-20T17:00:00Z", fetched_at: "2026-12-20T17:05:00Z",
    lifts_open: 7, lifts_hold: 0, lifts_scheduled: 0, lifts_closed: 4, lifts_total: 11, trails_open: null, trails_total: null, base_depth_in: null, surface: null, opening_date: null,
    source_url: "https://example.com/lifts", verified: false,
    ...over,
  };
}

test("season follows the operator feed: lifts open with no date on file reads open on the feed, and unknown again without it", () => {
  const r = resort();
  const fed = serializeSeason(r, { now: NOW, opening: null, operator: feedRow() });
  assert.deepEqual([fed.status, fed.operatingStatus, fed.statusBasis, fed.openedOn, fed.projectionPassed], ["open", "OPEN", "operator_feed", null, false]);
  assert.equal(fed.openDate, null, "the feed does not invent an opening date");
  // The same resort on a day the feed shows nothing open: with no date on file the status is unknown again.
  const quiet = serializeSeason(r, { now: NOW, opening: null, operator: feedRow({ lifts_open: 0, lifts_closed: 11 }) });
  assert.deepEqual([quiet.status, quiet.operatingStatus, quiet.statusBasis], ["unknown", "UNKNOWN", "none"]);
  // A feed older than 30 h decides nothing.
  const stale = serializeSeason(r, { now: NOW, opening: null, operator: feedRow({ observed_at: "2026-12-18T17:00:00Z" }) });
  assert.deepEqual([stale.status, stale.operatingStatus, stale.statusBasis], ["unknown", "UNKNOWN", "none"]);
});

test("season says what it rests on: a stored feed opening, a confirmed date, a closed day inside the season, a projection ahead or passed", () => {
  const r = resort();
  const feedOpened = serializeSeason(r, { now: NOW, opening: opening({ projected_open: "2026-11-26", feed_open: "2026-11-26" }) });
  assert.deepEqual([feedOpened.status, feedOpened.operatingStatus, feedOpened.statusBasis, feedOpened.openedOn], ["open", "OPEN", "feed_open", "2026-11-26"]);
  assert.equal(feedOpened.openDateKind, "projected", "openDate and its kind are unchanged; statusBasis explains the open status");

  const confirmed = serializeSeason(r, { now: NOW, opening: opening({ confirmed_open: "2026-11-13" }) });
  assert.deepEqual([confirmed.status, confirmed.operatingStatus, confirmed.statusBasis, confirmed.openedOn], ["open", "OPEN", "confirmed_date", "2026-11-13"]);

  // 11:00 Mountain, 0 of 11 lifts: the season is on, the resort is closed today.
  const closedToday = serializeSeason(r, { now: NOW, opening: opening({ confirmed_open: "2026-11-13" }), operator: feedRow({ lifts_open: 0, lifts_closed: 11 }) });
  assert.deepEqual([closedToday.status, closedToday.operatingStatus, closedToday.statusBasis], ["open", "CLOSED_TODAY", "confirmed_date"]);

  const ahead = serializeSeason(r, { now: NOW, opening: opening({ projected_open: "2026-12-28" }) });
  assert.deepEqual([ahead.status, ahead.operatingStatus, ahead.statusBasis, ahead.projectionPassed], ["unknown", "PRE_SEASON", "projected_date", false]);
  const passed = serializeSeason(r, { now: NOW, opening: opening({ projected_open: "2026-11-20" }) });
  assert.deepEqual([passed.status, passed.operatingStatus, passed.statusBasis, passed.projectionPassed], ["unknown", "UNKNOWN", "projected_date", true]);
  const preSeason = serializeSeason(r, { now: NOW, opening: opening({ confirmed_open: "2026-12-25" }) });
  assert.deepEqual([preSeason.status, preSeason.operatingStatus, preSeason.statusBasis], ["closed", "PRE_SEASON", "confirmed_date"]);

  // Every variant still parses, and the document carries the same object.
  for (const options of [{ opening: null, operator: feedRow() }, { opening: opening({ projected_open: "2026-11-26", feed_open: "2026-11-26" }) }, { opening: opening({ projected_open: "2026-11-20" }) }]) {
    const doc = ResortSchema.parse(serializeResort(r, { now: NOW, ...options }));
    assert.deepEqual(doc.season, serializeSeason(r, { now: NOW, ...options }));
    for (const key of ["operatingStatus", "statusBasis", "openedOn", "projectionPassed"]) assert.ok(key in doc.season, `season.${key} is always emitted`);
  }
});

test("the published Season schema documents the new fields, keeps them out of `required`, and says an undated resort can read unknown again", () => {
  const doc = buildOpenApiDocument() as { components: { schemas: Record<string, { required?: string[]; properties: Record<string, { description?: string; enum?: string[]; $ref?: string }> }> } };
  const season = doc.components.schemas.Season;
  for (const added of ["operatingStatus", "statusBasis", "openedOn", "projectionPassed"]) {
    assert.ok(added in season.properties, `Season.${added} is documented`);
    assert.ok(!season.required?.includes(added), `Season.${added} is not required: an edge-cached body may predate it`);
  }
  assert.ok(season.required?.includes("status"));
  assert.deepEqual(season.properties.status.enum, ["open", "closed", "unknown"], "the three-value enum is unchanged");
  assert.deepEqual(season.properties.statusBasis.enum, ["operator_feed", "verified_open", "feed_open", "confirmed_date", "closing_date", "projected_date", "none"]);
  // review r4-4: `operator_feed` is the basis whenever the dates do not say the season has started, not only for
  // "no opening date on file, or one still ahead" (lib/conditions-contract.test.ts runs the six date shapes).
  assert.equal(
    (season.properties.statusBasis.description ?? "").match(/`operator_feed`:[^.]*\./)?.[0],
    "`operator_feed`: today's lift feed alone, where the dates on file do not say the season has started (no date on file, an opening date still ahead, a projection that has passed without confirmation, or a closing date already behind).",
  );
  assert.match(season.properties.status.description ?? "", /no opening date on file.*can read `unknown` again on a day its lifts do not run/);
  assert.match(JSON.stringify(season.properties.operatingStatus), /ResortStatus/);
  const light = doc.components.schemas.ResortLight;
  assert.ok("operatingStatus" in light.properties && !light.required?.includes("operatingStatus"));
  assert.ok(light.required?.includes("seasonStatus"));
  assert.match(doc.components.schemas.ScoreComponents.properties.operatingStatus.description ?? "", /as of the scoring run/);
});

// ── List ─────────────────────────────────────────────────────

test("the light list is alphabetical, counts cams and threads the opening rows by id", () => {
  const a = resort({ id: "a", name: "Alta", slug: "alta", cams: [cam(), cam({ consecutive_failures: 3 }), cam({ last_checked_at: null })] });
  const b = resort({ id: "b", name: "Breckenridge", slug: "breckenridge", snow_report: null });
  const openings = new Map([["a", opening({ resort_id: "a", confirmed_open: "2026-11-20" })]]);
  const list = serializeResortList([b, a], { now: NOW, openings });
  assert.equal(list.count, 2);
  assert.deepEqual(list.resorts.map((r) => r.slug), ["alta", "breckenridge"]);
  assert.equal(list.resorts[0].seasonStatus, "open");
  assert.equal(list.resorts[1].seasonStatus, "unknown");
  assert.equal(list.resorts[0].camCount, 3);
  assert.equal(list.resorts[0].liveCamCount, 1);
  assert.deepEqual(list.resorts[0].snow, {
    baseDepth: 42,
    newSnow24h: 6,
    newSnow48h: 11,
    unit: "in",
    source: "snotel",
    measuredAt: "2026-12-20T12:00:00.000Z",
    fetchedAt: "2026-12-20T12:00:00.000Z",
    observedAt: null,
    sourceKind: "station",
    officialDepth: null,
  });
  assert.equal(list.resorts[1].snow, null);
  assert.equal(list.generatedAt, NOW.toISOString());
  // audit #10: each row carries today's operating status beside the season status.
  assert.deepEqual(list.resorts.map((r) => r.operatingStatus), ["OPEN", "UNKNOWN"]);
});

test("list rows read the operator feed by resort id, so the list and the resort document give one status", () => {
  const a = resort({ id: "a", name: "Alta", slug: "alta" });
  const b = resort({ id: "b", name: "Breckenridge", slug: "breckenridge" });
  const c = resort({ id: "c", name: "Copper", slug: "copper" });
  const openings = new Map([["b", opening({ resort_id: "b", confirmed_open: "2026-11-13" })]]);
  const operators = { a: feedRow({ resort_id: "a" }), b: feedRow({ resort_id: "b", lifts_open: 0, lifts_closed: 11 }) };
  const list = ResortListSchema.parse(serializeResortList([c, b, a], { now: NOW, openings, operators }));
  assert.deepEqual(
    list.resorts.map((r) => [r.slug, r.seasonStatus, r.operatingStatus]),
    [
      ["alta", "open", "OPEN"],
      ["breckenridge", "open", "CLOSED_TODAY"],
      ["copper", "unknown", "UNKNOWN"],
    ],
  );
  for (const r of [a, b, c]) {
    const doc = serializeResort(r, { now: NOW, opening: openings.get(r.id) ?? null, operator: operators[r.id as "a" | "b"] ?? null });
    const row = list.resorts.find((x) => x.slug === r.slug)!;
    assert.equal(row.seasonStatus, doc.season.status);
    assert.equal(row.operatingStatus, doc.season.operatingStatus);
  }
  // Without the operator rows the list is the date-only answer, as before.
  assert.deepEqual(serializeResortList([c, b, a], { now: NOW, openings }).resorts.map((r) => r.seasonStatus), ["unknown", "open", "unknown"]);
});

// ── Powder ───────────────────────────────────────────────────

function powderSet(): ResortWithData[] {
  return [
    resort({ name: "Alta", slug: "alta", state: "UT", snow_report: report({ new_snow_24h: 10, new_snow_48h: 14 }) }),
    resort({ name: "Vail", slug: "vail", state: "CO", snow_report: report({ new_snow_24h: 6, new_snow_48h: 20 }) }),
    resort({ name: "Breck", slug: "breck", state: "co", snow_report: report({ new_snow_24h: 6, new_snow_48h: 9 }) }),
    resort({ name: "Whistler", slug: "whistler", state: "BC", country: "CA", snotel_station_id: null, snow_report: report({ source: "open_meteo", new_snow_24h: 12, new_snow_48h: 15 }) }),
    resort({ name: "Nowhere", slug: "nowhere", state: "CO", snow_report: report({ new_snow_24h: null, new_snow_48h: 30 }) }),
    resort({ name: "Silent", slug: "silent", state: "CO", snow_report: null }),
  ];
}

test("powder ranks by 24 h then 48 h, drops unknowns, numbers ranks from 1", () => {
  const out = rankPowder(powderSet(), {}, { now: NOW });
  assert.equal(out.window, "24h");
  assert.deepEqual(out.results.map((r) => r.slug), ["whistler", "alta", "vail", "breck"]);
  assert.deepEqual(out.results.map((r) => r.rank), [1, 2, 3, 4]);
  assert.equal(out.count, 4);
  assert.equal(out.results[0].newSnow24h.source, "open_meteo");
  assert.equal(out.results[1].newSnow24h.station?.id, "842:CO:SNTL");
  assert.deepEqual(out.filters, { state: null, minInches: null, source: null });
});

test("powder filters: source=snotel, state (case-insensitive), minInches, window=48h, limit", () => {
  const set = powderSet();
  assert.deepEqual(rankPowder(set, { source: "snotel" }, { now: NOW }).results.map((r) => r.slug), ["alta", "vail", "breck"]);
  assert.deepEqual(rankPowder(set, { state: "co" }, { now: NOW }).results.map((r) => r.slug), ["vail", "breck"]);
  assert.deepEqual(rankPowder(set, { minInches: 8 }, { now: NOW }).results.map((r) => r.slug), ["whistler", "alta"]);
  assert.deepEqual(rankPowder(set, { window: "48h" }, { now: NOW }).results.map((r) => r.slug), ["nowhere", "vail", "whistler", "alta", "breck"]);
  assert.deepEqual(rankPowder(set, { limit: 2 }, { now: NOW }).results.map((r) => r.slug), ["whistler", "alta"]);
  const filtered = rankPowder(set, { state: " CO ", minInches: 6, source: "snotel" }, { now: NOW });
  assert.deepEqual(filtered.filters, { state: "CO", minInches: 6, source: "snotel" });
});

// ── Headers ──────────────────────────────────────────────────

test("the shared header set is complete and CORS-open", () => {
  const h = publicApiHeaders();
  assert.equal(h["Access-Control-Allow-Origin"], "*");
  assert.equal(h["Access-Control-Expose-Headers"], "Link, X-Attribution");
  assert.equal(h["X-Attribution"], PUBLIC_API_ATTRIBUTION);
  assert.equal(h["Cache-Control"], "public, s-maxage=900, stale-while-revalidate=3600");
  assert.equal(h.Vary, "Accept");
  assert.equal(h.Link, '<https://www.peakcam.io>; rel="author", <https://www.peakcam.io/about#terms>; rel="license"');
  assert.equal(h["Content-Type"], "application/json; charset=utf-8");
});

test("catalog JSON participates in a verified resort refresh without changing the public response", async () => {
  const body = { resorts: [{ slug: "sugar-bowl", depth: 59 }] };
  const tagged = publicCatalogJson(body);
  const regular = publicJson(body);
  const header = "Vercel-Cache-Tag";
  assert.equal(tagged.headers.get(header), "peakcam-resort-catalog");
  assert.equal(tagged.status, regular.status);
  assert.deepEqual(await tagged.json(), body);
  const rest = new Headers(tagged.headers);
  rest.delete(header);
  assert.deepEqual(Object.fromEntries(rest), Object.fromEntries(regular.headers));
  for (const other of [
    regular, publicError(404, "resort_not_found"), publicOptions(),
    publicJson(body, { cacheControl: "no-store" }),
  ]) assert.equal(other.headers.has(header), false);
});

test("publicJson / publicError / publicOptions / withPublicHeaders", async () => {
  const ok = publicJson({ a: 1 });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("X-Attribution"), PUBLIC_API_ATTRIBUTION);
  assert.deepEqual(await ok.json(), { a: 1 });

  const err = publicError(404, "resort_not_found", "nope");
  assert.equal(err.status, 404);
  assert.equal(err.headers.get("Cache-Control"), "no-store");
  assert.equal(err.headers.get("Access-Control-Allow-Origin"), "*");
  assert.deepEqual(await err.json(), { error: "resort_not_found", detail: "nope", status: 404 });

  const pre = publicOptions();
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get("Access-Control-Allow-Methods"), "GET, OPTIONS");

  const wrapped = withPublicHeaders(Response.json({ b: 2 }), { extraLinks: ['<https://x>; rel="x"'] });
  assert.match(wrapped.headers.get("Link")!, /rel="license", <https:\/\/x>; rel="x"$/);
  assert.equal(wrapped.headers.get("X-Attribution"), PUBLIC_API_ATTRIBUTION);
});

// ── OpenAPI ──────────────────────────────────────────────────

test("the OpenAPI document references only schemas it defines", () => {
  const doc = buildOpenApiDocument() as { openapi: string; paths: Record<string, unknown>; components: { schemas: Record<string, Record<string, unknown>> } };
  assert.equal(doc.openapi, "3.1.0");
  assert.deepEqual(Object.keys(doc.paths), ["/resorts", "/snow-report", "/resorts/{slug}/score-components", "/resorts/{slug}", "/resorts/{slug}/cams", "/resorts/{slug}/conditions", "/resorts/{slug}/timelapses", "/resorts/{slug}/forecast", "/resorts/{slug}/forecast-accuracy", "/resorts/search-index", "/powder", "/status", "/ask", "/resorts/{slug}/history", "/resorts/{slug}/season-stats", "/resorts/{slug}/monthly", "/leaderboards/{kind}", "/batch"]);
  const ids = new Set(Object.keys(doc.components.schemas));
  for (const id of ["Resort", "ResortList", "CamList", "PowderList", "Measurement", "Station", "Season", "Cam", "Error", "SearchIndex", "Status", "AskAnswer", "BatchRequest", "BatchResponse", "Forecast", "ForecastAccuracy", "ForecastSummary", "ForecastScore", "ResortConditions", "ConditionsContract", "ResortStatus", "ResortScore", "ScoreComponent", "ScoreComponents", "ScoreLight", "ResortScoreHistory", "SnowReportList"]) {
    assert.ok(ids.has(id), `missing component ${id}`);
  }
  for (const schema of Object.values(doc.components.schemas)) {
    assert.equal("$schema" in schema, false);
    assert.equal("$id" in schema, false);
  }
  const refs = JSON.stringify(doc).match(/"\$ref":"([^"]+)"/g) ?? [];
  assert.ok(refs.length > 10);
  for (const r of refs) {
    const target = r.slice('"$ref":"#/components/schemas/'.length, -1);
    assert.ok(r.startsWith('"$ref":"#/components/schemas/'), r);
    assert.ok(ids.has(target), `dangling $ref ${target}`);
  }
});

// ── Parity data model (migrations 025–028) ───────────────────

test("profile is always present; null / empty until the row carries migration-025 values", () => {
  const bare = serializeResort(resort(), { now: NOW });
  assert.deepEqual(bare.profile, {
    runsTotal: null,
    liftsTotal: null,
    skiableAcres: null,
    verticalFt: null,
    annualSnowfallIn: null,
    longestRunMi: null,
    description: null,
    descriptionSource: null,
    trailMapUrl: null,
    wikidataId: null,
    aliases: [],
    passes: [],
  });
  assert.equal(bare.location.summitElevationFt, null);
  ResortSchema.parse(bare);

  const full = serializeResort(
    resort({
      runs_total: 195,
      lifts_total: 31,
      skiable_acres: 5317,
      vertical_ft: 3450,
      annual_snowfall_in: 354,
      longest_run_mi: 4,
      description: "Back Bowls and all.",
      description_source: "editor",
      trail_map_url: "https://www.vail.com/map.pdf",
      wikidata_id: "Q1234",
      aliases: ["Vail", "Vail Resort"],
      passes: ["epic"],
      elevation_base_ft: 8120,
      elevation_summit_ft: 11570,
    }),
    { now: NOW },
  );
  assert.equal(full.profile.runsTotal, 195);
  assert.equal(full.profile.skiableAcres, 5317);
  assert.equal(full.profile.descriptionSource, "editor");
  assert.deepEqual(full.profile.aliases, ["Vail", "Vail Resort"]);
  assert.deepEqual(full.profile.passes, ["epic"]);
  assert.equal(full.location.baseElevationFt, 8120);
  assert.equal(full.location.summitElevationFt, 11570);
  ResortSchema.parse(full);
});

test("profile drops a descriptionSource without a description and unknown passes", () => {
  const doc = serializeResort(
    resort({ description: null, description_source: "operator", passes: ["epic", "season" as never] }),
    { now: NOW },
  );
  assert.equal(doc.profile.descriptionSource, null);
  assert.deepEqual(doc.profile.passes, ["epic"]);
});

test("explicit elevation option (resort_metadata) wins over the resort row; the row fills the gaps", () => {
  const row = resort({ elevation_base_ft: 8000, elevation_summit_ft: 11000 });
  const explicit = serializeResort(row, { now: NOW, elevation: { baseFt: 8120 } });
  assert.equal(explicit.location.baseElevationFt, 8120);
  assert.equal(explicit.location.summitElevationFt, 11000);
  const none = serializeResort(row, { now: NOW, elevation: null });
  assert.equal(none.location.baseElevationFt, 8000);
});

test("cam kind, credit and sourceTermsUrl are null until classified and pass through when set", () => {
  const plain = serializeCam(cam(), { slug: "vail" });
  assert.equal(plain.kind, null);
  assert.equal(plain.credit, null);
  assert.equal(plain.sourceTermsUrl, null);
  assert.ok(!("timelapses" in plain));
  const tagged = serializeCam(
    cam({ kind: "snow-stake", credit: "Courtesy Vail Resorts", source_terms_url: "https://www.vail.com/terms" }),
    { slug: "vail" },
  );
  assert.equal(tagged.kind, "snow-stake");
  assert.equal(tagged.credit, "Courtesy Vail Resorts");
  assert.equal(tagged.sourceTermsUrl, "https://www.vail.com/terms");
  CamListSchema.parse(serializeCams(resort({ cams: [cam({ kind: "approach" })] }), { now: NOW }));
});

test("the OpenAPI components carry the parity shapes and the resort document references them", () => {
  const doc = buildOpenApiDocument("https://www.peakcam.io") as {
    components: { schemas: Record<string, { properties?: Record<string, unknown>; required?: string[] }> };
  };
  const schemas = doc.components.schemas;
  for (const id of [
    "ResortProfile",
    "ObservationStation",
    "MeasuredNow",
    "ForecastRun",
    "ForecastDaily",
    "ForecastScore",
    "ScoreComponents",
    "ResortScore",
    "CamTimelapse",
    "CamKind",
  ]) {
    assert.ok(schemas[id], `components.schemas.${id}`);
  }
  const resortProps = schemas.Resort.properties!;
  assert.ok(resortProps.profile, "Resort.profile");
  assert.ok(schemas.Resort.required!.includes("profile"), "profile is required (null fields, never omitted)");
  for (const key of ["stations", "measuredNow", "forecast", "forecastScores", "score"]) {
    assert.ok(resortProps[key], `Resort.${key}`);
    assert.ok(!schemas.Resort.required!.includes(key), `${key} is optional until its block lands`);
  }
  assert.ok(schemas.Cam.required!.includes("kind"));
  assert.ok(!schemas.Cam.required!.includes("timelapses"));
});

// ── Stations (migration 026) ─────────────────────────────────

test("serializeStations: every linked station listed, measuredNow only for rows with an observation and a known network, ages from `now`", async () => {
  const { serializeStations } = await import("./serialize");
  const { MeasuredNowSchema, ObservationStationSchema } = await import("./schema");
  const now = new Date("2026-12-20T18:00:00Z");
  const rows = [
    {
      role: "base" as const,
      distance_km: 0.3,
      rank: 2,
      station: { id: "st-1", source: "snotel", source_id: "1308:UT:SNTL", name: "Atwater", lat: 40.59, lng: -111.64, elevation_ft: 8750, kind: "snotel" as const },
      latest: { station_id: "st-1", observed_at: "2026-12-19T23:59:59+00:00", snow_depth_in: 61, swe_in: 14.2, new_snow_in: 11, temp_f: 18, wind_mph: null, source_payload: null },
    },
    {
      role: "summit" as const,
      distance_km: 2.3,
      rank: 1,
      station: { id: "st-2", source: "nws", source_id: "AMB", name: "ALTA - MT BALDY", lat: 40.57, lng: -111.64, elevation_ft: 11066, kind: "nws_obs" as const },
      latest: { station_id: "st-2", observed_at: "2026-12-20T17:00:00+00:00", snow_depth_in: null, swe_in: null, new_snow_in: null, temp_f: 12.2, wind_mph: 31, source_payload: null },
    },
    {
      role: "mid" as const,
      distance_km: 9,
      rank: 3,
      station: { id: "st-3", source: "mystery_net", source_id: "X1", name: null, lat: null, lng: null, elevation_ft: null, kind: "nws_obs" as const },
      latest: { station_id: "st-3", observed_at: "2026-12-20T17:00:00+00:00", snow_depth_in: 1, swe_in: null, new_snow_in: null, temp_f: null, wind_mph: null, source_payload: null },
    },
  ];
  const out = serializeStations(rows, now);
  assert.deepEqual(out.stations.map((s) => [s.rank, s.role, s.sourceId]), [[1, "summit", "AMB"], [2, "base", "1308:UT:SNTL"], [3, "mid", "X1"]]);
  for (const s of out.stations) ObservationStationSchema.parse(s);
  assert.deepEqual(out.measuredNow.map((m) => m.sourceId), ["AMB", "1308:UT:SNTL"], "an undocumented network is listed but gets no measuredNow row");
  for (const m of out.measuredNow) MeasuredNowSchema.parse(m);
  const [summit, base] = out.measuredNow;
  assert.equal(summit.ageMinutes, 60);
  assert.equal(summit.observedAt, "2026-12-20T17:00:00.000Z");
  assert.equal(summit.windMph, 31);
  assert.equal(base.ageMinutes, 1080);
  assert.equal(base.snowDepthIn, 61);
  assert.equal(base.attribution, "USDA NRCS SNOTEL");
  assert.equal(summit.attribution, "NOAA National Weather Service");
});

test("serializeResort: stations/measuredNow appear only when the caller passes observationStations", async () => {
  const { serializeResort } = await import("./serialize");
  const { ResortSchema } = await import("./schema");
  const fixture = resort();
  const without = serializeResort(fixture, { now: new Date("2026-12-20T18:00:00Z") });
  assert.equal("stations" in without, false);
  assert.equal("measuredNow" in without, false);
  ResortSchema.parse(without);
  const withEmpty = serializeResort(fixture, { now: new Date("2026-12-20T18:00:00Z"), observationStations: [] });
  assert.deepEqual(withEmpty.stations, []);
  assert.deepEqual(withEmpty.measuredNow, []);
  ResortSchema.parse(withEmpty);
});

// ── P8 block 2: timelapse clips ───────────────────────────────

test("cams carry `timelapses` only when the caller loaded them; /timelapses lists clips per cam with the newest storm reel", () => {
  const a = cam({ name: "Summit" });
  const b = cam({ name: "Base" });
  const r = resort({ cams: [a, b] });
  const clip = (id: string, window: "24h" | "storm", stormDate: string | null, renderedAt = "2026-12-20T06:00:00Z") => ({
    id, window, url: `https://x.supabase.co/storage/v1/object/public/cam-timelapses/vail/${id}.mp4?v=1`, posterUrl: `https://x.supabase.co/storage/v1/object/public/cam-timelapses/vail/${id}.jpg?v=1`,
    frames: 96, startsAt: "2026-12-19T06:00:00Z", endsAt: "2026-12-20T05:45:00Z", bytes: 900_000, renderedAt, stormDate,
  });
  const timelapses = [
    { camId: a.id, current: clip("a-24h", "24h", null), storms: [clip("a-s2", "storm", "2026-12-18"), clip("a-s1", "storm", "2026-12-10")] },
    { camId: b.id, current: null, storms: [clip("b-s3", "storm", "2026-12-19", "2026-12-19T18:00:00Z")] },
  ];

  const plain = serializeCams(r, { now: NOW });
  assert.equal("timelapses" in plain.cams[0], false, "key absent when nothing was loaded");
  const withNull = serializeCams(r, { now: NOW, timelapses: null });
  assert.equal("timelapses" in withNull.cams[0], false, "view unavailable reads like not loaded");
  const loaded = serializeCams(r, { now: NOW, timelapses });
  CamListSchema.parse(loaded);
  assert.deepEqual(loaded.cams[0].timelapses!.map((c) => c.id), ["a-24h", "a-s2", "a-s1"], "24 h clip first, then storms");
  assert.deepEqual(loaded.cams[1].timelapses!.map((c) => c.id), ["b-s3"]);
  const empty = serializeCams(resort({ cams: [cam()] }), { now: NOW, timelapses: [] });
  assert.deepEqual(empty.cams[0].timelapses, [], "loaded but no clip: empty list, not absent");

  const doc = serializeTimelapses(r, { now: NOW, timelapses });
  TimelapseListSchema.parse(doc);
  assert.equal(doc.available, true);
  assert.equal(doc.clipCount, 4);
  assert.deepEqual(doc.cams.map((c) => c.camId), [a.id, b.id]);
  assert.equal(doc.cams[0].camName, "Summit");
  assert.match(doc.cams[0].pageUrl, new RegExp(`/resorts/${r.slug}/webcams#cam-${a.id}$`));
  assert.equal(doc.lastStorm?.id, "b-s3", "newest storm date across cams");
  assert.equal(doc.lastStorm?.camName, "Base");
  assert.equal(doc.newestRenderedAt, "2026-12-20T06:00:00.000Z");
  assert.match(doc.note, /Link them/);

  const off = serializeTimelapses(r, { now: NOW, timelapses: null });
  TimelapseListSchema.parse(off);
  assert.equal(off.available, false);
  assert.equal(off.clipCount, 0);
  assert.match(off.note, /not served/);
  const none = serializeTimelapses(r, { now: NOW, timelapses: [] });
  assert.equal(none.available, true);
  assert.match(none.note, /No clips yet/);
});

// ── Official depth + modeled zero suppression ────────────────

test("officialDepth is exposed separately on resort and light snow objects, stays null when stale or missing, and never overwrites telemetry or timestamps", () => {
  const official: OfficialDepth = {
    minIn: 12,
    maxIn: 24,
    observedAt: "2026-12-20T15:30:00.000Z",
    label: "Resort snow report",
    url: "https://example.com/snow-report",
  };
  const stale: OfficialDepth = { ...official, observedAt: "2026-11-01T12:00:00.000Z" };

  const modelWithOfficial = resort({
    slug: "killington",
    name: "Killington",
    snotel_station_id: null,
    snow_report: report({
      source: "open_meteo",
      base_depth: 0,
      swe_in: null,
      pct_of_normal: null,
      updated_at: "2026-12-20T12:00:00Z",
      official_depth: official,
    }),
  });
  const doc = ResortSchema.parse(serializeResort(modelWithOfficial, { now: NOW }));
  assert.equal(doc.snow!.baseDepth.value, null, "model zero suppressed, never replaced with official range midpoint");
  assert.equal(doc.snow!.baseDepth.source, "open_meteo");
  assert.equal(doc.snow!.baseDepth.sourceKind, "model");
  assert.equal(doc.snow!.baseDepth.observedAt, null);
  assert.equal(doc.snow!.baseDepth.fetchedAt, "2026-12-20T12:00:00.000Z");
  assert.equal(doc.snow!.reportedAt, "2026-12-20T12:00:00.000Z", "telemetry timestamp stays honest");
  assert.equal(doc.updatedAt, "2026-12-20T12:00:00.000Z", "official report time does not replace telemetry updatedAt");
  assert.deepEqual(doc.snow!.officialDepth, official);

  const light = ResortLightSchema.parse(serializeResortLight(modelWithOfficial, { now: NOW }));
  assert.equal(light.snow!.baseDepth, null);
  assert.deepEqual(light.snow!.officialDepth, official);

  const stationZero = resort({
    slug: "dry-station",
    name: "Dry Station",
    snow_report: report({
      source: "snotel",
      base_depth: 0,
      swe_in: 0,
      pct_of_normal: null,
      official_depth: official,
    }),
  });
  const sDoc = ResortSchema.parse(serializeResort(stationZero, { now: NOW }));
  assert.equal(sDoc.snow!.baseDepth.value, 0, "legitimate station zero preserved");
  assert.equal(sDoc.snow!.baseDepth.source, "snotel");
  assert.deepEqual(sDoc.snow!.officialDepth, official);
  assert.equal(serializeResortLight(stationZero, { now: NOW }).snow!.baseDepth, 0);

  const staleDoc = ResortSchema.parse(serializeResort(resort({ snow_report: report({ official_depth: stale }) }), { now: NOW }));
  assert.equal(staleDoc.snow!.officialDepth, null);
  assert.equal(serializeResortLight(resort({ snow_report: report({ official_depth: stale }) }), { now: NOW }).snow!.officialDepth, null);

  const withoutOfficial = ResortSchema.parse(serializeResort(resort(), { now: NOW }));
  assert.ok("officialDepth" in withoutOfficial.snow!);
  assert.equal(withoutOfficial.snow!.officialDepth, null);
});

test("rankPowder suppresses modeled zero as null, keeps station zero, and sorts station zero ahead of modeled zero", () => {
  const modelZero = resort({
    slug: "model-zero",
    name: "Model Zero",
    snotel_station_id: null,
    snow_report: report({ source: "open_meteo", new_snow_24h: 4, new_snow_48h: 4, base_depth: 0, swe_in: null, pct_of_normal: null }),
  });
  const stationZero = resort({
    slug: "station-zero",
    name: "Station Zero",
    snow_report: report({ source: "snotel", new_snow_24h: 4, new_snow_48h: 4, base_depth: 0, swe_in: 0, pct_of_normal: null }),
  });
  const out = PowderListSchema.parse(rankPowder([modelZero, stationZero], {}, { now: NOW }));
  assert.deepEqual(out.results.map((r) => [r.slug, r.baseDepth.value, r.baseDepth.source]), [
    ["station-zero", 0, "snotel"],
    ["model-zero", null, "open_meteo"],
  ]);
});

test("OpenAPI and JSON Schemas document OfficialDepth additively on Snow and ResortLight.snow", () => {
  const openapi = buildOpenApiDocument() as {
    components: {
      schemas: Record<
        string,
        {
          required?: string[];
          properties?: Record<string, { description?: string; anyOf?: Array<{ $ref?: string; type?: string; required?: string[]; properties?: Record<string, { description?: string; anyOf?: Array<{ $ref?: string; type?: string }> }> }> }>;
        }
      >;
    };
  };
  const schemas = openapi.components.schemas;
  assert.ok(schemas.OfficialDepth, "OfficialDepth component exists");
  assert.deepEqual(schemas.OfficialDepth.required, ["minIn", "maxIn", "observedAt", "label", "url"]);
  assert.deepEqual(Object.keys(schemas.OfficialDepth.properties ?? {}), ["minIn", "maxIn", "observedAt", "label", "url"]);

  const snow = schemas.Snow;
  assert.ok(snow.properties?.officialDepth, "Snow.officialDepth documented");
  assert.ok(!snow.required?.includes("officialDepth"), "Snow.officialDepth is additive (not required)");
  assert.ok(snow.properties!.officialDepth.anyOf?.some((v) => v.$ref === "#/components/schemas/OfficialDepth"));
  assert.ok(snow.properties!.officialDepth.anyOf?.some((v) => v.type === "null"));
  assert.match(snow.properties!.baseDepth.description ?? "", /zeros? are suppressed as null/i);

  const lightSnow = schemas.ResortLight.properties!.snow.anyOf?.find((v) => v.properties);
  assert.ok(lightSnow?.properties?.officialDepth, "ResortLight.snow.officialDepth documented");
  assert.ok(!lightSnow!.required?.includes("officialDepth"), "ResortLight.snow.officialDepth is additive (not required)");

  // Pre-officialDepth cached payloads still parse cleanly.
  const pre = serializeResort(resort(), { now: NOW });
  delete (pre.snow as { officialDepth?: unknown }).officialDepth;
  ResortSchema.parse(pre);
  const preLight = serializeResortLight(resort(), { now: NOW });
  delete (preLight.snow as { officialDepth?: unknown }).officialDepth;
  ResortLightSchema.parse(preLight);
});

test("modelValidAt is normalized UTC ISO only for open_meteo with a valid timezone timestamp, keeping observedAt station-only and fetchedAt intact", () => {
  const AT = "2026-12-20T12:00:00.000Z";
  const VALID = "2026-12-20T04:00:00-07:00";
  const VALID_UTC = "2026-12-20T11:00:00.000Z";
  const withValid = report({ source: "open_meteo", pct_of_normal: null, observed_date: "2026-12-19", model_valid_at: VALID });
  const doc = ResortSchema.parse(serializeResort(resort({ snotel_station_id: null, snow_report: withValid }), { now: NOW }));
  assert.equal(doc.snow!.modelValidAt, VALID_UTC);
  assert.equal(doc.snow!.reportedAt, AT);
  assert.equal(doc.snow!.baseDepth.fetchedAt, AT);
  assert.equal(doc.snow!.observedAt, null);
  assert.equal(doc.snow!.baseDepth.observedAt, null);

  const missingValid = serializeResort(resort({ snotel_station_id: null, snow_report: report({ source: "open_meteo", pct_of_normal: null }) }), { now: NOW });
  const badValid = serializeResort(resort({ snotel_station_id: null, snow_report: report({ source: "open_meteo", pct_of_normal: null, model_valid_at: "2026-12-20T11:00:00" }) }), { now: NOW });
  const stationStray = serializeResort(resort({ snow_report: report({ observed_date: "2026-12-19", model_valid_at: VALID }) }), { now: NOW });
  assert.equal("modelValidAt" in missingValid.snow!, false);
  assert.equal("modelValidAt" in badValid.snow!, false);
  assert.equal("modelValidAt" in stationStray.snow!, false);
  assert.equal(stationStray.snow!.observedAt, "2026-12-19T23:59:59.000Z");

  const docApi = buildOpenApiDocument() as { components: { schemas: { Snow: { required?: string[]; properties: Record<string, { description?: string }> } } } };
  assert.ok("modelValidAt" in docApi.components.schemas.Snow.properties);
  assert.ok(!docApi.components.schemas.Snow.required?.includes("modelValidAt"));
  assert.match(docApi.components.schemas.Snow.properties.modelValidAt.description ?? "", /UTC.*open_meteo/i);
});

test("an open-by verified day is published as openedBy, never as openedOn", () => {
  const r = resort();
  const row = { ...opening({ confirmed_open: "2026-11-07" }), verified_open: "2026-11-21", verified_open_basis: "open_by", verified_open_source: "backfill" } as ResortOpening;
  const season = serializeSeason(r, { now: NOW, opening: row });
  assert.deepEqual([season.status, season.operatingStatus, season.statusBasis, season.openedOn, season.openedBy], ["open", "OPEN", "verified_open", null, "2026-11-21"]);
  const exact = serializeSeason(r, { now: NOW, opening: { ...row, verified_open_basis: "first_day" } as ResortOpening });
  assert.equal(exact.openedOn, "2026-11-21");
  assert.equal("openedBy" in exact, false, "openedBy is only emitted for an open-by day");
});
